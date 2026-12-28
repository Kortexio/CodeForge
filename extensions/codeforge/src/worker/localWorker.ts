/**
 * Local worker: runs one Agent session outside the IDE window.
 * Uses the real CodeForge home, forces the Plan 1 isolated jail, and writes state.db.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runSandboxed } from '../sandbox/runtime';
import { isolatedHelperAvailable } from '../sandbox/isolatedJail';
import { SessionStore } from '../sessions/sessionStore';
import { homeRoot } from '../storage/paths';
import { setUnattendedApprovals } from '../ui/approvalDialog';
import {
	pidAlive,
	readWorkerRecord,
	readWorkerSecret,
	workerOwnsSession,
	writeWorkerRecord,
	type WorkerRecord,
} from './workerRecord';

export interface WorkerRunOptions {
	workspace: string;
	task: string;
	sessionId?: string;
	serverId?: string;
	model?: string;
	baseUrl?: string;
	apiKey?: string;
	provider?: string;
}

export interface WorkerRunResult {
	ok: boolean;
	sessionId: string;
	reply: string;
	detail: string;
}

export function forceWorkerSandboxEnv(): void {
	process.env.CODEFORGE_WORKER = '1';
	if (!process.env.CODEFORGE_HOME?.trim()) {
		process.env.CODEFORGE_HOME = path.join(os.homedir(), '.CodeForge');
	}
}

export async function assertWorkerIsolation(workspace: string): Promise<void> {
	if (!isolatedHelperAvailable()) {
		throw new Error('isolated sandbox refused: helper is not available');
	}
	const outside = path.join(os.tmpdir(), `cf-worker-out-${Date.now()}.txt`);
	const command = `node -e "require('fs').writeFileSync(${JSON.stringify(outside)}, 'x')"`;
	const result = await runSandboxed({
		cwd: workspace,
		command,
		level: 'isolated',
		timeoutMs: 30_000,
	});
	const escaped = fs.existsSync(outside);
	fs.rmSync(outside, { force: true });
	if (escaped || result.exitCode === 0) {
		throw new Error('isolated sandbox refused: write outside the workspace succeeded');
	}
}

export function resolveWorkerApiKey(serverId: string, settingsKey: string | undefined): string {
	const fromStore = readWorkerSecret(serverId);
	const key = (fromStore || settingsKey || '').trim();
	return key;
}

export function isLoopbackUrl(baseUrl: string | undefined): boolean {
	try {
		const host = new URL(String(baseUrl || '')).hostname.toLowerCase();
		return host === 'localhost' || host === '127.0.0.1' || host === '::1';
	} catch {
		return false;
	}
}

export async function runLocalWorker(opts: WorkerRunOptions): Promise<WorkerRunResult> {
	forceWorkerSandboxEnv();
	setUnattendedApprovals(true);
	const workspace = path.resolve(opts.workspace);
	if (!fs.existsSync(workspace)) {
		return { ok: false, sessionId: opts.sessionId ?? '', reply: '', detail: `NotRun: workspace not found: ${workspace}` };
	}
	await assertWorkerIsolation(workspace);

	const apiKey = (opts.apiKey || resolveWorkerApiKey(opts.serverId || 'default', undefined)).trim();
	if (!apiKey && !isLoopbackUrl(opts.baseUrl)) {
		return { ok: false, sessionId: opts.sessionId ?? '', reply: '', detail: 'NotRun: server API key is missing' };
	}

	const vscode = await import('vscode');
	const { initApprovalPolicy } = await import('../policy/approvalPolicy');
	const { initGovernanceStore, getGovernanceStore } = await import('../governance/governanceStore');
	const { VSCodeAIBridge } = await import('../bridge/vscodeBridge');
	const { runAgentWithTools } = await import('../agent/agentLoop');

	const context = fakeWorkerContext();
	initApprovalPolicy(context);
	initGovernanceStore(context);
	await getGovernanceStore().setEnabled('guardrail', 'guard.require-build-after-writes', true);

	const sessions = new SessionStore(context);
	await sessions.whenReady();
	let sessionId = opts.sessionId?.trim() || '';
	if (sessionId && workerOwnsSession(sessionId) && readWorkerRecord(sessionId)?.pid !== process.pid) {
		return { ok: false, sessionId, reply: '', detail: 'NotRun: another worker already owns this session' };
	}
	if (sessionId) {
		await sessions.ensureSession(sessionId, { task: opts.task, model: opts.model, serverName: opts.serverId });
	} else {
		const created = await sessions.create({ task: opts.task, model: opts.model, serverName: opts.serverId });
		sessionId = created.id;
	}
	await sessions.updateState(sessionId, 'running');
	const record: WorkerRecord = {
		sessionId,
		workspace,
		pid: process.pid,
		startedAt: new Date().toISOString(),
		state: 'running',
		task: opts.task,
	};
	writeWorkerRecord(record);

	const bridge = new VSCodeAIBridge(vscode.window.createOutputChannel('CodeForge Worker'));
	bridge.setFallbackWorkspaceRoot(workspace);
	let loopExit = 'error';
	try {
		const reply = await runAgentWithTools({
			bridge,
			provider: opts.provider || 'openai',
			apiKey,
			model: opts.model || 'worker',
			baseUrl: opts.baseUrl || '',
			workspaceRoot: workspace,
			task: opts.task,
			history: [],
			cancelled: () => false,
			sessionStore: sessions,
			sessionId,
			humanInLoop: false,
			serverId: opts.serverId,
			onLoopExit: exit => {
				loopExit = exit;
			},
		});
		const ok = loopExit === 'done';
		await sessions.appendMessage(sessionId, 'assistant', reply);
		await sessions.updateState(sessionId, ok ? 'completed' : 'failed');
		writeWorkerRecord({ ...record, state: ok ? 'completed' : 'failed' });
		return { ok, sessionId, reply, detail: ok ? 'completed' : `loop exit ${loopExit}` };
	} catch (err) {
		const detail = err instanceof Error ? err.message : String(err);
		await sessions.updateState(sessionId, 'failed');
		writeWorkerRecord({ ...record, state: 'failed' });
		return { ok: false, sessionId, reply: '', detail };
	} finally {
		setUnattendedApprovals(false);
	}
}

export function resumeWorkerState(sessionId: string): 'running' | 'completed' | 'failed' | 'missing' {
	const record = readWorkerRecord(sessionId);
	if (!record) return 'missing';
	if (record.state === 'running' && pidAlive(record.pid)) return 'running';
	if (record.state === 'running') return 'failed';
	return record.state;
}

function fakeWorkerContext(): import('vscode').ExtensionContext {
	const store = new Map<string, unknown>();
	return {
		subscriptions: [],
		workspaceState: {
			get: (k: string, d?: unknown) => (store.has(`ws:${k}`) ? store.get(`ws:${k}`) : d),
			update: (k: string, v: unknown) => {
				store.set(`ws:${k}`, v);
				return Promise.resolve();
			},
			keys: () => [...store.keys()].filter(k => k.startsWith('ws:')).map(k => k.slice(3)),
		},
		globalState: {
			get: (k: string, d?: unknown) => (store.has(`g:${k}`) ? store.get(`g:${k}`) : d),
			update: (k: string, v: unknown) => {
				store.set(`g:${k}`, v);
				return Promise.resolve();
			},
			keys: () => [...store.keys()].filter(k => k.startsWith('g:')).map(k => k.slice(2)),
			setKeysForSync: () => undefined,
		},
		secrets: {
			get: () => Promise.resolve(undefined),
			store: () => Promise.resolve(),
			delete: () => Promise.resolve(),
			onDidChange: () => ({ dispose() {} }),
		},
		extensionPath: homeRoot(),
	} as unknown as import('vscode').ExtensionContext;
}

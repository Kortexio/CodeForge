/**
 * Plan 2: goal evidence, sibling leases, worker isolation, coordinator merge.
 */
jest.mock('vscode', () => require('../support/vscodeFsMock'));

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawn, spawnSync } from 'child_process';
import * as http from 'http';
import { decideGoalClose, judgeRequestsReopen } from '../../extensions/codeforge/src/agent/goalEvidence';
import { normalizeGoal } from '../../extensions/codeforge/src/sessions/sessionGoal';
import { claimPath, pathLeaseOwner, releasePathLeases, resetPathLeasesForTests } from '../../extensions/codeforge/src/agent/pathLease';
import { SessionStore } from '../../extensions/codeforge/src/sessions/sessionStore';
import { closeStateDbForTests } from '../../extensions/codeforge/src/storage/stateDb';
import { assertWorkerIsolation, runLocalWorker } from '../../extensions/codeforge/src/worker/localWorker';
import { copyHarnessFiles } from '../../extensions/codeforge/src/worker/copyHarnessFiles';
import {
	finishConfirmedPlan,
	mergeThreadDiffs,
	startConfirmedThreads,
	type ProjectPlan,
} from '../../extensions/codeforge/src/projects/coordinator';
import { runRemoteWorker } from '../../extensions/codeforge/src/worker/remoteWorker';
import { writeWorkerRecord, workerOwnsSession } from '../../extensions/codeforge/src/worker/workerRecord';
import { callTool, reply } from './agent-loop/support/scriptedModel';
import { runLoop } from './agent-loop/support/runLoop';

function tempDir(prefix: string): string {
	return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function rmRetry(dir: string): Promise<void> {
	for (let i = 0; i < 10; i++) {
		try {
			fs.rmSync(dir, { recursive: true, force: true });
			return;
		} catch {
			await new Promise(resolve => setTimeout(resolve, 150));
		}
	}
	fs.rmSync(dir, { recursive: true, force: true });
}

function fakeContext(): import('vscode').ExtensionContext {
	const store = new Map<string, unknown>();
	return {
		subscriptions: [],
		workspaceState: {
			get: (k: string, d?: unknown) => (store.has(k) ? store.get(k) : d),
			update: async (k: string, v: unknown) => {
				store.set(k, v);
			},
			keys: () => [...store.keys()],
		},
		globalState: {
			get: (k: string, d?: unknown) => (store.has(k) ? store.get(k) : d),
			update: async (k: string, v: unknown) => {
				store.set(k, v);
			},
			keys: () => [...store.keys()],
			setKeysForSync: () => undefined,
		},
		secrets: {
			get: async () => undefined,
			store: async () => undefined,
			delete: async () => undefined,
			onDidChange: () => ({ dispose() {} }),
		},
	} as unknown as import('vscode').ExtensionContext;
}

describe('goal evidence', () => {
	it('keeps blocked as a stored goal status', () => {
		expect(normalizeGoal({ text: 'ship', status: 'blocked' })?.status).toBe('blocked');
		expect(normalizeGoal({ text: 'ship', status: 'done' })?.status).toBe('done');
	});

	it('does not close on a red oracle, and a complete judge cannot override that', () => {
		const red = decideGoalClose({
			wroteFiles: true,
			oracleGreen: false,
			hasVerifyCommands: true,
			oracleNone: false,
			reopenCount: 0,
			judgeSaysComplete: true,
		});
		expect(red.status).toBe('open');
		const green = decideGoalClose({
			wroteFiles: true,
			oracleGreen: true,
			hasVerifyCommands: true,
			oracleNone: false,
			reopenCount: 0,
		});
		expect(green.status).toBe('done');
		const capped = decideGoalClose({
			wroteFiles: true,
			oracleGreen: false,
			hasVerifyCommands: true,
			oracleNone: false,
			reopenCount: 3,
		});
		expect(capped.status).toBe('blocked');
		expect(judgeRequestsReopen('X is still missing')).toBe(true);
	});

	it('update_goal done leaves the goal open when tests are red', async () => {
		const home = tempDir('cf-goal-home-');
		const prev = process.env.CODEFORGE_HOME;
		process.env.CODEFORGE_HOME = home;
		try {
			const store = new SessionStore(fakeContext());
			await store.whenReady();
			const session = await store.create({ task: 'close the goal' });
			await store.setGoal(session.id, 'make the check green');
			const result = await runLoop({
				codeforgeHome: home,
				sessionId: session.id,
				sessionStore: store,
				task: 'PARENT: write a file and mark the goal done.',
				weakProfile: false,
				maxSteps: 8,
				files: {
					'package.json': JSON.stringify({ scripts: { test: 'node -e "process.exit(1)"' } }),
					'.CodeForge/oracle.json': JSON.stringify({ commands: ['node -e "process.exit(1)"'] }),
				},
				script: [
					callTool('write', { path: 'src/a.js', content: 'module.exports = 1;\n' }),
					callTool('update_goal', { action: 'done' }),
					reply({ content: 'tried to close' }),
					reply({ content: 'tried to close' }),
					reply({ content: 'tried to close' }),
					reply({ content: 'tried to close' }),
				],
				goalJudge: async () => 'complete',
			});
			expect(result.reply.length).toBeGreaterThan(0);
			expect(store.get(session.id)?.goal?.status).not.toBe('done');
		} finally {
			closeStateDbForTests();
			if (prev === undefined) delete process.env.CODEFORGE_HOME;
			else process.env.CODEFORGE_HOME = prev;
			fs.rmSync(home, { recursive: true, force: true });
		}
	}, 60_000);

	it('closes the goal only after a green oracle', async () => {
		const home = tempDir('cf-goal-green-');
		const prev = process.env.CODEFORGE_HOME;
		process.env.CODEFORGE_HOME = home;
		try {
			const store = new SessionStore(fakeContext());
			await store.whenReady();
			const session = await store.create({ task: 'close the goal' });
			await store.setGoal(session.id, 'make the check green');
			await runLoop({
				codeforgeHome: home,
				sessionId: session.id,
				sessionStore: store,
				task: 'PARENT: write a file and mark the goal done.',
				weakProfile: false,
				maxSteps: 8,
				files: {
					'package.json': JSON.stringify({ scripts: { test: 'node -e "process.exit(0)"' } }),
					'.CodeForge/oracle.json': JSON.stringify({ commands: ['node -e "process.exit(0)"'] }),
				},
				script: [
					callTool('write', { path: 'src/a.js', content: 'module.exports = 1;\n' }),
					callTool('update_goal', { action: 'done' }),
					reply({ content: 'closed' }),
				],
			});
			expect(store.get(session.id)?.goal?.status).toBe('done');
		} finally {
			closeStateDbForTests();
			if (prev === undefined) delete process.env.CODEFORGE_HOME;
			else process.env.CODEFORGE_HOME = prev;
			fs.rmSync(home, { recursive: true, force: true });
		}
	}, 60_000);

	it('blocks the goal after the reopen cap', async () => {
		const home = tempDir('cf-goal-cap-');
		const prev = process.env.CODEFORGE_HOME;
		process.env.CODEFORGE_HOME = home;
		try {
			const store = new SessionStore(fakeContext());
			await store.whenReady();
			const session = await store.create({ task: 'close the goal' });
			await store.setGoal(session.id, 'make the check green');
			await runLoop({
				codeforgeHome: home,
				sessionId: session.id,
				sessionStore: store,
				task: 'PARENT: keep trying to close a red goal.',
				weakProfile: false,
				maxSteps: 10,
				files: {
					'.CodeForge/oracle.json': JSON.stringify({ commands: ['node -e "process.exit(1)"'] }),
				},
				script: [
					callTool('write', { path: 'src/a.js', content: 'module.exports = 1;\n' }),
					callTool('update_goal', { action: 'done' }),
					callTool('update_goal', { action: 'done' }),
					callTool('update_goal', { action: 'done' }),
					reply({ content: 'still red' }),
					reply({ content: 'still red' }),
					reply({ content: 'still red' }),
				],
			});
			expect(store.get(session.id)?.goal?.status).toBe('blocked');
		} finally {
			closeStateDbForTests();
			if (prev === undefined) delete process.env.CODEFORGE_HOME;
			else process.env.CODEFORGE_HOME = prev;
			fs.rmSync(home, { recursive: true, force: true });
		}
	}, 60_000);

	it('does not let a child close the parent goal', async () => {
		const home = tempDir('cf-goal-child-');
		const prev = process.env.CODEFORGE_HOME;
		process.env.CODEFORGE_HOME = home;
		try {
			const store = new SessionStore(fakeContext());
			await store.whenReady();
			const session = await store.create({ task: 'child goal' });
			await store.setGoal(session.id, 'parent goal stays open');
			await runLoop({
				codeforgeHome: home,
				sessionId: session.id,
				sessionStore: store,
				task: 'PARENT: delegate a child that tries to close the goal.',
				weakProfile: false,
				maxSteps: 8,
				files: {
					'.CodeForge/oracle.json': JSON.stringify({ commands: ['node -e "process.exit(0)"'] }),
				},
				dispatch: async body => {
					const messages = (body.messages ?? []) as Array<{ role?: string; content?: unknown }>;
					const text = messages
						.filter(m => m.role === 'user')
						.map(m => (typeof m.content === 'string' ? m.content : ''))
						.join('\n');
					const tool = messages.some(m => m.role === 'tool');
					if (text.includes('CHILD-GOAL')) {
						if (tool) return { content: 'child tried' };
						return { tool_calls: [{ name: 'update_goal', arguments: { action: 'done' } }] };
					}
					if (tool) return { content: 'parent done' };
					return {
						tool_calls: [{ name: 'delegate_task', arguments: { task: 'CHILD-GOAL close it', mode: 'general' } }],
					};
				},
				config: { 'codeforge.ai.maxParallelRuns': 2 },
			});
			expect(store.get(session.id)?.goal?.status).toBe('open');
		} finally {
			closeStateDbForTests();
			if (prev === undefined) delete process.env.CODEFORGE_HOME;
			else process.env.CODEFORGE_HOME = prev;
			fs.rmSync(home, { recursive: true, force: true });
		}
	}, 60_000);
});

describe('sibling leases', () => {
	beforeEach(() => resetPathLeasesForTests());

	it('lets a child write a parent path and refuses a sibling', () => {
		const file = path.join(tempDir('cf-lease-'), 'a.ts');
		claimPath(file, 'sess');
		expect(() => claimPath(file, 'sess/sub-1')).not.toThrow();
		expect(pathLeaseOwner(file)).toBe('sess/sub-1');
		expect(() => claimPath(file, 'sess/sub-2')).toThrow(/path is being edited/);
		expect(releasePathLeases('sess/sub-1')).toBe(1);
		expect(pathLeaseOwner(file)).toBeUndefined();
	});
});

describe('worker and coordinator', () => {
	it('refuses a write outside the workspace under the worker isolated jail', async () => {
		const dir = tempDir('cf-worker-iso-');
		await expect(assertWorkerIsolation(dir)).resolves.toBeUndefined();
		fs.rmSync(dir, { recursive: true, force: true });
	}, 45_000);

	it('keeps the worker result in state.db after the parent disconnects', async () => {
		const home = tempDir('cf-worker-home-');
		const workspace = tempDir('cf-worker-ws-');
		fs.mkdirSync(path.join(workspace, '.CodeForge'), { recursive: true });
		fs.writeFileSync(
			path.join(workspace, '.CodeForge', 'oracle.json'),
			JSON.stringify({ commands: ['node -e "process.exit(0)"'] })
		);
		const outWorker = path.join(__dirname, '..', '..', 'extensions', 'codeforge', 'out', 'worker', 'localWorker.js');
		if (!fs.existsSync(outWorker)) {
			const built = spawnSync('npx', ['tsc', '-p', 'extensions/codeforge/tsconfig.json'], {
				cwd: path.join(__dirname, '..', '..'),
				encoding: 'utf8',
				shell: true,
			});
			expect(built.status).toBe(0);
		}
		const server = http.createServer((req, res) => {
			const chunks: Buffer[] = [];
			req.on('data', chunk => chunks.push(chunk as Buffer));
			req.on('end', () => {
				const body = Buffer.concat(chunks).toString('utf8');
				const parsed = body ? (JSON.parse(body) as { stream?: boolean; messages?: Array<{ role?: string }> }) : {};
				const sawTool = (parsed.messages ?? []).some(m => m.role === 'tool');
				const message = sawTool
					? { role: 'assistant', content: 'worker done' }
					: {
							role: 'assistant',
							content: '',
							tool_calls: [
								{
									id: 'call_write',
									type: 'function',
									function: {
										name: 'write',
										arguments: JSON.stringify({ path: 'out/worker.txt', content: 'from worker\n' }),
									},
								},
							],
						};
				if (parsed.stream) {
					res.writeHead(200, { 'Content-Type': 'text/event-stream' });
					res.write(`data: ${JSON.stringify({ choices: [{ delta: message, finish_reason: 'stop' }] })}\n\n`);
					res.write('data: [DONE]\n\n');
					res.end();
					return;
				}
				res.writeHead(200, { 'Content-Type': 'application/json' });
				res.end(JSON.stringify({ choices: [{ message, finish_reason: 'stop' }] }));
			});
		});
		await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
		const address = server.address();
		const port = typeof address === 'object' && address ? address.port : 0;
		fs.mkdirSync(path.join(home, 'ai'), { recursive: true });
		fs.writeFileSync(
			path.join(home, 'ai', 'settings.json'),
			JSON.stringify({
				activeServerId: 'local',
				activeModel: 'mock',
				servers: [{ id: 'local', kind: 'openai', baseUrl: `http://127.0.0.1:${port}/v1`, models: ['mock'] }],
			})
		);
		const worker = path.join(__dirname, '..', '..', 'scripts', 'codeforge-worker.mjs');
		const child = spawn(
			process.execPath,
			[worker, 'run', '--workspace', workspace, '--task', 'write the worker file', '--session', 'sess-1'],
			{
				detached: true,
				stdio: 'ignore',
				windowsHide: true,
				env: { ...process.env, CODEFORGE_HOME: home, CODEFORGE_WORKER: '1' },
			}
		);
		child.unref();
		const dbFile = path.join(home, 'ai', 'state.db');
		const recordFile = path.join(home, 'ai', 'workers', 'sess-1.json');
		let state = '';
		for (let i = 0; i < 120; i++) {
			await new Promise(resolve => setTimeout(resolve, 500));
			if (fs.existsSync(dbFile)) {
				const { DatabaseSync } = require('node:sqlite') as {
					DatabaseSync: new (file: string) => {
						prepare: (sql: string) => { get: (...args: unknown[]) => unknown };
						close: () => void;
					};
				};
				try {
					const db = new DatabaseSync(dbFile);
					const row = db.prepare('SELECT state FROM sessions WHERE id = ?').get('sess-1') as
						| { state?: string }
						| undefined;
					db.close();
					if (row?.state === 'completed' || row?.state === 'failed') {
						state = row.state;
						break;
					}
				} catch (err) {
					if (!String(err).includes('database is locked')) throw err;
				}
			}
			if (fs.existsSync(recordFile)) {
				const record = JSON.parse(fs.readFileSync(recordFile, 'utf8')) as { state?: string };
				if (record.state === 'failed') {
					state = 'failed';
					break;
				}
			}
		}
		server.close();
		expect(state).toBe('completed');
		expect(fs.readFileSync(path.join(workspace, 'out', 'worker.txt'), 'utf8')).toBe('from worker\n');
		if (child.pid) {
			for (let i = 0; i < 20; i++) {
				try {
					process.kill(child.pid, 0);
					await new Promise(resolve => setTimeout(resolve, 100));
				} catch {
					break;
				}
			}
		}
		await rmRetry(home);
		await rmRetry(workspace);
	}, 90_000);

	it('refuses a remote worker run when the API key is missing', async () => {
		const workspace = tempDir('cf-worker-key-');
		const result = await runLocalWorker({
			workspace,
			task: 'x',
			baseUrl: 'https://example.invalid/v1',
			apiKey: '',
			model: 'mock',
		});
		expect(result.ok).toBe(false);
		expect(result.detail).toMatch(/NotRun: server API key is missing/);
		fs.rmSync(workspace, { recursive: true, force: true });
	}, 45_000);

	it('copies oracle and lock into a worktree folder', () => {
		const source = tempDir('cf-src-');
		const target = tempDir('cf-dst-');
		fs.mkdirSync(path.join(source, '.CodeForge', 'loop'), { recursive: true });
		fs.writeFileSync(path.join(source, '.CodeForge', 'oracle.json'), '{"commands":["npm test"]}\n');
		fs.writeFileSync(path.join(source, '.CodeForge', 'loop', 'checks.lock'), '{"paths":["test/a.test.js"]}\n');
		expect(copyHarnessFiles(source, target)).toEqual([
			'.CodeForge/oracle.json',
			'.CodeForge/loop/checks.lock',
		]);
		expect(fs.readFileSync(path.join(target, '.CodeForge', 'oracle.json'), 'utf8')).toContain('npm test');
		fs.rmSync(source, { recursive: true, force: true });
		fs.rmSync(target, { recursive: true, force: true });
	});

	it('leaves a path unmerged when two threads changed it', () => {
		const workspace = tempDir('cf-merge-ws-');
		const a = tempDir('cf-merge-a-');
		const b = tempDir('cf-merge-b-');
		fs.writeFileSync(path.join(workspace, 'shared.txt'), 'base\n');
		fs.writeFileSync(path.join(a, 'shared.txt'), 'from a\n');
		fs.writeFileSync(path.join(b, 'shared.txt'), 'from b\n');
		fs.writeFileSync(path.join(a, 'only-a.txt'), 'a\n');
		const result = mergeThreadDiffs(workspace, [
			{ id: 'a', folder: a },
			{ id: 'b', folder: b },
		]);
		expect(result.conflicts).toEqual([{ path: 'shared.txt', threads: ['a', 'b'] }]);
		expect(fs.readFileSync(path.join(workspace, 'shared.txt'), 'utf8')).toBe('base\n');
		expect(fs.readFileSync(path.join(workspace, 'only-a.txt'), 'utf8')).toBe('a\n');
		fs.rmSync(workspace, { recursive: true, force: true });
		fs.rmSync(a, { recursive: true, force: true });
		fs.rmSync(b, { recursive: true, force: true });
	});

	it('starts confirmed threads up to the parallel cap, then merges and runs the oracle', async () => {
		const home = tempDir('cf-proj-home-');
		const workspace = tempDir('cf-proj-ws-');
		const prev = process.env.CODEFORGE_HOME;
		process.env.CODEFORGE_HOME = home;
		try {
			fs.mkdirSync(path.join(workspace, '.CodeForge'), { recursive: true });
			fs.writeFileSync(
				path.join(workspace, '.CodeForge', 'oracle.json'),
				JSON.stringify({ commands: ['node -e "process.exit(0)"'] })
			);
			fs.writeFileSync(path.join(workspace, 'README.md'), 'base\n');
			const plan: ProjectPlan = {
				id: 'p1',
				objective: 'split the work',
				workspace,
				confirmed: true,
				threads: [
					{ id: 't1', title: 'one', folder: '', status: 'confirmed' },
					{ id: 't2', title: 'two', folder: '', status: 'confirmed' },
				],
			};
			let live = 0;
			let peak = 0;
			const started = await startConfirmedThreads(plan, 1, async thread => {
				live += 1;
				peak = Math.max(peak, live);
				fs.writeFileSync(path.join(thread.folder, `${thread.id}.txt`), `${thread.id}\n`);
				live -= 1;
				return { ok: true, report: `${thread.id} wrote` };
			});
			expect(peak).toBe(1);
			expect(started.threads.every(thread => thread.folder && fs.existsSync(path.join(thread.folder, '.CodeForge', 'oracle.json')))).toBe(
				true
			);
			const finished = finishConfirmedPlan(started);
			expect(finished.conflicts).toEqual([]);
			expect(fs.readFileSync(path.join(workspace, 't1.txt'), 'utf8')).toBe('t1\n');
			expect(fs.readFileSync(path.join(workspace, 't2.txt'), 'utf8')).toBe('t2\n');
			expect(finished.oracle.ok).toBe(true);
		} finally {
			if (prev === undefined) delete process.env.CODEFORGE_HOME;
			else process.env.CODEFORGE_HOME = prev;
			fs.rmSync(home, { recursive: true, force: true });
			fs.rmSync(workspace, { recursive: true, force: true });
		}
	});

	it('returns NotRun when the remote worker has no host', () => {
		const result = runRemoteWorker({
			host: '',
			repoUrl: 'https://example.invalid/repo.git',
			branch: 'main',
			task: 'x',
			modelBaseUrl: 'http://127.0.0.1:9',
			modelApiKey: '',
			sourceWorkspace: os.tmpdir(),
		});
		expect(result.ok).toBe(false);
		expect(result.detail).toMatch(/NotRun/);
	});

	it('treats a live worker pid as the session owner', () => {
		const home = tempDir('cf-owner-');
		const prev = process.env.CODEFORGE_HOME;
		process.env.CODEFORGE_HOME = home;
		try {
			writeWorkerRecord({
				sessionId: 'owned',
				workspace: home,
				pid: process.pid,
				startedAt: new Date().toISOString(),
				state: 'running',
				task: 'x',
			});
			expect(workerOwnsSession('owned')).toBe(true);
		} finally {
			if (prev === undefined) delete process.env.CODEFORGE_HOME;
			else process.env.CODEFORGE_HOME = prev;
			fs.rmSync(home, { recursive: true, force: true });
		}
	});
});

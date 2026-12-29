/**
 * Headless runner for runAgentWithTools with a temp workspace + scripted (or live) LLM.
 */
import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import {
	getRecordedRequests,
	installDispatchModel,
	installScriptedModel,
	uninstallScriptedModel,
	type RecordedRequest,
	type ScriptedStep,
} from './scriptedModel';

export type RunLoopFiles = Record<string, string>;

export type RunLoopOptions = {
	files?: RunLoopFiles;
	/** Reuse the workspace of an earlier run (a second turn on the same project). */
	workspaceRoot?: string;
	task: string;
	/** Image attachments for the current turn (data URLs), as the composer produces them. */
	images?: Array<{ mime: string; dataUrl: string; label?: string }>;
	script?: ScriptedStep[];
	/** Answers each request by content instead of from the ordered script (parallel sub-runs). */
	dispatch?: ScriptedStep;
	/** When true, do not install the scripted fetch (use real network). */
	live?: boolean;
	weakProfile?: boolean;
	planMode?: boolean;
	askMode?: boolean;
	exploreOnly?: boolean;
	isolated?: boolean;
	/** User-turn index stored on tool protocol rows. */
	turnIndex?: number;
	cancelled?: () => boolean;
	/** Reuse a CodeForge home so a later turn can read the same session. */
	codeforgeHome?: string;
	/** IDE chat flag: a person reads the reply. Unset = headless (keeps the diagnose-only refusal). */
	humanInLoop?: boolean;
	maxSteps?: number;
	hardCap?: number;
	numCtx?: number;
	model?: string;
	serverId?: string;
	/** Merged onto the default disk profile before the loop loads it. */
	modelProfilePatch?: Partial<
		import('../../../../extensions/codeforge/src/agent/modelProfile').ModelProfile
	>;
	provider?: string;
	baseUrl?: string;
	apiKey?: string;
	forceJson?: boolean;
	sessionId?: string | null;
	sessionStore?: import('../../../../extensions/codeforge/src/sessions/sessionStore').SessionStore;
	goalJudge?: (input: { goal: string; oracleGreen: boolean }) => Promise<string>;
	history?: Array<{ role: 'user' | 'assistant'; content: string }>;
	config?: Record<string, unknown>;
	/** Optional LSP diagnostics map (path → diags) for __setDiagnostics. */
	diagnostics?: Map<string, unknown> | Record<string, unknown>;
	/** Same entry as chat/headless: runOrchestrated first, single loop when it declines. */
	orchestrated?: boolean;
	/** Toggle built-in guardrails after the store loads (id = guardrail item id). */
	guardrailOverrides?: Array<{ id: string; enabled: boolean }>;
	/** Capture every onStatus call (including the empty clear on finish). */
	onStatusCapture?: (text: string) => void;
	/** Capture every model call record (the benchmark measurement surface). */
	onModelCall?: (call: import('../../../../extensions/codeforge/src/agent/agentLoop').ModelCallRecord) => void;
	drainSteering?: () => string[];
};

export type RunLoopResult = {
	reply: string;
	requests: RecordedRequest[];
	activities: Array<{ kind?: string; label?: string; tool?: string; detail?: string; toolStatus?: string }>;
	files: Map<string, string>;
	workspaceRoot: string;
	codeforgeHome: string;
	/** Assistant prose as the loop handed it to the UI while streaming. */
	streamed: string[];
};

function fakeExtensionContext(): import('vscode').ExtensionContext {
	const store = new Map<string, unknown>();
	return {
		subscriptions: [],
		workspaceState: {
			get: (k: string, d?: unknown) => (store.has(`ws:${k}`) ? store.get(`ws:${k}`) : d),
			update: async (k: string, v: unknown) => {
				store.set(`ws:${k}`, v);
			},
			keys: () => [...store.keys()].filter(k => k.startsWith('ws:')).map(k => k.slice(3)),
		},
		globalState: {
			get: (k: string, d?: unknown) => (store.has(`g:${k}`) ? store.get(`g:${k}`) : d),
			update: async (k: string, v: unknown) => {
				store.set(`g:${k}`, v);
			},
			keys: () => [...store.keys()].filter(k => k.startsWith('g:')).map(k => k.slice(2)),
			setKeysForSync: () => undefined,
		},
		extensionUri: { fsPath: __dirname } as import('vscode').Uri,
		extensionPath: __dirname,
		storageUri: undefined,
		globalStorageUri: { fsPath: os.tmpdir() } as import('vscode').Uri,
		logUri: { fsPath: os.tmpdir() } as import('vscode').Uri,
		storagePath: undefined,
		globalStoragePath: os.tmpdir(),
		logPath: os.tmpdir(),
		extensionMode: 3,
		secrets: {
			get: async () => undefined,
			store: async () => undefined,
			delete: async () => undefined,
			onDidChange: () => ({ dispose() {} }),
		},
		environmentVariableCollection: {} as import('vscode').GlobalEnvironmentVariableCollection,
		extension: {} as import('vscode').Extension<unknown>,
		asAbsolutePath: (p: string) => path.join(__dirname, p),
		languageModelAccessInformation: {} as import('vscode').LanguageModelAccessInformation,
	} as unknown as import('vscode').ExtensionContext;
}

async function writeTree(root: string, files: RunLoopFiles): Promise<void> {
	for (const [rel, content] of Object.entries(files)) {
		const abs = path.join(root, rel.replace(/\//g, path.sep));
		await fsp.mkdir(path.dirname(abs), { recursive: true });
		await fsp.writeFile(abs, content, 'utf8');
	}
}

async function readTree(root: string): Promise<Map<string, string>> {
	const out = new Map<string, string>();
	const walk = async (dir: string) => {
		let entries: fs.Dirent[];
		try {
			entries = await fsp.readdir(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const ent of entries) {
			const full = path.join(dir, ent.name);
			if (ent.name === 'node_modules' || ent.name === '.git' || ent.name === 'bin' || ent.name === 'obj') {
				continue;
			}
			if (ent.isDirectory()) await walk(full);
			else if (ent.isFile()) {
				const rel = path.relative(root, full).replace(/\\/g, '/');
				out.set(rel, await fsp.readFile(full, 'utf8'));
			}
		}
	};
	await walk(root);
	return out;
}

export async function runLoop(opts: RunLoopOptions): Promise<RunLoopResult> {
	const workspaceRoot = opts.workspaceRoot ?? (await fsp.mkdtemp(path.join(os.tmpdir(), 'cf-loop-ws-')));
	const codeforgeHome = opts.codeforgeHome ?? (await fsp.mkdtemp(path.join(os.tmpdir(), 'cf-loop-home-')));
	const prevHome = process.env.CODEFORGE_HOME;
	process.env.CODEFORGE_HOME = codeforgeHome;
	if (opts.modelProfilePatch) {
		const { defaultModelProfile, mergeModelProfile, saveModelProfile } = await import(
			'../../../../extensions/codeforge/src/agent/modelProfile'
		);
		const sid = opts.serverId ?? 'default';
		const model = opts.model ?? 'scripted-model';
		saveModelProfile(mergeModelProfile(defaultModelProfile(sid, model), opts.modelProfilePatch));
	}

	// eslint-disable-next-line @typescript-eslint/no-require-imports
	const vscodeMock = require('../../../support/vscodeFsMock') as {
		__setWorkspace: (r: string) => void;
		__setConfig: (c: Record<string, unknown>) => void;
		__setDiagnostics: (m: unknown) => void;
		window: { createOutputChannel: () => unknown };
	};
	vscodeMock.__setWorkspace(workspaceRoot);
	vscodeMock.__setConfig({
		'codeforge.ai.autoApproveEdits': true,
		'codeforge.ai.autoApprove': ['shell', 'dotnet', 'edit', 'write', 'apply_patch', 'delete', 'rename'],
		'codeforge.ai.contextBudget': opts.numCtx ?? 32768,
		'codeforge.ai.previewEdits': false,
		'codeforge.ai.weakModelMode': opts.weakProfile === false ? 'off' : 'on',
		'codeforge.ai.shellSandbox': 'unrestricted',
		'codeforge.ai.fullAgentFreedom': true,
		'codeforge.ai.knowledgePrefetch': false,
		'codeforge.ai.browserHeadless': true,
		'codeforge.ai.computerInteractive': false,
		...(opts.config ?? {}),
	});
	if (opts.diagnostics) {
		vscodeMock.__setDiagnostics(opts.diagnostics);
	} else {
		vscodeMock.__setDiagnostics(new Map());
	}

	await writeTree(workspaceRoot, opts.files ?? (opts.workspaceRoot ? {} : { 'README.md': '# fixture\n' }));

	if (opts.live) {
		uninstallScriptedModel();
	} else if (opts.dispatch) {
		installDispatchModel(opts.dispatch);
	} else {
		if (!opts.script?.length) {
			throw new Error('runLoop: script or dispatch is required unless live=true');
		}
		installScriptedModel(opts.script);
	}

		const activities: RunLoopResult['activities'] = [];
		const streamed: string[] = [];

	try {
		const ctx = fakeExtensionContext();
		const { initApprovalPolicy } = await import(
			'../../../../extensions/codeforge/src/policy/approvalPolicy'
		);
		initApprovalPolicy(ctx);
		const { initGovernanceStore } = await import(
			'../../../../extensions/codeforge/src/governance/governanceStore'
		);
		initGovernanceStore(ctx);
		if (opts.guardrailOverrides?.length) {
			const { getGovernanceStore } = await import(
				'../../../../extensions/codeforge/src/governance/governanceStore'
			);
			const store = getGovernanceStore();
			for (const override of opts.guardrailOverrides) {
				await store.setEnabled('guardrail', override.id, override.enabled);
			}
		}

		const { VSCodeAIBridge } = await import(
			'../../../../extensions/codeforge/src/bridge/vscodeBridge'
		);
		const { runAgentWithTools } = await import(
			'../../../../extensions/codeforge/src/agent/agentLoop'
		);

		const bridge = new VSCodeAIBridge(
			vscodeMock.window.createOutputChannel() as import('vscode').OutputChannel
		);
		bridge.setFallbackWorkspaceRoot(workspaceRoot);

		const { runOrchestrated } = await import(
			'../../../../extensions/codeforge/src/agent/orchestratorRun'
		);
		const agentOpts: Parameters<typeof runAgentWithTools>[0] = {
			bridge,
			provider: opts.provider ?? 'openai',
			apiKey: opts.apiKey ?? 'test-key',
			model: opts.model ?? 'scripted-model',
			serverId: opts.serverId ?? 'default',
			baseUrl: opts.baseUrl ?? 'http://127.0.0.1:9/v1',
			workspaceRoot,
			task: opts.task,
			images: opts.images,
			history: opts.history ?? [],
			cancelled: () => opts.cancelled?.() ?? false,
			onActivity: ev => {
				activities.push({
					kind: ev.kind,
					label: ev.label,
					tool: ev.tool,
					detail: ev.detail,
					toolStatus: ev.toolStatus,
				});
			},
			onStatus: text => {
				opts.onStatusCapture?.(text);
			},
			onStreamingText: text => {
				streamed.push(text);
			},
			onModelCall: call => {
				opts.onModelCall?.(call);
			},
			numCtx: opts.numCtx ?? 32768,
			forceJson: opts.forceJson,
			maxSteps: opts.maxSteps ?? 20,
			hardCap: opts.hardCap ?? 40,
			weakProfile: opts.weakProfile !== false,
			planMode: opts.planMode,
			askMode: opts.askMode,
			exploreOnly: opts.exploreOnly,
			isolated: opts.isolated ?? true,
			humanInLoop: opts.humanInLoop,
			sessionId: opts.sessionId ?? null,
			sessionStore: opts.sessionStore,
			goalJudge: opts.goalJudge,
			turnIndex: opts.turnIndex,
			drainSteering: opts.drainSteering,
		};
		const orchestrated = opts.orchestrated
			? await runOrchestrated(agentOpts, { forced: false })
			: undefined;
		const reply = orchestrated ?? (await runAgentWithTools(agentOpts));

		const files = await readTree(workspaceRoot);
		return {
			reply,
			requests: getRecordedRequests(),
			activities,
			files,
			workspaceRoot,
			codeforgeHome,
			streamed,
		};
	} finally {
		uninstallScriptedModel();
		if (prevHome === undefined) delete process.env.CODEFORGE_HOME;
		else process.env.CODEFORGE_HOME = prevHome;
	}
}

/**
 * CodeForge AI Settings — Cursor-like settings UI
 *
 * Tabs: Models · MCP · Guardrails · Agent · Tools · Index · Updates · Profile · Benchmark · Plugins
 * Every extension preference is edited here. The editor Settings UI does not list them.
 * - Models / MCP / Guardrails: catalogs, plus refresh and reload
 * - Agent: loop, approvals, sandbox, completion
 * - Tools: groups, browser, computer, prefetch
 * - Index: code index and embeddings
 * - Updates: release check
 * - Profile: per-model profile.json knobs (thinking / sampling / completion)
 * - Benchmark: calibrate weak vs strong model profiles (packaged harness suite)
 * - Plugins: marketplace (Discover / Featured) — Cursor Customize layout
 *
 * Host opens this webview in MODAL_GROUP (centered overlay), not an editor split.
 * Quick model switch while coding stays on QuickPick (separate command).
 */

import * as vscode from 'vscode';
import { randomBytes } from 'crypto';
import * as fs from 'fs';
import {
	AiSettingsStore,
	AiSettingsState,
	AiServer,
	McpServerConfig,
	ServerKind,
	kindLabel,
	defaultBaseUrlFor,
	defaultModelsFor,
} from './aiSettingsStore';
import { GovernanceStore } from '../governance/governanceStore';
import { GovernanceKind, GovernanceItem } from '../governance/types';
import {
	PLUGIN_CATALOG,
	isPluginInstalled,
} from './pluginsCatalog';
import { getApprovalPolicy } from '../policy/approvalPolicy';
import {
	cachedEmbeddingApiKey,
	keepStoredRecord,
	keepStoredSecret,
	maskStateForWebview,
	MASKED_SECRET,
	saveEmbeddingApiKey,
} from './aiSecrets';
import { readAiPref, readUpdatePref, writeAiPrefs, writeUpdatePrefs } from './agentPrefs';
import { buildAppliedCatalog } from './appliedCatalog';
import { getSkillsRules } from '../skills/skillsRulesLoader';
import { writeDiskRule, writeDiskSkill } from '../skills/diskItemStore';
import { codeforgeMcpJsonFile, loadCursorMcpJsonFile, mcpServersMissingFromList } from '../mcp/mcpJsonFile';
import {
	calibrateUnavailableMessage,
	findBenchScript,
	runHarnessRevision,
	runModelProfileCalibration,
} from './modelProfileCalibrate';
import {
	contextWindowFromModelsList,
	parseLlamaSlots,
	serverRoot,
	shouldProbeLlamaSlots,
} from '../agent/llamaSlots';
import { visionModelIdsFromModelsResponse, type ModelsListResponse } from '../agent/visionRouting';
import {
	applyProfileEditorPatch,
	collectModelProfileChoices,
	defaultModelProfile,
	loadModelProfile,
	profileFilePath,
	resolveContractClass,
	resolveContractClassChoice,
	saveModelProfile,
	type ContractClassChoice,
	type ModelProfile,
	type ModelProfileRef,
} from '../agent/modelProfile';
import {
	applyHfSamplingToProfile,
	fetchHfGenerationConfig,
	generationConfigToSlice,
	guessHfRepoId,
	knownNonThinkingPreset,
} from '../agent/hfSamplingImport';
import { migrateWeakModelModeToContractClass } from '../agent/contractClassMigration';

export type AiSettingsTab =
	| 'models'
	| 'mcp'
	| 'guardrails'
	| 'agent'
	| 'tools'
	| 'index'
	| 'updates'
	| 'profile'
	| 'benchmark'
	| 'plugins';

type AgentPrefs = {
	enabled: boolean;
	mode: string;
	weakModelMode: string;
	collapseToolCards: boolean;
	autoApprove: string[];
	autoApproveEdits: boolean;
	previewEdits: boolean;
	shellSandbox: string;
	fullAgentFreedom: boolean;
	allowAll: boolean;
	confirmRunPython: boolean;
	outsideWorkspaceWrites: string;
	traceLevel: string;
	tabCompletion: boolean;
	agentCheckpointSteps: number;
	agentHardCap: number;
	autoApproveBrowser: boolean;
	protectExistingTests: boolean;
	toolGroups: string[];
	browserHeadless: boolean;
	devServerUrl: string;
	knowledgePrefetch: boolean;
	maxParallelRuns: number;
	busySend: string;
	computerInteractive: boolean;
	exploreSubagent: boolean;
	semanticIndex: string;
	retrieveRerank: boolean;
	embeddingBaseUrl: string;
	embeddingModel: string;
	embeddingApiKey: string;
	checkOnStartup: boolean;
	githubRepo: string;
	updateApiBaseUrl: string;
	downloadUrl: string;
	currentVersion: string;
};

const TOOL_GROUPS = [
	'git',
	'wiki',
	'media',
	'notebook',
	'navigation',
	'files',
	'web',
	'browser',
	'computer',
	'system',
	'interaction',
	'windows_admin',
] as const;

function readAgentPrefs(): AgentPrefs {
	const rawMode = vscode.workspace.getConfiguration('codeforge.ai').get<string>('mode', 'agent');
	const mode = rawMode === 'auto' ? 'agent' : rawMode;
	const shellSandbox = readAiPref<string>('shellSandbox', 'restricted');
	return {
		enabled: readAiPref<boolean>('enabled', true),
		mode,
		weakModelMode: readAiPref<string>('weakModelMode', 'off'),
		collapseToolCards: readAiPref<boolean>('collapseToolCards', true),
		autoApprove: readAiPref<string[]>('autoApprove', []) ?? [],
		autoApproveEdits: readAiPref<boolean>('autoApproveEdits', false),
		previewEdits: readAiPref<boolean>('previewEdits', false),
		shellSandbox:
			shellSandbox === 'safe-local' ||
			shellSandbox === 'isolated' ||
			shellSandbox === 'container' ||
			shellSandbox === 'unrestricted'
				? shellSandbox
				: 'restricted',
		fullAgentFreedom: readAiPref<boolean>('fullAgentFreedom', false),
		allowAll: readAiPref<boolean>('allowAll', false),
		confirmRunPython: readAiPref<boolean>('confirmRunPython', false),
		outsideWorkspaceWrites: readAiPref<string>('outsideWorkspaceWrites', 'ask'),
		traceLevel: readAiPref<string>('traceLevel', 'basic'),
		tabCompletion: readAiPref<boolean>('tabCompletion', true),
		agentCheckpointSteps: readAiPref<number>('agentCheckpointSteps', 30),
		agentHardCap: readAiPref<number>('agentHardCap', 100),
		autoApproveBrowser: readAiPref<boolean>('autoApproveBrowser', true),
		protectExistingTests: readAiPref<boolean>('protectExistingTests', true),
		toolGroups: (readAiPref<string[]>('toolGroups', []) ?? []).filter(g =>
			(TOOL_GROUPS as readonly string[]).includes(g)
		),
		browserHeadless: readAiPref<boolean>('browserHeadless', false),
		devServerUrl: readAiPref<string>('devServerUrl', ''),
		knowledgePrefetch: readAiPref<boolean>('knowledgePrefetch', true),
		maxParallelRuns: readAiPref<number>('maxParallelRuns', 1),
		busySend: readAiPref<string>('busySend', 'queue'),
		computerInteractive: readAiPref<boolean>('computerInteractive', true),
		exploreSubagent: readAiPref<boolean>('exploreSubagent', false),
		semanticIndex: readAiPref<string>('semanticIndex', 'auto') === 'off' ? 'off' : 'auto',
		retrieveRerank: readAiPref<boolean>('retrieveRerank', true),
		embeddingBaseUrl: readAiPref<string>('embeddingBaseUrl', ''),
		embeddingModel: readAiPref<string>('embeddingModel', ''),
		embeddingApiKey: cachedEmbeddingApiKey() ? MASKED_SECRET : '',
		checkOnStartup: readUpdatePref<boolean>('checkOnStartup', true),
		githubRepo: readUpdatePref<string>('githubRepo', 'Kortexio/CodeForge'),
		updateApiBaseUrl: readUpdatePref<string>('apiBaseUrl', 'https://api.github.com'),
		downloadUrl: readUpdatePref<string>('downloadUrl', ''),
		currentVersion: readUpdatePref<string>('currentVersion', ''),
	};
}

export class AiSettingsPanel {
	public static readonly viewType = 'codeforge.settings';
	private static current: AiSettingsPanel | undefined;

	private readonly panel: vscode.WebviewPanel;
	private disposables: vscode.Disposable[] = [];

	static show(
		context: vscode.ExtensionContext,
		store: AiSettingsStore,
		governance: GovernanceStore,
		tab: AiSettingsTab = 'models'
	) {
		const column = vscode.window.activeTextEditor?.viewColumn ?? vscode.ViewColumn.One;

		if (AiSettingsPanel.current) {
			AiSettingsPanel.current.panel.reveal(column);
			AiSettingsPanel.current.selectTab(tab);
			AiSettingsPanel.current.postState();
			return AiSettingsPanel.current;
		}

		const panel = vscode.window.createWebviewPanel(
			AiSettingsPanel.viewType,
			'CodeForge Settings',
			column,
			{
				enableScripts: true,
				retainContextWhenHidden: true,
				localResourceRoots: [context.extensionUri],
			}
		);

		AiSettingsPanel.current = new AiSettingsPanel(
			panel,
			store,
			governance,
			tab,
			context.extensionPath,
			context
		);
		return AiSettingsPanel.current;
	}

	private calibrateBusy = false;
	/** Stealth smoke (reps 1) currently running for this key, if any. */
	private stealthSmokeKey: string | null = null;
	private stealthCancel: vscode.CancellationTokenSource | undefined;
	private readonly smokeAttemptedKey = 'codeforge.smokeAttempted';
	private readonly webviewNonce = randomBytes(16).toString('base64');
	private readonly freedomSnapshotKey = 'codeforge.ai.fullFreedom.snapshot';

	private constructor(
		panel: vscode.WebviewPanel,
		private readonly store: AiSettingsStore,
		private readonly governance: GovernanceStore,
		initialTab: AiSettingsTab,
		private readonly extensionPath: string,
		private readonly extensionContext: vscode.ExtensionContext
	) {
		this.panel = panel;
		this.panel.iconPath = undefined;
		migrateWeakModelModeToContractClass(
			this.extensionContext,
			this.store.getState().servers.map(s => ({ id: s.id, models: s.models }))
		);
		this.panel.webview.html = this.html(initialTab);
		this.postState();
		{
			const st = this.store.getState();
			if (st.activeServerId && st.activeModel) {
				this.maybeStartStealthSmoke(st.activeServerId, st.activeModel);
			}
		}

		this.disposables.push(
			this.panel.webview.onDidReceiveMessage(async (msg: { type: string; [k: string]: unknown }) => {
				await this.onMessage(msg);
			}),
			this.store.onDidChange(() => this.postState()),
			this.governance.onDidChange(() => this.postState()),
			vscode.workspace.onDidChangeConfiguration(e => {
				if (e.affectsConfiguration('codeforge.ai')) {
					this.postState();
				}
			}),
			this.panel.onDidDispose(() => this.dispose())
		);
	}

	selectTab(tab: AiSettingsTab) {
		void this.panel.webview.postMessage({ type: 'selectTab', tab });
	}

	private smokeAttempted(): Record<string, boolean> {
		return this.extensionContext.globalState.get<Record<string, boolean>>(this.smokeAttemptedKey) ?? {};
	}

	private markSmokeAttempted(serverId: string, model: string): void {
		const next = { ...this.smokeAttempted(), [`${serverId}::${model}`]: true };
		void this.extensionContext.globalState.update(this.smokeAttemptedKey, next);
	}

	private wasSmokeAttempted(serverId: string, model: string): boolean {
		return !!this.smokeAttempted()[`${serverId}::${model}`];
	}

	/** Snapshot for the Models card: class select + stealth banner. */
	private activeModelContractState(): {
		serverId: string | null;
		model: string | null;
		choice: ContractClassChoice;
		effective: 'weak' | 'strong';
		calibrating: boolean;
		showBanner: boolean;
		smokeModel: string | null;
	} {
		const state = this.store.getState();
		const serverId = state.activeServerId;
		const model = state.activeModel;
		if (!serverId || !model) {
			return {
				serverId: null,
				model: null,
				choice: 'auto',
				effective: 'weak',
				calibrating: false,
				showBanner: false,
				smokeModel: null,
			};
		}
		const profile = loadModelProfile(serverId, model, {
			createIfMissing: true,
			applyHysteresis: false,
		});
		const choice = resolveContractClassChoice(profile.contractClass);
		const effective = resolveContractClass(profile);
		const smokeKey = `${serverId}::${model}`;
		const calibrating = this.stealthSmokeKey === smokeKey;
		const showBanner = choice === 'auto' && effective === 'weak';
		return {
			serverId,
			model,
			choice,
			effective,
			calibrating,
			showBanner,
			smokeModel: this.stealthSmokeKey ? this.stealthSmokeKey.split('::').slice(1).join('::') : null,
		};
	}

	/**
	 * Stealth smoke: reps 1, --weak off. No modal. Marks attempted so cancel/complete
	 * does not re-fire on the next chip click.
	 */
	private maybeStartStealthSmoke(serverId: string, model: string): void {
		const m = String(model || '').trim();
		if (!serverId || !m) return;
		if (!findBenchScript(this.extensionPath)) return;
		const profile = loadModelProfile(serverId, m, {
			createIfMissing: true,
			applyHysteresis: false,
		});
		if (resolveContractClassChoice(profile.contractClass) !== 'auto') return;
		const cal = profile.calibration;
		if (cal && !cal.stale && (cal.classification === 'strong' || cal.classification === 'weak')) {
			// Already classified (smoke or full bench) — do not re-run stealth.
			this.markSmokeAttempted(serverId, m);
			return;
		}
		if (this.wasSmokeAttempted(serverId, m)) return;
		if (this.calibrateBusy) {
			this.postState();
			return;
		}
		this.markSmokeAttempted(serverId, m);
		void this.runStealthSmoke({ serverId, model: m });
	}

	private async runStealthSmoke(opts: { serverId: string; model: string }): Promise<void> {
		if (this.calibrateBusy) return;
		this.calibrateBusy = true;
		this.stealthSmokeKey = `${opts.serverId}::${opts.model}`;
		this.stealthCancel = new vscode.CancellationTokenSource();
		this.postState();
		try {
			await runModelProfileCalibration({
				model: opts.model,
				reps: 1,
				serverId: opts.serverId,
				extensionPath: this.extensionPath,
				token: this.stealthCancel.token,
				onLine: line => {
					const noteworthy =
						line.startsWith('===') ||
						/^(PASS|FAIL|Merged|Wrote|# Calibration|NotRun:|Error:|headless agent)/.test(line) ||
						line.startsWith('| ');
					if (noteworthy) {
						void this.panel.webview.postMessage({
							type: 'stealthSmokeProgress',
							message: line,
							model: opts.model,
						});
					}
				},
			});
		} finally {
			this.calibrateBusy = false;
			this.stealthSmokeKey = null;
			this.stealthCancel?.dispose();
			this.stealthCancel = undefined;
			this.postState();
			this.postProfileList();
		}
	}

	private cancelStealthSmoke(): void {
		this.stealthCancel?.cancel();
	}

	private postActionDone(action: string, ok = true, error?: string): void {
		void this.panel.webview.postMessage({ type: 'actionDone', action, ok, error });
	}

	private postState() {
		const state = this.store.getState();
		void this.panel.webview.postMessage({
			type: 'state',
			state: sanitizeForWebview(state),
			governance: this.governance.getState(),
			applied: buildAppliedCatalog({
				governance: this.governance.getState(),
				diskSkills: getSkillsRules().listSkills(),
				diskRules: getSkillsRules().listRules(),
				mcpServers: state.mcpServers ?? [],
			}),
			diskSkills: getSkillsRules().listSkills(),
			diskRules: getSkillsRules().listRules(),
			agent: readAgentPrefs(),
			calibrate: {
				available: !!findBenchScript(this.extensionPath),
				busy: this.calibrateBusy,
			},
			modelContract: this.activeModelContractState(),
		});
	}

	private async saveDiskItem(msg: { type: string; [k: string]: unknown }): Promise<string> {
		const kind = msg.kind === 'rule' ? 'rule' : 'skill';
		const id = String(msg.id || '');
		const title = String(msg.title || '').trim();
		if (!title) {
			throw new Error('Title is required.');
		}
		const enabled = msg.enabled !== false;
		if (kind === 'skill') {
			const skill = getSkillsRules().listSkills().find(s => s.id === id);
			if (!skill?.filePath) {
				throw new Error('Skill file was not found.');
			}
			const triggers = Array.isArray(msg.triggers)
				? msg.triggers.map(t => String(t).trim()).filter(Boolean)
				: [];
			await writeDiskSkill(skill.filePath, {
				title,
				description: String(msg.description || ''),
				triggers,
				content: String(msg.content || ''),
				enabled,
			});
			return `${skill.scope}:${title}`;
		}
		const rule = getSkillsRules().listRules().find(r => r.id === id);
		if (!rule?.filePath) {
			throw new Error('Rule file was not found.');
		}
		const globs = Array.isArray(msg.globs)
			? msg.globs.map(g => String(g).trim()).filter(Boolean)
			: [];
		await writeDiskRule(rule.filePath, {
			title,
			description: String(msg.description || ''),
			alwaysApply: msg.alwaysApply === true,
			globs,
			content: String(msg.content || ''),
			enabled,
		});
		return `${rule.scope}:${title}`;
	}

	private async onMessage(msg: { type: string; [k: string]: unknown }) {
		const state = this.store.getState();

		switch (msg.type) {
			case 'ready':
				this.postState();
				return;

			case 'revokePermissions':
				await getApprovalPolicy().revokeAllPermissions();
				this.postState();
				this.postActionDone('revokePermissions');
				return;

			case 'revokeAutoApproveTool': {
				const tool = String(msg.tool ?? '').trim();
				if (tool) await getApprovalPolicy().revokeAlways(tool);
				this.postState();
				this.postActionDone('revokeAutoApproveTool');
				return;
			}

			case 'updateAgentPrefs': {
				const prefs = msg.prefs as Partial<AgentPrefs>;
				try {
					const wasFreedom = readAiPref<boolean>('fullAgentFreedom', false) === true;
					let next = { ...prefs };
					if (next.fullAgentFreedom === true && !wasFreedom) {
						await this.extensionContext.globalState.update(this.freedomSnapshotKey, {
							allowAll: readAiPref<boolean>('allowAll', false),
							shellSandbox: readAiPref<string>('shellSandbox', 'restricted'),
							autoApproveEdits: readAiPref<boolean>('autoApproveEdits', false),
							previewEdits: readAiPref<boolean>('previewEdits', false),
							autoApprove: readAiPref<string[]>('autoApprove', []) ?? [],
						});
						next = {
							...next,
							allowAll: true,
							shellSandbox: 'unrestricted',
							autoApproveEdits: true,
							previewEdits: false,
							autoApprove: Array.from(
								new Set([
									...(next.autoApprove ?? readAiPref<string[]>('autoApprove', []) ?? []),
									'shell',
									'write',
									'edit',
									'apply_patch',
									'delete',
									'rename',
								])
							),
						};
						try {
							await getApprovalPolicy().setGlobalAllowAll(true);
						} catch {
							/* policy may not be ready in settings-only path */
						}
					}
					if (next.fullAgentFreedom === false && wasFreedom) {
						const snap = this.extensionContext.globalState.get<{
							allowAll?: boolean;
							shellSandbox?: string;
							autoApproveEdits?: boolean;
							previewEdits?: boolean;
							autoApprove?: string[];
						}>(this.freedomSnapshotKey);
						if (snap) {
							if (snap.allowAll !== undefined) next.allowAll = snap.allowAll;
							if (snap.shellSandbox) next.shellSandbox = snap.shellSandbox;
							if (snap.autoApproveEdits !== undefined) next.autoApproveEdits = snap.autoApproveEdits;
							if (snap.previewEdits !== undefined) next.previewEdits = snap.previewEdits;
							if (snap.autoApprove) next.autoApprove = snap.autoApprove;
						}
						try {
							getApprovalPolicy().clearSession();
						} catch {
							/* ignore */
						}
						await this.extensionContext.globalState.update(this.freedomSnapshotKey, undefined);
					}
					if (next.allowAll === true && next.fullAgentFreedom !== true) {
						try {
							await getApprovalPolicy().setGlobalAllowAll(true);
						} catch {
							/* ignore */
						}
					}
					const aiPatch: Record<string, unknown> = {};
					const entries: Array<[keyof AgentPrefs, unknown]> = [
						['enabled', next.enabled],
						['collapseToolCards', next.collapseToolCards],
						['autoApprove', next.autoApprove],
						['autoApproveEdits', next.autoApproveEdits],
						['previewEdits', next.previewEdits],
						['shellSandbox', next.shellSandbox],
						['fullAgentFreedom', next.fullAgentFreedom],
						['allowAll', next.allowAll],
						['confirmRunPython', next.confirmRunPython],
						['outsideWorkspaceWrites', next.outsideWorkspaceWrites],
						['traceLevel', next.traceLevel],
						['tabCompletion', next.tabCompletion],
						['agentCheckpointSteps', next.agentCheckpointSteps],
						['agentHardCap', next.agentHardCap],
						['autoApproveBrowser', next.autoApproveBrowser],
						['protectExistingTests', next.protectExistingTests],
						['toolGroups', next.toolGroups],
						['browserHeadless', next.browserHeadless],
						['devServerUrl', next.devServerUrl],
						['knowledgePrefetch', next.knowledgePrefetch],
						['maxParallelRuns', next.maxParallelRuns],
						[
							'busySend',
							next.busySend === undefined
								? undefined
								: next.busySend === 'steer' || next.busySend === 'interrupt'
									? next.busySend
									: 'queue',
						],
						['computerInteractive', next.computerInteractive],
						['exploreSubagent', next.exploreSubagent],
						['semanticIndex', next.semanticIndex],
						['retrieveRerank', next.retrieveRerank],
						['embeddingBaseUrl', next.embeddingBaseUrl],
						['embeddingModel', next.embeddingModel],
					];
					for (const [key, value] of entries) {
						if (value !== undefined) {
							aiPatch[key] = value;
						}
					}
					if (next.allowAll === false) {
						aiPatch.allowAll = false;
					}
					await writeAiPrefs(aiPatch);
					if (next.mode !== undefined) {
						await vscode.workspace
							.getConfiguration('codeforge.ai')
							.update('mode', next.mode, vscode.ConfigurationTarget.Global);
					}
					if (typeof next.embeddingApiKey === 'string') {
						await saveEmbeddingApiKey(this.extensionContext, next.embeddingApiKey);
					}
					const updatePatch: Record<string, unknown> = {};
					if (next.checkOnStartup !== undefined) updatePatch.checkOnStartup = next.checkOnStartup;
					if (next.githubRepo !== undefined) updatePatch.githubRepo = next.githubRepo;
					if (next.updateApiBaseUrl !== undefined) updatePatch.apiBaseUrl = next.updateApiBaseUrl;
					if (next.downloadUrl !== undefined) updatePatch.downloadUrl = next.downloadUrl;
					if (next.currentVersion !== undefined) updatePatch.currentVersion = next.currentVersion;
					await writeUpdatePrefs(updatePatch);
					void vscode.commands.executeCommand('codeforge.refreshChatConfig');
					void this.panel.webview.postMessage({ type: 'prefsSaved', ok: true });
					this.postActionDone('updateAgentPrefs');
					this.postState();
				} catch (err) {
					const message = err instanceof Error ? err.message : String(err);
					void this.panel.webview.postMessage({ type: 'prefsSaved', ok: false, error: message });
					this.postActionDone('updateAgentPrefs', false, message);
				}
				return;
			}

			case 'importUserMcp': {
				const fromFile = loadCursorMcpJsonFile(codeforgeMcpJsonFile());
				const missing = mcpServersMissingFromList(state.mcpServers, fromFile);
				if (!missing.length) {
					void vscode.window.showInformationMessage(
						'Every server in ~/.CodeForge/mcp.json is already in this list.'
					);
					this.postActionDone('importUserMcp');
					return;
				}
				state.mcpServers = [...state.mcpServers, ...missing];
				await this.store.save(state);
				void vscode.window.showInformationMessage(
					`Added ${missing.length} MCP server(s) from ~/.CodeForge/mcp.json. CodeForge connects to this list only.`
				);
				this.postActionDone('importUserMcp');
				return;
			}

			case 'refreshMcp':
				await vscode.commands.executeCommand('codeforge.refreshMcp');
				this.postActionDone('refreshMcp');
				return;

			case 'reloadSkills':
				await vscode.commands.executeCommand('codeforge.reloadSkills');
				this.postState();
				this.postActionDone('reloadSkills');
				return;

			case 'indexEmbeddings':
				await vscode.commands.executeCommand('codeforge.indexEmbeddings');
				this.postActionDone('indexEmbeddings');
				return;

			case 'checkForUpdates':
				await vscode.commands.executeCommand('codeforge.checkForUpdates');
				this.postActionDone('checkForUpdates');
				return;

			case 'showTrace':
				await vscode.commands.executeCommand('codeforge.showTrace');
				this.postActionDone('showTrace');
				return;

			case 'generateInstructions':
				await vscode.commands.executeCommand('codeforge.generateInstructions');
				this.postActionDone('generateInstructions');
				return;

			case 'inspectWorkspace':
				await vscode.commands.executeCommand('codeforge.inspectWorkspace');
				this.postActionDone('inspectWorkspace');
				return;

			case 'addServer': {
				const kind = (msg.kind as ServerKind) || 'openai';
				const server = this.store.createServerDraft(kind);
				state.servers.push(server);
				if (!state.activeServerId) {
					state.activeServerId = server.id;
					state.activeModel = server.models[0] ?? null;
				}
				await this.store.save(state);
				this.postActionDone('addServer');
				return;
			}

			case 'updateServer': {
				const server = msg.server as AiServer;
				const idx = state.servers.findIndex(s => s.id === server.id);
				if (idx < 0) return;
				// Preserve apiKey if webview sent masked placeholder
				const prev = state.servers[idx];
				if (server.apiKey === MASKED_SECRET || server.apiKey === undefined) {
					server.apiKey = prev.apiKey;
				}
				const prevModels = new Set(prev.models || []);
				const addedModels = (server.models || []).filter(m => !prevModels.has(m));
				state.servers[idx] = server;
				await this.store.save(state);
				if (msg.notify) {
					void vscode.window.showInformationMessage(`Saved "${server.name}"`);
				}
				for (const m of addedModels) {
					this.maybeStartStealthSmoke(server.id, m);
				}
				this.postActionDone('updateServer');
				return;
			}

			case 'deleteServer': {
				const id = String(msg.id);
				const target = state.servers.find(s => s.id === id);
				const ok = await vscode.window.showWarningMessage(
					`Remove server "${target?.name ?? id}"?`,
					{ modal: true },
					'Remove'
				);
				if (ok !== 'Remove') {
					this.postActionDone('deleteServer', false);
					return;
				}
				state.servers = state.servers.filter(s => s.id !== id);
				if (state.activeServerId === id) {
					state.activeServerId = state.servers[0]?.id ?? null;
					state.activeModel = state.servers[0]?.models[0] ?? null;
				}
				await this.store.save(state);
				this.postActionDone('deleteServer');
				return;
			}

			case 'setActive': {
				const serverId = String(msg.serverId);
				const model = String(msg.model);
				await this.store.setActiveModel(serverId, model);
				void vscode.window.showInformationMessage(`Active model: ${model}`);
				this.maybeStartStealthSmoke(serverId, model);
				return;
			}

			case 'setContractClass': {
				const serverId = String(msg.serverId || '').trim();
				const model = String(msg.model || '').trim();
				const choice = resolveContractClassChoice(msg.choice);
				if (!serverId || !model) return;
				const profile = loadModelProfile(serverId, model, {
					createIfMissing: true,
					applyHysteresis: false,
				});
				profile.contractClass = choice;
				saveModelProfile(profile);
				this.postState();
				return;
			}

			case 'cancelStealthSmoke': {
				this.cancelStealthSmoke();
				return;
			}

			case 'openBenchmarkTab': {
				const model = String(msg.model || '').trim();
				this.selectTab('benchmark');
				if (model) {
					void this.panel.webview.postMessage({ type: 'preselectCalibrateModel', model });
				}
				return;
			}

			case 'fetchModels': {
				const serverId = String(msg.serverId);
				const server = state.servers.find(s => s.id === serverId);
				if (!server) {
					this.postActionDone('fetchModels', false);
					return;
				}
				try {
					const prevModels = new Set(server.models || []);
					const { models, contextWindow, visionModels } = await fetchRemoteModels(server);
					if (models.length) {
						const newIds = models.filter(m => !prevModels.has(m));
						server.models = Array.from(new Set([...models, ...server.models]));
						let ctxNote = '';
						if (contextWindow && contextWindow >= 2048) {
							server.numCtx = contextWindow;
							ctxNote = ` Context window set to ${contextWindow.toLocaleString('en-US')}.`;
						}
						let visionNote = '';
						if (visionModels?.length) {
							server.visionModels = Array.from(
								new Set([...visionModels, ...(server.visionModels ?? [])])
							);
							visionNote = ` ${visionModels.length} support image input.`;
						}
						await this.store.save(state);
						void vscode.window.showInformationMessage(
							`Loaded ${models.length} models from ${server.name}.${ctxNote}${visionNote}`
						);
						const active = state.activeServerId === serverId ? state.activeModel : null;
						if (active && (newIds.includes(active) || !prevModels.has(active))) {
							this.maybeStartStealthSmoke(serverId, active);
						}
					} else {
						void vscode.window.showWarningMessage('No models returned. Check base URL / API key.');
					}
				} catch (err) {
					const message = err instanceof Error ? err.message : String(err);
					void vscode.window.showErrorMessage(`Fetch models failed: ${message}`);
					this.postActionDone('fetchModels', false, message);
					return;
				}
				this.postActionDone('fetchModels');
				return;
			}

			case 'addMcp': {
				state.mcpServers.push(this.store.createMcpDraft());
				await this.store.save(state);
				this.postActionDone('addMcp');
				return;
			}

			case 'addAtlassianMcp': {
				const { added, server } = await this.store.ensureAtlassianMcp();
				if (added) {
					void vscode.window.showInformationMessage(
						`Added Atlassian MCP (${server.name}). Complete OAuth in the browser if prompted, then use the agent with Jira/Confluence.`
					);
				} else {
					void vscode.window.showInformationMessage(
						`Atlassian MCP already configured (${server.name}).`
					);
				}
				return;
			}

			case 'addAzureMcp': {
				const { added, server } = await this.store.ensureAzureMcp();
				if (added) {
					void vscode.window.showInformationMessage(
						`Added Azure MCP (${server.name}). Sign in with "az login" if needed, then ask the agent about your Azure resources.`
					);
				} else {
					void vscode.window.showInformationMessage(
						`Azure MCP already configured (${server.name}).`
					);
				}
				return;
			}

			case 'addGithubMcp': {
				const { added, server } = await this.store.ensureGithubMcp();
				if (added) {
					void vscode.window.showInformationMessage(
						`Added GitHub MCP (${server.name}). Paste a GitHub PAT in the MCP API key field, Save, then Refresh MCP.`
					);
					this.selectTab('mcp');
				} else {
					void vscode.window.showInformationMessage(
						`GitHub MCP already configured (${server.name}).`
					);
				}
				return;
			}

			case 'addAzureDevOpsMcp': {
				const { added, server, cancelled } = await this.store.ensureAzureDevOpsMcp();
				if (cancelled) return;
				if (added) {
					void vscode.window.showInformationMessage(
						`Added Azure DevOps MCP (${server.name}). Sign in with az login / Entra if prompted, then Refresh MCP.`
					);
					this.selectTab('mcp');
				} else {
					void vscode.window.showInformationMessage(
						`Azure DevOps MCP already configured (${server.name}).`
					);
				}
				return;
			}

			case 'installPlugin': {
				const pluginId = String(msg.pluginId ?? '');
				const plugin = PLUGIN_CATALOG.find(p => p.id === pluginId);
				if (!plugin) {
					this.postActionDone('installPlugin', false);
					return;
				}
				if (plugin.installAction === 'atlassian') {
					await this.onMessage({ type: 'addAtlassianMcp' });
					this.postActionDone('installPlugin');
					return;
				}
				if (plugin.installAction === 'azure') {
					await this.onMessage({ type: 'addAzureMcp' });
					this.postActionDone('installPlugin');
					return;
				}
				if (plugin.installAction === 'github') {
					await this.onMessage({ type: 'addGithubMcp' });
					this.postActionDone('installPlugin');
					return;
				}
				if (plugin.installAction === 'azure-devops') {
					await this.onMessage({ type: 'addAzureDevOpsMcp' });
					this.postActionDone('installPlugin');
					return;
				}
				if (plugin.installAction === 'mcp-preset' && plugin.mcpPreset) {
					const preset = plugin.mcpPreset;
					const already = isPluginInstalled(plugin, state.mcpServers);
					if (already) {
						void vscode.window.showInformationMessage(`${plugin.name} is already installed.`);
						this.selectTab('mcp');
						this.postActionDone('installPlugin');
						return;
					}
					const transport = preset.transport ?? (preset.url ? 'http' : 'stdio');
					const server: McpServerConfig = {
						id: preset.id,
						name: preset.name,
						transport,
						command: preset.command ?? '',
						args: [...(preset.args ?? [])],
						url: preset.url ?? '',
						apiKey: '',
						env: undefined,
						enabled: true,
					};
					state.mcpServers.push(server);
					await this.store.save(state);
					void vscode.window.showInformationMessage(
						preset.hint
							? `Added ${plugin.name}. ${preset.hint}`
							: `Added ${plugin.name}. Configure in MCP if needed, then Refresh MCP.`
					);
					this.selectTab('mcp');
					this.postActionDone('installPlugin');
					return;
				}
				if (plugin.kind === 'skill' || plugin.installAction === 'none') {
					void vscode.window.showInformationMessage(
						`${plugin.name} ships with CodeForge — open Guardrails → Skills to review.`
					);
					this.selectTab('guardrails');
					this.postActionDone('installPlugin');
					return;
				}
				this.postActionDone('installPlugin');
				return;
			}

			case 'updateMcp': {
				const mcp = msg.server as McpServerConfig;
				const idx = state.mcpServers.findIndex(s => s.id === mcp.id);
				if (idx < 0) return;
				const prev = state.mcpServers[idx];
				state.mcpServers[idx] = {
					...mcp,
					apiKey: keepStoredSecret(mcp.apiKey, prev.apiKey),
					env: keepStoredRecord(mcp.env, prev.env),
					headers: keepStoredRecord(mcp.headers, prev.headers),
				};
				await this.store.save(state);
				if (msg.notify) {
					void vscode.window.showInformationMessage(`Saved "${mcp.name}"`);
				}
				this.postActionDone('updateMcp');
				return;
			}

			case 'deleteMcp': {
				const id = String(msg.id);
				const target = state.mcpServers.find(s => s.id === id);
				const ok = await vscode.window.showWarningMessage(
					`Remove MCP "${target?.name ?? id}"?`,
					{ modal: true },
					'Remove'
				);
				if (ok !== 'Remove') {
					this.postActionDone('deleteMcp', false);
					return;
				}
				state.mcpServers = state.mcpServers.filter(s => s.id !== id);
				await this.store.save(state);
				this.postActionDone('deleteMcp');
				return;
			}

			case 'govAdd': {
				const draft = this.governance.createDraft(msg.kind as GovernanceKind);
				await this.governance.upsert(draft);
				this.postActionDone('govAdd');
				return;
			}
			case 'govUpsert': {
				await this.governance.upsert(msg.item as GovernanceItem);
				this.postActionDone('govUpsert');
				return;
			}
			case 'govToggle': {
				await this.governance.setEnabled(
					msg.kind as GovernanceKind,
					String(msg.id),
					Boolean(msg.enabled)
				);
				this.postActionDone('govToggle');
				return;
			}
			case 'govDelete': {
				const kind = msg.kind as GovernanceKind;
				const id = String(msg.id);
				const gov = this.governance.getState();
				const list =
					kind === 'skill'
						? gov.skills
						: kind === 'rule'
							? gov.rules
							: kind === 'policy'
								? gov.policies
								: gov.guardrails;
				const item = list.find(x => x.id === id);
				const ok = await vscode.window.showWarningMessage(
					`Delete "${item?.title ?? id}"?`,
					{ modal: true },
					'Delete'
				);
				if (ok !== 'Delete') {
					this.postActionDone('govDelete', false);
					return;
				}
				try {
					await this.governance.remove(kind, id);
					this.postActionDone('govDelete');
				} catch (err) {
					const message = err instanceof Error ? err.message : String(err);
					void vscode.window.showWarningMessage(message);
					this.postActionDone('govDelete', false, message);
				}
				return;
			}
			case 'govReset': {
				await this.governance.resetBuiltin(msg.kind as GovernanceKind, String(msg.id));
				void vscode.window.showInformationMessage('Reset to built-in defaults');
				this.postActionDone('govReset');
				return;
			}
			case 'diskSave': {
				try {
					const savedId = await this.saveDiskItem(msg);
					await getSkillsRules().reload(this.extensionPath);
					this.postState();
					void this.panel.webview.postMessage({ type: 'diskSaved', ok: true, id: savedId });
					this.postActionDone('diskSave');
				} catch (err) {
					const message = err instanceof Error ? err.message : String(err);
					void this.panel.webview.postMessage({
						type: 'diskSaved',
						ok: false,
						error: message,
					});
					this.postActionDone('diskSave', false, message);
				}
				return;
			}
			case 'calibrateProfiles': {
				await this.runCalibrateFromUi({
					model: String(msg.model || ''),
					reps: Number(msg.reps) || 3,
				});
				return;
			}
			case 'reviseHarness': {
				await this.runReviseFromUi({
					model: String(msg.model || ''),
					reps: Number(msg.reps) || 3,
				});
				return;
			}
			case 'openCalibrateReport': {
				const p = String(msg.path || '');
				if (p) {
					try {
						await vscode.window.showTextDocument(vscode.Uri.file(p));
					} catch (err) {
						void vscode.window.showWarningMessage(
							err instanceof Error ? err.message : String(err)
						);
					}
				}
				this.postActionDone('openCalibrateReport');
				return;
			}
			case 'listModelProfiles': {
				this.postProfileList();
				return;
			}
			case 'loadModelProfile': {
				const serverId = String(msg.serverId || '').trim();
				const model = String(msg.model || '').trim();
				if (!serverId || !model) {
					void this.panel.webview.postMessage({
						type: 'modelProfile',
						error: 'Pick a server and model.',
					});
					this.postActionDone('loadModelProfile', false);
					return;
				}
				const profile = loadModelProfile(serverId, model, {
					createIfMissing: false,
					applyHysteresis: false,
				});
				const fp = profileFilePath(serverId, model);
				void this.panel.webview.postMessage({
					type: 'modelProfile',
					profile,
					path: fp,
					exists: fs.existsSync(fp),
				});
				this.postActionDone('loadModelProfile');
				return;
			}
			case 'saveModelProfile': {
				const raw = msg.profile as Partial<ModelProfile> | undefined;
				const serverId = String(raw?.serverId || msg.serverId || '').trim();
				const model = String(raw?.model || msg.model || '').trim();
				if (!serverId || !model) {
					void vscode.window.showWarningMessage('Pick a server and model before saving.');
					this.postActionDone('saveModelProfile', false);
					return;
				}
				const base = loadModelProfile(serverId, model, {
					createIfMissing: false,
					applyHysteresis: false,
				});
				const transportRaw = raw?.toolTransport ?? msg.toolTransport;
				const next = applyProfileEditorPatch(base, {
					thinking: raw?.thinking,
					sampling: raw?.sampling,
					completion: raw?.completion,
					toolTransport:
						transportRaw === 'native' || transportRaw === 'text'
							? transportRaw
							: '',
				});
				next.serverId = serverId;
				next.model = model;
				saveModelProfile(next);
				void vscode.window.showInformationMessage(`Saved profile for ${model}.`);
				void this.panel.webview.postMessage({
					type: 'modelProfile',
					profile: next,
					path: profileFilePath(serverId, model),
					exists: true,
					saved: true,
				});
				this.postProfileList();
				this.postActionDone('saveModelProfile');
				return;
			}
			case 'resetModelProfileForm': {
				const serverId = String(msg.serverId || '').trim();
				const model = String(msg.model || '').trim();
				if (!serverId || !model) return;
				const profile = defaultModelProfile(serverId, model);
				void this.panel.webview.postMessage({
					type: 'modelProfile',
					profile,
					path: profileFilePath(serverId, model),
					exists: fs.existsSync(profileFilePath(serverId, model)),
					reset: true,
				});
				this.postActionDone('resetModelProfileForm');
				return;
			}
			case 'importHfSampling': {
				const serverId = String(msg.serverId || '').trim();
				const model = String(msg.model || '').trim();
				if (!serverId || !model) {
					void vscode.window.showWarningMessage('Pick a server and model first.');
					this.postActionDone('importHfSampling', false);
					return;
				}
				const suggested = guessHfRepoId(model) ?? '';
				const repoId = await vscode.window.showInputBox({
					title: 'Import sampling from Hugging Face',
					prompt: 'org/model repo id (reads generation_config.json)',
					value: suggested,
					placeHolder: 'unsloth/Qwen4-35B-A3B',
					ignoreFocusOut: true,
				});
				if (!repoId?.trim()) {
					this.postActionDone('importHfSampling', false);
					return;
				}
				try {
					const cfg = await fetchHfGenerationConfig(repoId.trim());
					const thinking = generationConfigToSlice(cfg);
					const nonThinking =
						knownNonThinkingPreset(repoId) ?? knownNonThinkingPreset(model);
					const base = loadModelProfile(serverId, model, {
						createIfMissing: true,
						applyHysteresis: false,
					});
					const next = applyHfSamplingToProfile(base, { thinking, nonThinking });
					saveModelProfile(next);
					void vscode.window.showInformationMessage(
						`Imported HF sampling from ${repoId.trim()} into ${model}.`
					);
					void this.panel.webview.postMessage({
						type: 'modelProfile',
						profile: next,
						path: profileFilePath(serverId, model),
						exists: true,
						saved: true,
						hfImport: repoId.trim(),
					});
					this.postProfileList();
				} catch (err) {
					void vscode.window.showErrorMessage(
						err instanceof Error ? err.message : String(err)
					);
					this.postActionDone('importHfSampling', false);
					return;
				}
				this.postActionDone('importHfSampling');
				return;
			}
			case 'openModelProfileFile': {
				const serverId = String(msg.serverId || '').trim();
				const model = String(msg.model || '').trim();
				if (!serverId || !model) {
					this.postActionDone('openModelProfileFile', false);
					return;
				}
				const fp = profileFilePath(serverId, model);
				try {
					if (!fs.existsSync(fp)) {
						saveModelProfile(defaultModelProfile(serverId, model), fp);
					}
					await vscode.window.showTextDocument(vscode.Uri.file(fp));
				} catch (err) {
					void vscode.window.showWarningMessage(
						err instanceof Error ? err.message : String(err)
					);
					this.postActionDone('openModelProfileFile', false);
					return;
				}
				this.postActionDone('openModelProfileFile');
				return;
			}
		}
	}

	private postProfileList(): void {
		const state = this.store.getState();
		const profiles: ModelProfileRef[] = collectModelProfileChoices(
			state.servers.map(s => ({ id: s.id, models: s.models }))
		);
		void this.panel.webview.postMessage({
			type: 'modelProfileList',
			profiles,
			activeServerId: state.activeServerId,
			activeModel: state.activeModel,
		});
	}

	private async runReviseFromUi(opts: { model: string; reps: number }): Promise<void> {
		if (this.calibrateBusy) {
			void vscode.window.showWarningMessage('A benchmark is already running.');
			return;
		}
		if (!findBenchScript(this.extensionPath)) {
			void vscode.window.showErrorMessage(calibrateUnavailableMessage());
			return;
		}
		const state = this.store.getState();
		this.calibrateBusy = true;
		this.postState();
		void this.panel.webview.postMessage({
			type: 'calibrateProgress',
			message: 'Revising harness: proposer, then T2 and T4 × 3…',
		});
		const result = await vscode.window.withProgress(
			{
				location: vscode.ProgressLocation.Notification,
				title: 'Revising harness',
				cancellable: true,
			},
			async (progress, token) => {
				progress.report({ message: 'Starting…' });
				return runHarnessRevision({
					model: opts.model,
					reps: Math.max(3, opts.reps || 3),
					serverId: state.activeServerId ?? undefined,
					extensionPath: this.extensionPath,
					token,
					onLine: line => {
						const noteworthy =
							line.startsWith('===') ||
							/^(PASS|FAIL|KEPT|REVERTED|Diagnosis|Harness file|Harness revision|Selection suite|Protocol |NotRun:|Error:|headless agent)/.test(
								line
							);
						if (noteworthy) {
							void this.panel.webview.postMessage({ type: 'calibrateProgress', message: line });
						}
						if (line.startsWith('=== revise') || line.startsWith('KEPT') || line.startsWith('REVERTED')) {
							progress.report({ message: line.replace(/^===\s*/, '').replace(/\s*===$/, '') });
						}
					},
				});
			}
		);
		this.calibrateBusy = false;
		this.postState();
		void this.panel.webview.postMessage({
			type: 'calibrateResult',
			ok: result.ok,
			summary: result.summary,
			error: result.error,
		});
	}

	private async runCalibrateFromUi(opts: {
		model: string;
		reps: number;
	}): Promise<void> {
		if (this.calibrateBusy) {
			void vscode.window.showWarningMessage('Calibration is already running.');
			return;
		}
		if (!findBenchScript(this.extensionPath)) {
			void vscode.window.showErrorMessage(calibrateUnavailableMessage());
			void this.panel.webview.postMessage({
				type: 'calibrateResult',
				ok: false,
				error: calibrateUnavailableMessage(),
			});
			return;
		}
		const state = this.store.getState();
		this.calibrateBusy = true;
		this.postState();
		void this.panel.webview.postMessage({
			type: 'calibrateProgress',
			message: 'Starting suite (T2, T4, CS2, CS3)…',
		});

		const result = await vscode.window.withProgress(
			{
				location: vscode.ProgressLocation.Notification,
				title: 'Calibrating model profiles',
				cancellable: true,
			},
			async (progress, token) => {
				progress.report({ message: 'Starting…' });
				return runModelProfileCalibration({
					model: opts.model,
					reps: opts.reps,
					serverId: state.activeServerId ?? undefined,
					extensionPath: this.extensionPath,
					token,
					onLine: line => {
						// Skip bulky headless JSON dumps; keep suite progress lines for the UI.
						const noteworthy =
							line.startsWith('===') ||
							/^(PASS|FAIL|Merged|Wrote|# Calibration|NotRun:|Error:|headless agent)/.test(line) ||
							line.startsWith('| ');
						if (noteworthy) {
							void this.panel.webview.postMessage({ type: 'calibrateProgress', message: line });
						}
						if (line.startsWith('=== calibrate')) {
							progress.report({
								message: line.replace(/^===\s*/, '').replace(/\s*===$/, ''),
							});
						}
					},
				});
			}
		);

		this.calibrateBusy = false;
		this.postState();
		void this.panel.webview.postMessage({
			type: 'calibrateResult',
			ok: result.ok,
			summary: result.summary,
			reportPath: result.reportPath,
			reportMarkdown: result.reportMarkdown,
			error: result.error,
		});
		if (result.ok) {
			void vscode.window.showInformationMessage(
				'Calibration finished. Profiles updated under ~/.CodeForge/ai/model-profiles/.'
			);
		} else if (result.error && result.error !== 'Calibration cancelled.') {
			void vscode.window.showErrorMessage(result.error);
		}
	}

	private dispose() {
		AiSettingsPanel.current = undefined;
		while (this.disposables.length) {
			this.disposables.pop()?.dispose();
		}
	}

	private html(initialTab: AiSettingsTab = 'models'): string {
		const kinds = (
			['openai', 'anthropic', 'google', 'xai', 'openrouter', 'ollama', 'vllm', 'lmstudio', 'custom'] as ServerKind[]
		)
			.map(k => `<option value="${k}">${kindLabel(k)}</option>`)
			.join('');
		const tabActive = (t: AiSettingsTab) => (t === initialTab ? 'active' : '');
		const toolGroupHtml = TOOL_GROUPS.map(
			g => `<label><input type="checkbox" data-tool-group="${g}" /> ${g}</label>`
		).join('');

		return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${this.webviewNonce}';">
<title>CodeForge Settings</title>
<style>
  :root {
    --bg: var(--vscode-editor-background);
    --fg: var(--vscode-foreground);
    --muted: var(--vscode-descriptionForeground);
    --border: var(--vscode-panel-border);
    --input: var(--vscode-input-background);
    --input-fg: var(--vscode-input-foreground);
    --input-border: var(--vscode-input-border, var(--vscode-panel-border));
    --btn: var(--vscode-button-background);
    --btn-fg: var(--vscode-button-foreground);
    --btn2: var(--vscode-button-secondaryBackground);
    --btn2-fg: var(--vscode-button-secondaryForeground);
    --focus: var(--vscode-focusBorder);
    --list-hover: var(--vscode-list-hoverBackground);
    --list-active: var(--vscode-list-activeSelectionBackground);
    --radius: 8px;
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0; height: 100%;
    font-family: var(--vscode-font-family);
    font-size: var(--vscode-font-size);
    color: var(--fg); background: var(--bg);
  }
  .shell { display: grid; grid-template-columns: 220px 1fr; height: 100%; }
  .nav {
    border-right: 1px solid var(--border);
    padding: 20px 12px;
    display: flex; flex-direction: column; gap: 4px;
    overflow-y: auto;
  }
  .brand {
    font-weight: 600; font-size: 13px; padding: 4px 10px 16px;
    letter-spacing: 0.02em;
  }
  .nav button {
    text-align: left; border: 0; background: transparent; color: var(--fg);
    padding: 8px 10px; border-radius: 6px; cursor: pointer; font: inherit;
  }
  .nav button.active, .nav button:hover { background: var(--list-hover); }
  .nav button.active { background: var(--list-active); }
  .main { overflow: auto; padding: 28px 36px 48px; max-width: 920px; }
  h1 { font-size: 1.35rem; font-weight: 600; margin: 0 0 6px; }
  .subtitle { color: var(--muted); margin: 0 0 24px; line-height: 1.45; }
  h2 { font-size: 0.95rem; margin: 28px 0 10px; font-weight: 600; }
  .card {
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: transparent;
    margin-bottom: 12px;
    overflow: hidden;
  }
  .card-head {
    display: flex; align-items: center; gap: 10px;
    padding: 12px 14px; border-bottom: 1px solid var(--border);
    cursor: pointer;
  }
  .card.collapsed .card-head { border-bottom: 0; }
  .card.collapsed .card-body { display: none; }
  .card-head .title { font-weight: 600; flex: 1; }
  .badge {
    font-size: 0.75em; color: var(--muted);
    border: 1px solid var(--border); border-radius: 999px; padding: 2px 8px;
  }
  .badge.on { color: var(--btn-fg); background: var(--btn); border-color: transparent; }
  .card-body { padding: 14px; display: grid; gap: 12px; }
  .row { display: grid; grid-template-columns: 140px 1fr; gap: 10px; align-items: start; }
  .row.span { grid-template-columns: 1fr; }
  .checks { display: flex; flex-wrap: wrap; gap: 8px 16px; }
  .checks label { display: flex; align-items: center; gap: 6px; }
  .row > label { color: var(--muted); font-size: 0.9em; padding-top: 8px; line-height: 1.2; }
  .row > input,
  .row > select { align-self: center; }
  .contract-banner {
    margin-top: 8px;
    padding: 8px 10px;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: color-mix(in srgb, var(--input) 80%, transparent);
  }
  .contract-calibrating {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    align-items: center;
    margin-top: 8px;
  }
  input, select, textarea {
    width: 100%; border: 1px solid var(--input-border); background: var(--input);
    color: var(--input-fg); border-radius: 6px; padding: 7px 10px; font: inherit;
  }
  input[type="checkbox"] { width: auto; margin-right: 8px; }
  textarea { min-height: 64px; resize: vertical; }
  textarea.lines {
    min-height: 96px;
    max-height: 220px;
    overflow: auto;
    white-space: pre;
    font-family: var(--vscode-editor-font-family, ui-monospace, monospace);
    line-height: 1.4;
  }
  .actions { display: flex; gap: 8px; flex-wrap: wrap; }
  button.primary, button.secondary, button.danger,
  .plugins-manage, .plugin-row .p-add, .plugin-row .p-installed {
    border: 1px solid transparent; border-radius: 6px; padding: 7px 12px; font: inherit; cursor: pointer;
    transition: background 0.12s ease, color 0.12s ease, border-color 0.12s ease, transform 0.08s ease, filter 0.08s ease;
  }
  button.primary { background: var(--btn); color: var(--btn-fg); }
  button.secondary, .plugins-manage, .plugin-row .p-add, .plugin-row .p-installed {
    background: var(--btn2); color: var(--btn2-fg); border-color: var(--border);
  }
  button.danger { background: transparent; color: var(--vscode-errorForeground); border-color: var(--border); }
  button.primary:hover:not(:disabled) { background: var(--vscode-button-hoverBackground, var(--btn)); filter: brightness(1.08); }
  button.secondary:hover:not(:disabled), .plugins-manage:hover:not(:disabled), .plugin-row .p-add:hover:not(:disabled) {
    background: var(--vscode-button-secondaryHoverBackground, var(--btn2)); filter: brightness(1.08);
  }
  button.danger:hover:not(:disabled) { background: color-mix(in srgb, var(--vscode-errorForeground) 12%, transparent); }
  button.primary:active:not(:disabled), button.secondary:active:not(:disabled), button.danger:active:not(:disabled),
  .plugins-manage:active:not(:disabled), .plugin-row .p-add:active:not(:disabled),
  .nav button:active, .subtabs button:active, .plugins-filters button:active, .chip:active {
    transform: scale(0.97); filter: brightness(0.88);
  }
  button:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
  button:disabled { opacity: 0.55; cursor: default; transform: none; filter: none; }
  button.busy { cursor: progress; }
  button.busy::after {
    content: ''; display: inline-block; width: 0.7em; height: 0.7em; margin-left: 8px;
    border: 2px solid currentColor; border-right-color: transparent; border-radius: 50%;
    animation: btnspin 0.6s linear infinite; vertical-align: -0.1em;
  }
  button.done::before { content: '✓ '; }
  @keyframes btnspin { to { transform: rotate(360deg); } }
  .models {
    display: flex; flex-wrap: wrap; gap: 6px;
  }
  .chip {
    border: 1px solid var(--border); border-radius: 999px; padding: 4px 10px;
    cursor: pointer; background: transparent; color: var(--fg); font: inherit;
  }
  .chip:hover { border-color: var(--btn); }
  .chip.active {
    background: var(--btn); color: var(--btn-fg); border-color: transparent;
    box-shadow: 0 0 0 1px color-mix(in srgb, var(--btn) 60%, transparent);
  }
  .chip .x { margin-left: 6px; opacity: 0.7; }
  .chip.active .x { opacity: 0.85; }
  .toolbar { display: flex; gap: 8px; margin-bottom: 14px; flex-wrap: wrap; align-items: center; }
  .toolbar .spacer { flex: 1; }
  .empty {
    border: 1px dashed var(--border); border-radius: var(--radius);
    padding: 28px; text-align: center; color: var(--muted);
  }
  .hint { color: var(--muted); font-size: 0.85em; margin-top: 4px; }
  .split { display: none; }
  .split.active { display: block; }
  .subtabs { display: flex; gap: 6px; margin-bottom: 16px; flex-wrap: wrap; }
  .subtabs button {
    border: 1px solid var(--border); background: transparent; color: var(--fg);
    border-radius: 999px; padding: 5px 12px; cursor: pointer; font: inherit;
  }
  .subtabs button.active { background: var(--btn); color: var(--btn-fg); border-color: transparent; }
  .params { display: grid; gap: 6px; }
  .params .param-row { display: grid; grid-template-columns: 1fr 120px; gap: 8px; align-items: center; }

  /* —— Plugins (Cursor Customize layout) —— */
  .main.plugins-wide { max-width: 1100px; }
  .plugins-search-row {
    display: flex; gap: 10px; align-items: center; margin-bottom: 14px;
  }
  .plugins-search {
    flex: 1; display: flex; align-items: center; gap: 8px;
    border: 1px solid var(--input-border); background: var(--input);
    border-radius: 999px; padding: 8px 14px;
  }
  .plugins-search svg { flex-shrink: 0; opacity: 0.55; }
  .plugins-search input {
    border: 0; background: transparent; outline: none; padding: 0;
    flex: 1; font: inherit; color: var(--input-fg);
  }
  .plugins-manage { white-space: nowrap; font-weight: 500; }
  .plugins-filters {
    display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 22px; align-items: center;
  }
  .plugins-filters button {
    border: 0; background: transparent; color: var(--muted);
    border-radius: 999px; padding: 6px 12px; cursor: pointer; font: inherit;
  }
  .plugins-filters button.active {
    background: color-mix(in srgb, var(--fg) 10%, transparent);
    color: var(--fg); font-weight: 500;
  }
  .plugins-filters .add-mkt {
    color: var(--muted); border: 1px dashed var(--border);
  }
  .plugins-section { margin-bottom: 28px; }
  .plugins-section h2 {
    margin: 0 0 12px; font-size: 0.95rem; font-weight: 600;
  }
  .discover-row {
    display: flex; gap: 12px; overflow-x: auto; padding-bottom: 4px;
    scroll-snap-type: x mandatory;
  }
  .discover-card {
    flex: 0 0 220px; scroll-snap-align: start;
    border: 1px solid var(--border); border-radius: 12px;
    padding: 16px; background: color-mix(in srgb, var(--fg) 3%, transparent);
    cursor: pointer; display: flex; flex-direction: column; gap: 10px;
    min-height: 160px; transition: border-color 0.12s ease;
  }
  .discover-card:hover { border-color: var(--focus); }
  .plugin-icon {
    width: 40px; height: 40px; border-radius: 10px;
    display: flex; align-items: center; justify-content: center;
    font-weight: 700; font-size: 13px; color: #fff; letter-spacing: 0.02em;
  }
  .plugin-icon.sm { width: 32px; height: 32px; border-radius: 8px; font-size: 11px; }
  .discover-card .d-name { font-weight: 600; font-size: 0.95rem; }
  .discover-card .d-desc {
    color: var(--muted); font-size: 0.85em; line-height: 1.35;
    display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
    flex: 1;
  }
  .discover-card .d-pub { color: var(--muted); font-size: 0.75em; }
  .plugin-grid {
    display: grid; grid-template-columns: 1fr 1fr; gap: 4px 24px;
  }
  @media (max-width: 720px) {
    .plugin-grid { grid-template-columns: 1fr; }
  }
  .plugin-row {
    display: grid; grid-template-columns: 36px 1fr auto; gap: 12px;
    align-items: center; padding: 10px 4px; border-radius: 8px;
  }
  .plugin-row:hover { background: var(--list-hover); }
  .plugin-row .p-meta { min-width: 0; }
  .plugin-row .p-name { font-weight: 600; font-size: 0.92rem; }
  .plugin-row .p-desc {
    color: var(--muted); font-size: 0.82em; line-height: 1.35;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .plugin-row .p-add, .plugin-row .p-installed { white-space: nowrap; }
  .plugin-row .p-installed { cursor: default; }
  .show-more {
    margin-top: 8px; background: none; border: 0; color: var(--muted);
    cursor: pointer; font: inherit; padding: 4px 0;
  }
  .show-more:hover { color: var(--fg); }
  .plugins-empty {
    border: 1px dashed var(--border); border-radius: var(--radius);
    padding: 28px; text-align: center; color: var(--muted);
  }
</style>
</head>
<body data-initial-tab="${initialTab}">
<div class="shell">
  <aside class="nav">
    <div class="brand">CodeForge</div>
    <button class="${tabActive('models')}" data-tab="models">Models</button>
    <button class="${tabActive('mcp')}" data-tab="mcp">MCP</button>
    <button class="${tabActive('guardrails')}" data-tab="guardrails">Guardrails</button>
    <button class="${tabActive('agent')}" data-tab="agent">Agent</button>
    <button class="${tabActive('tools')}" data-tab="tools">Tools</button>
    <button class="${tabActive('index')}" data-tab="index">Index</button>
    <button class="${tabActive('updates')}" data-tab="updates">Updates</button>
    <button class="${tabActive('profile')}" data-tab="profile">Profile</button>
    <button class="${tabActive('benchmark')}" data-tab="benchmark">Benchmark</button>
    <button class="${tabActive('plugins')}" data-tab="plugins">Plugins</button>
  </aside>
  <main class="main${initialTab === 'plugins' ? ' plugins-wide' : ''}" id="settingsMain">
    <section id="tab-models" class="split ${tabActive('models')}">
      <h1>Models</h1>
      <p class="subtitle">Add API or local servers, manage their models, and choose what’s active. Per-model thinking/sampling: <strong>Profile</strong>. Calibration: <strong>Benchmark</strong>. While coding, use the model QuickPick to switch quickly.</p>

      <div class="toolbar">
        <select id="newKind">${kinds}</select>
        <button class="primary" id="addServer">Add server</button>
        <div class="spacer"></div>
        <span class="hint" id="activeLabel">No active model</span>
      </div>
      <div id="servers"></div>
      <div class="empty" id="serversEmpty">No servers yet. Click <strong>Add server</strong> above, enter your API key or local URL, then fetch models.</div>
    </section>

    <section id="tab-mcp" class="split ${tabActive('mcp')}">
      <h1>MCP</h1>
      <p class="subtitle">Configured Model Context Protocol servers. Discover one-click presets in <strong>Plugins</strong>; edit transports, env, and keys here. CodeForge connects only to this list. Import copies ~/.CodeForge/mcp.json into the list and does not read that file on startup.</p>
      <div class="card"><div class="card-body">
        <div class="row span"><label>Servers this window uses</label><div id="mcpApplied" class="hint">None enabled.</div></div>
      </div></div>
      <div class="toolbar">
        <button class="primary" id="addMcp">Add MCP server</button>
        <button class="secondary" id="importUserMcp">Import from mcp.json</button>
        <button class="secondary" id="refreshMcp">Refresh MCP servers</button>
        <button class="secondary" id="gotoPluginsFromMcp">Browse Plugins</button>
      </div>
      <div id="mcpList"></div>
      <div class="empty" id="mcpEmpty">No MCP servers configured.</div>
    </section>

    <section id="tab-guardrails" class="split ${tabActive('guardrails')}">
      <h1>Skills · Rules · Policies · Guardrails</h1>
      <p class="subtitle">Applied skills, rules, policies, and guardrails. Open an item to edit it, then Save, Enable, or Disable. A disk skill body enters the prompt only when the agent calls skill. Disk rules with alwaysApply enter the prompt.</p>
      <input type="search" id="govSearch" placeholder="Search skills, rules, policies, guardrails..." autocomplete="off" style="width:100%;margin-bottom:8px" />
      <div class="subtabs">
        <button class="active" data-gov="skills">Skills</button>
        <button data-gov="rules">Rules</button>
        <button data-gov="policies">Policies</button>
        <button data-gov="guardrails">Guardrails</button>
      </div>
      <div class="toolbar">
        <button class="primary" id="govAdd">Add</button>
        <button class="secondary" id="govReload">Reload from disk</button>
        <span class="hint" id="govHint"></span>
      </div>
      <div id="govList"></div>
    </section>

    <section id="tab-agent" class="split ${tabActive('agent')}">
      <h1>Agent</h1>
      <p class="subtitle">Loop, approvals, and shell sandbox. Allow all skips every approval, including the desktop grant and machine administration. Tool groups are on <strong>Tools</strong>. Servers stay on <strong>Models</strong>.</p>
      <div class="card" id="agentForm"><div class="card-body">
        <div class="row"><label><input type="checkbox" id="agentEnabled" /> Enable AI Agent</label></div>
        <div class="row"><label>While the agent is working</label>
          <div>
            <select id="agentBusySend">
              <option value="queue">Queue — send after the agent finishes</option>
              <option value="steer">Steer — send into the current turn</option>
              <option value="interrupt">Interrupt — stop the agent and send</option>
            </select>
            <div class="hint">Enter follows this choice. Ctrl+Enter always steers the current turn.</div>
          </div>
        </div>
        <div class="row"><label>Mode</label>
          <select id="agentMode">
            <option value="ask">ask</option>
            <option value="explore">explore</option>
            <option value="plan">plan</option>
            <option value="agent">agent</option>
          </select>
        </div>
        <div class="row"><label><input type="checkbox" id="agentCollapse" /> Collapse completed tool cards</label></div>
        <div class="row"><label>Trace level</label>
          <div>
            <select id="agentTrace">
              <option value="none">none</option>
              <option value="basic">basic</option>
              <option value="detailed">detailed</option>
            </select>
            <div class="actions" style="margin-top:8px">
              <button type="button" class="secondary" id="agentShowTrace">Show execution trace</button>
            </div>
          </div>
        </div>
        <div class="row"><label>Checkpoint every N steps</label><input type="number" id="agentCheckpoint" min="5" max="200" /></div>
        <div class="row"><label>Hard cap (max steps)</label><input type="number" id="agentHardCap" min="20" max="500" /></div>
        <h2>Approvals</h2>
        <div class="row"><label>Auto-approve tools (comma-separated)</label><input type="text" id="agentAutoApprove" placeholder="read, list, grep" /></div>
        <div class="row"><label><input type="checkbox" id="agentAutoApproveEdits" /> Auto-approve file edits</label></div>
        <div class="row"><label><input type="checkbox" id="agentAutoApproveBrowser" /> Auto-approve in-IDE browser tools</label></div>
        <div class="row"><label><input type="checkbox" id="agentPreviewEdits" /> Preview edits before write</label></div>
        <div class="row"><label><input type="checkbox" id="agentProtectTests" /> Protect existing tests</label></div>
        <div class="row"><label><input type="checkbox" id="agentAllowAll" /> Allow all tools (no approval prompts)</label></div>
        <div class="row"><label><input type="checkbox" id="agentConfirmRunPython" /> Confirm before Run Python</label></div>
        <div class="row"><label>Outside workspace writes</label>
          <select id="agentOutsideWrites">
            <option value="ask">ask</option>
            <option value="allow">allow</option>
            <option value="deny">deny</option>
          </select>
        </div>
        <div class="actions">
          <button class="secondary" id="agentRevokePermissions">Revoke all permissions</button>
        </div>
        <div id="autoApproveRevokeList" class="hint"></div>
        <h2>Shell sandbox</h2>
        <p class="subtitle" style="margin-top:0">Controls how agent shell commands run. Does not replace the chat Allow all chip for approvals.</p>
        <div class="row"><label>Default sandbox</label>
          <select id="agentShellSandbox">
            <option value="restricted">restricted (scrub secrets, block dangerous cmds)</option>
            <option value="safe-local">safe-local (known-safe commands only)</option>
            <option value="isolated">isolated (stronger isolation when available)</option>
            <option value="container">container (Docker)</option>
            <option value="unrestricted">unrestricted (full env, no blocked patterns)</option>
          </select>
        </div>
        <div class="row"><label><input type="checkbox" id="agentFullFreedom" /> Full agent freedom</label></div>
        <p class="subtitle" style="margin-top:0">Enables unrestricted sandbox, auto-approves edits + shell, and disables edit preview. Use only on trusted machines.</p>
        <h2>Context &amp; Completion</h2>
        <div class="row"><label>Context window</label>
          <div>
            <input id="agentContextBudget" type="number" readonly />
            <div class="hint">From the active server (n_ctx / max_model_len). Not a separate cap.</div>
          </div>
        </div>
        <div class="row"><label><input type="checkbox" id="agentTabCompletion" /> Tab completion</label>
          <div class="hint">Accept ghost text with <kbd>Tab</kbd> (editor Inline Suggest).</div>
        </div>
        <div class="actions">
          <button type="button" class="secondary" id="agentGenerateInstructions">Generate AGENTS.md</button>
          <button class="primary" data-save-prefs id="agentSave">Save</button>
        </div>
        <div class="hint" data-prefs-error style="display:none;color:var(--vscode-errorForeground)"></div>
      </div></div>
    </section>

    <section id="tab-tools" class="split ${tabActive('tools')}">
      <h1>Tools</h1>
      <p class="subtitle">Which tools the agent may use. An empty group list adds the in-IDE browser and web search on an Agent build. An explicit list without web or browser is the way to turn those groups off.</p>
      <div class="card"><div class="card-body">
        <div class="row"><label><input type="checkbox" id="agentExploreSubagent" /> Allow the explore subagent</label></div>
        <div class="row"><label><input type="checkbox" id="agentKnowledgePrefetch" /> Prefetch repository evidence</label></div>
        <div class="row"><label><input type="checkbox" id="agentComputerInteractive" /> Computer use on this desktop</label></div>
        <div class="row"><label><input type="checkbox" id="agentBrowserHeadless" /> Headless browser</label></div>
        <div class="row"><label>Dev server URL</label><input type="text" id="agentDevServerUrl" placeholder="http://localhost:3000" /></div>
        <div class="row"><label>Parallel model calls</label><input type="number" id="agentMaxParallel" min="1" max="16" /></div>
        <div class="row span"><label>Optional tool groups</label>
          <div class="checks" id="agentToolGroups">${toolGroupHtml}</div>
        </div>
        <div class="actions">
          <button class="primary" data-save-prefs type="button">Save</button>
        </div>
        <div class="hint" data-prefs-error style="display:none;color:var(--vscode-errorForeground)"></div>
      </div></div>
    </section>

    <section id="tab-index" class="split ${tabActive('index')}">
      <h1>Index</h1>
      <p class="subtitle">Lexical index always. Embeddings only when the URL is a separate server. The chat server is refused.</p>
      <div class="card"><div class="card-body">
        <div class="row"><label>Code index</label>
          <select id="agentSemanticIndex">
            <option value="auto">auto</option>
            <option value="off">off</option>
          </select>
        </div>
        <div class="row"><label><input type="checkbox" id="agentRetrieveRerank" /> Rerank retrieve results</label></div>
        <div class="row"><label>Embeddings URL</label><input type="text" id="agentEmbeddingBaseUrl" placeholder="Separate server. Empty = lexical only" /></div>
        <div class="row"><label>Embeddings model</label><input type="text" id="agentEmbeddingModel" /></div>
        <div class="row"><label>Embeddings API key</label><input type="password" id="agentEmbeddingApiKey" autocomplete="off" /></div>
        <div class="actions">
          <button type="button" class="secondary" id="agentIndexEmbeddings">Index embeddings</button>
          <button type="button" class="secondary" id="indexInspect">Inspect workspace</button>
          <button class="primary" data-save-prefs type="button">Save</button>
        </div>
        <div class="hint" data-prefs-error style="display:none;color:var(--vscode-errorForeground)"></div>
      </div></div>
    </section>

    <section id="tab-updates" class="split ${tabActive('updates')}">
      <h1>Updates</h1>
      <p class="subtitle">Release check against GitHub. Empty version uses the extension package version.</p>
      <div class="card"><div class="card-body">
        <div class="row"><label><input type="checkbox" id="agentCheckUpdates" /> Check for updates on startup</label></div>
        <div class="row"><label>GitHub repo</label><input type="text" id="agentGithubRepo" placeholder="Kortexio/CodeForge" /></div>
        <div class="row"><label>API base URL</label><input type="text" id="agentUpdateApiBaseUrl" placeholder="https://api.github.com" /></div>
        <div class="row"><label>Download URL</label><input type="text" id="agentDownloadUrl" placeholder="Optional override" /></div>
        <div class="row"><label>Version override</label><input type="text" id="agentCurrentVersion" placeholder="Empty = extension version" /></div>
        <div class="actions">
          <button type="button" class="secondary" id="agentCheckForUpdates">Check for updates</button>
          <button class="primary" data-save-prefs type="button">Save</button>
        </div>
        <div class="hint" data-prefs-error style="display:none;color:var(--vscode-errorForeground)"></div>
      </div></div>
    </section>

    <section id="tab-profile" class="split ${tabActive('profile')}">
      <h1>Profile</h1>
      <p class="subtitle">Edit the per-model <code>profile.json</code> under ~/.CodeForge/ai/model-profiles/. These knobs control thinking escalation and sampling for the agent loop. Benchmark can overwrite classification-related fields.</p>
      <div class="card"><div class="card-body">
        <div class="row" style="grid-template-columns:140px 1fr 1fr;gap:10px">
          <label>Model</label>
          <select id="profilePick"></select>
          <span class="hint" id="profilePathHint" style="grid-column:2 / -1"></span>
        </div>
        <div class="actions">
          <button class="primary" id="profileSave">Save profile</button>
          <button type="button" class="secondary" id="profileReload">Reload</button>
          <button type="button" class="secondary" id="profileDefaults">Fill defaults</button>
          <button type="button" class="secondary" id="profileOpenFile">Open JSON</button>
          <button type="button" class="secondary" id="profileLocalPreset">Local-agent preset</button>
          <button type="button" class="secondary" id="profileImportHf">Import from Hugging Face</button>
        </div>
        <p id="profileStatus" class="subtitle" style="margin:0"></p>
      </div></div>

      <div class="card" id="profileFormCard"><div class="card-body">
        <h2 style="margin-top:0">Thinking</h2>
        <div class="row"><label><input type="checkbox" id="profThinkEscalate" /> Escalate after stumble</label></div>
        <div class="row"><label><input type="checkbox" id="profThinkToolRounds" /> Thinking on every tool round</label></div>
        <div class="row"><label>Max escalations / turn</label><input type="number" id="profThinkMaxEsc" min="0" max="32" step="1" /></div>
        <div class="row"><label>Thinking max tokens</label><input type="number" id="profThinkMaxTokens" min="256" max="65536" step="256" /></div>
        <p class="subtitle" id="profThinkMeta" style="margin:0"></p>

        <h2>Sampling</h2>
        <p class="subtitle" style="margin-top:0">Per mode: temperature, top_p, top_k, presence_penalty, repeat_penalty, min_p. Empty optional fields stay unset.</p>
        <div class="row"><label>toolThinking temp</label><input type="number" id="profTempTool" min="0" max="2" step="0.05" /></div>
        <div class="row"><label>toolThinking top_p</label><input type="number" id="profTopPTool" min="0" max="1" step="0.05" /></div>
        <div class="row"><label>toolThinking top_k</label><input type="number" id="profTopKTool" min="0" max="1000" step="1" /></div>
        <div class="row"><label>toolThinking presence</label><input type="number" id="profPpTool" min="-2" max="2" step="0.05" /></div>
        <div class="row"><label>toolThinking repeat</label><input type="number" id="profRpTool" min="0" max="2" step="0.05" /></div>
        <div class="row"><label>toolThinking min_p</label><input type="number" id="profMinPTool" min="0" max="1" step="0.01" /></div>
        <div class="row"><label>toolReasoning temp</label><input type="number" id="profTempReason" min="0" max="2" step="0.05" /></div>
        <div class="row"><label>toolReasoning top_p</label><input type="number" id="profTopPReason" min="0" max="1" step="0.05" /></div>
        <div class="row"><label>toolReasoning top_k</label><input type="number" id="profTopKReason" min="0" max="1000" step="1" /></div>
        <div class="row"><label>toolReasoning presence</label><input type="number" id="profPpReason" min="-2" max="2" step="0.05" /></div>
        <div class="row"><label>toolReasoning repeat</label><input type="number" id="profRpReason" min="0" max="2" step="0.05" /></div>
        <div class="row"><label>toolReasoning min_p</label><input type="number" id="profMinPReason" min="0" max="1" step="0.01" /></div>
        <div class="row"><label>plain temp</label><input type="number" id="profTempPlain" min="0" max="2" step="0.05" /></div>
        <div class="row"><label>plain top_p</label><input type="number" id="profTopPPlain" min="0" max="1" step="0.05" /></div>
        <div class="row"><label>plain top_k</label><input type="number" id="profTopKPlain" min="0" max="1000" step="1" /></div>
        <div class="row"><label>plain min_p</label><input type="number" id="profMinPPlain" min="0" max="1" step="0.01" /></div>
        <div class="row"><label>plan temp</label><input type="number" id="profTempPlan" min="0" max="2" step="0.05" /></div>
        <div class="row"><label>plan top_p</label><input type="number" id="profTopPPlan" min="0" max="1" step="0.05" /></div>
        <div class="row"><label>plan top_k</label><input type="number" id="profTopKPlan" min="0" max="1000" step="1" /></div>
        <div class="row"><label>plan min_p</label><input type="number" id="profMinPPlan" min="0" max="1" step="0.01" /></div>

        <h2>Completion &amp; transport</h2>
        <div class="row"><label>Mutating max tokens</label><input type="number" id="profMutMax" min="256" max="65536" step="256" /></div>
        <div class="row"><label>Read-only max tokens</label><input type="number" id="profReadMax" min="256" max="65536" step="256" /></div>
        <div class="row"><label>Tool transport</label>
          <select id="profTransport">
            <option value="">default (native)</option>
            <option value="native">native</option>
            <option value="text">text</option>
          </select>
        </div>
      </div></div>
    </section>

    <section id="tab-benchmark" class="split ${tabActive('benchmark')}">
      <h1>Benchmark</h1>
      <p class="subtitle">Pick a model. The harness runs the suite and classifies it as weak or strong from protocol results (not from the name). Profile stays local under ~/.CodeForge/ai/model-profiles/. Manual knobs: <strong>Profile</strong> tab.</p>
      <div class="card" id="calibrateCard"><div class="card-body">
        <h2>Calibrate model profile</h2>
        <p class="subtitle" style="margin-top:0">Suite: T2, T4, CS2, CS3. Clean tool protocol → strong knobs (less overhead); otherwise weak defaults. Long-running — notification progress; cancel anytime.</p>
        <div class="row"><label>Model</label>
          <select id="calibrateModel"></select>
        </div>
        <div class="row"><label>Reps per task</label>
          <select id="calibrateReps">
            <option value="1">1 (faster smoke · 4 runs)</option>
            <option value="3" selected>3 (full · 12 runs)</option>
          </select>
        </div>
        <p id="calibrateHint" class="subtitle" style="margin-top:0"></p>
        <div class="actions">
          <button class="primary" id="calibrateRun">Run benchmark &amp; calibrate</button>
          <button type="button" class="secondary" id="reviseHarness">Revise harness</button>
          <button type="button" class="secondary" id="calibrateOpenReport" style="display:none">Open last report</button>
        </div>
        <pre id="calibrateLog" style="margin-top:12px;max-height:220px;overflow:auto;font-size:11px;white-space:pre-wrap;display:none"></pre>
        <div id="calibrateSummary" class="subtitle" style="margin-top:8px;white-space:pre-wrap"></div>
      </div></div>
    </section>

    <section id="tab-plugins" class="split ${tabActive('plugins')}">
      <div class="plugins-search-row">
        <div class="plugins-search">
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <circle cx="7" cy="7" r="5.5" stroke="currentColor"/>
            <path d="M11 11l3.5 3.5" stroke="currentColor" stroke-linecap="round"/>
          </svg>
          <input type="search" id="pluginsSearch" placeholder="Search Plugins, Skills, MCPs..." autocomplete="off" />
        </div>
        <button type="button" class="secondary plugins-manage" id="pluginsManage">Manage</button>
      </div>
      <div class="plugins-filters" id="pluginsFilters">
        <button type="button" class="active" data-filter="all">All</button>
        <button type="button" data-filter="codeforge">CodeForge Marketplace</button>
        <button type="button" data-filter="installed">Installed</button>
        <button type="button" class="add-mkt" data-filter="personal" title="Personal / custom MCPs live under MCP">Personal</button>
      </div>
      <div id="pluginsBody"></div>
    </section>
  </main>
</div>
<script nonce="${this.webviewNonce}">
  const vscode = acquireVsCodeApi();
  const pendingButtons = [];
  function rememberLabel(btn) {
    if (!btn.dataset.label) btn.dataset.label = (btn.textContent || '').trim();
    return btn.dataset.label;
  }
  function markBusy(btn) {
    if (!btn || btn.disabled || btn.classList.contains('busy')) return;
    rememberLabel(btn);
    btn.classList.remove('done');
    btn.classList.add('busy');
    btn.disabled = true;
    pendingButtons.push(btn);
    btn._busyTimer = setTimeout(() => markDone(btn, true), 12000);
  }
  function markDone(btn, ok) {
    if (!btn) return;
    if (btn._busyTimer) {
      clearTimeout(btn._busyTimer);
      btn._busyTimer = 0;
    }
    btn.classList.remove('busy');
    btn.disabled = false;
    const label = rememberLabel(btn);
    if (ok) {
      btn.classList.add('done');
      btn.textContent = label;
      setTimeout(() => {
        btn.classList.remove('done');
        btn.textContent = label;
      }, 1400);
    } else {
      btn.classList.remove('done');
      btn.textContent = label;
    }
  }
  function finishPending(ok) {
    const btns = pendingButtons.splice(0, pendingButtons.length);
    btns.forEach(btn => markDone(btn, ok !== false));
  }
  function isLocalChromeButton(btn) {
    return !!(
      btn.closest('.nav') ||
      btn.closest('.subtabs') ||
      btn.closest('.plugins-filters') ||
      btn.classList.contains('chip') ||
      btn.classList.contains('show-more') ||
      btn.classList.contains('p-installed') ||
      btn.id === 'calibrateRun' ||
      btn.id === 'reviseHarness' ||
      btn.id === 'gotoPluginsFromMcp' ||
      btn.id === 'pluginsManage' ||
      btn.id === 'profileLocalPreset'
    );
  }
  document.addEventListener('click', (ev) => {
    const btn = ev.target && ev.target.closest ? ev.target.closest('button') : null;
    if (!btn || isLocalChromeButton(btn)) return;
    markBusy(btn);
  });
  const PLUGIN_CATALOG = ${JSON.stringify(PLUGIN_CATALOG)};
  let state = { servers: [], activeServerId: null, activeModel: null, mcpServers: [] };
  let governance = { skills: [], rules: [], policies: [], guardrails: [] };
  let applied = { skills: [], rules: [], policies: [], guardrails: [], mcp: [] };
  let diskSkills = [];
  let diskRules = [];
  let govOpenId = '';
  let mcpOpenId = '';
  let diskSaveError = '';
  let govQuery = '';
  let agent = {};
  let calibrateMeta = { available: false, busy: false };
  let modelContract = {
    serverId: null,
    model: null,
    choice: 'auto',
    effective: 'weak',
    calibrating: false,
    showBanner: false,
    smokeModel: null,
  };
  let lastCalibrateReport = '';
  let profileList = [];
  let profileDirty = false;
  let profileCurrent = null;
  let profilePath = '';
  let profileExists = false;
  let govKind = 'skills';
  let agentDirty = false;
  let pluginsFilter = 'all';
  let pluginsQuery = '';
  let pluginsExpanded = { featured: false, productivity: false, infrastructure: false, skills: false };

  function selectTab(tab) {
    const btn = document.querySelector('.nav button[data-tab="' + tab + '"]');
    if (!btn) return;
    document.querySelectorAll('.nav button').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    document.querySelectorAll('.split').forEach(s => s.classList.remove('active'));
    const section = document.getElementById('tab-' + tab);
    if (section) section.classList.add('active');
    const main = document.getElementById('settingsMain');
    if (main) main.classList.toggle('plugins-wide', tab === 'plugins');
    if (tab === 'plugins') renderPlugins();
    if (tab === 'benchmark') renderCalibrate();
    if (tab === 'profile') {
      vscode.postMessage({ type: 'listModelProfiles' });
    }
  }

  document.querySelectorAll('.nav button').forEach(btn => {
    btn.addEventListener('click', () => selectTab(btn.dataset.tab));
  });

  document.querySelectorAll('.subtabs button').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.subtabs button').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      govKind = btn.dataset.gov;
      govOpenId = '';
      diskSaveError = '';
      renderGov();
    });
  });

  document.getElementById('addServer').addEventListener('click', () => {
    vscode.postMessage({ type: 'addServer', kind: document.getElementById('newKind').value });
  });

  document.getElementById('addMcp').addEventListener('click', () => {
    vscode.postMessage({ type: 'addMcp' });
  });
  document.getElementById('refreshMcp').addEventListener('click', () => {
    vscode.postMessage({ type: 'refreshMcp' });
  });
  document.getElementById('importUserMcp').addEventListener('click', () => {
    vscode.postMessage({ type: 'importUserMcp' });
  });
  document.getElementById('gotoPluginsFromMcp').addEventListener('click', () => selectTab('plugins'));
  document.getElementById('pluginsManage').addEventListener('click', () => selectTab('mcp'));
  document.getElementById('pluginsSearch').addEventListener('input', (e) => {
    pluginsQuery = (e.target.value || '').trim().toLowerCase();
    renderPlugins();
  });
  document.querySelectorAll('#pluginsFilters button').forEach(btn => {
    btn.addEventListener('click', () => {
      pluginsFilter = btn.dataset.filter || 'all';
      document.querySelectorAll('#pluginsFilters button').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      renderPlugins();
    });
  });

  document.getElementById('govAdd').addEventListener('click', () => {
    const kind = govKind === 'skills' ? 'skill' : govKind === 'rules' ? 'rule' : govKind === 'policies' ? 'policy' : 'guardrail';
    vscode.postMessage({ type: 'govAdd', kind });
  });
  document.getElementById('govSearch').addEventListener('input', (e) => {
    govQuery = (e.target.value || '').trim().toLowerCase();
    renderGov();
  });
  document.getElementById('govReload').addEventListener('click', () => {
    vscode.postMessage({ type: 'reloadSkills' });
  });

  function markAgentDirty() { agentDirty = true; }
  ['agentEnabled','agentBusySend','agentMode','agentCollapse','agentTrace','agentCheckpoint','agentHardCap','agentAutoApprove','agentAutoApproveEdits','agentPreviewEdits','agentAllowAll','agentConfirmRunPython','agentOutsideWrites','agentShellSandbox','agentFullFreedom','agentTabCompletion','agentAutoApproveBrowser','agentProtectTests','agentExploreSubagent','agentKnowledgePrefetch','agentComputerInteractive','agentBrowserHeadless','agentDevServerUrl','agentMaxParallel','agentSemanticIndex','agentRetrieveRerank','agentEmbeddingBaseUrl','agentEmbeddingModel','agentEmbeddingApiKey','agentCheckUpdates','agentGithubRepo','agentUpdateApiBaseUrl','agentDownloadUrl','agentCurrentVersion']
    .forEach(id => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('change', markAgentDirty);
      if (el && el.tagName === 'INPUT' && (el.type === 'text' || el.type === 'password' || el.type === 'number')) {
        el.addEventListener('input', markAgentDirty);
      }
    });
  document.querySelectorAll('[data-tool-group]').forEach(el => el.addEventListener('change', markAgentDirty));

  document.getElementById('agentFullFreedom')?.addEventListener('change', () => {
    const on = document.getElementById('agentFullFreedom').checked;
    if (on) {
      document.getElementById('agentShellSandbox').value = 'unrestricted';
      document.getElementById('agentAutoApproveEdits').checked = true;
      document.getElementById('agentPreviewEdits').checked = false;
      const list = document.getElementById('agentAutoApprove').value
        .split(',')
        .map(s => s.trim())
        .filter(Boolean);
      for (const t of ['shell', 'write', 'edit', 'apply_patch', 'delete', 'rename']) {
        if (!list.includes(t)) list.push(t);
      }
      document.getElementById('agentAutoApprove').value = list.join(', ');
    }
    markAgentDirty();
  });

  document.querySelectorAll('[data-save-prefs]').forEach(btn => btn.addEventListener('click', () => {
    const autoApprove = document.getElementById('agentAutoApprove').value
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);
    setPrefsSaveError('');
    vscode.postMessage({
      type: 'updateAgentPrefs',
      prefs: {
        enabled: document.getElementById('agentEnabled').checked,
        busySend: document.getElementById('agentBusySend').value,
        mode: document.getElementById('agentMode').value,
        collapseToolCards: document.getElementById('agentCollapse').checked,
        autoApprove,
        autoApproveEdits: document.getElementById('agentAutoApproveEdits').checked,
        previewEdits: document.getElementById('agentPreviewEdits').checked,
        shellSandbox: document.getElementById('agentShellSandbox').value,
        fullAgentFreedom: document.getElementById('agentFullFreedom').checked,
        allowAll: document.getElementById('agentAllowAll').checked,
        confirmRunPython: document.getElementById('agentConfirmRunPython').checked,
        outsideWorkspaceWrites: document.getElementById('agentOutsideWrites').value,
        traceLevel: document.getElementById('agentTrace').value,
        tabCompletion: document.getElementById('agentTabCompletion').checked,
        agentCheckpointSteps: Number(document.getElementById('agentCheckpoint').value),
        agentHardCap: Number(document.getElementById('agentHardCap').value),
        autoApproveBrowser: document.getElementById('agentAutoApproveBrowser').checked,
        protectExistingTests: document.getElementById('agentProtectTests').checked,
        exploreSubagent: document.getElementById('agentExploreSubagent').checked,
        knowledgePrefetch: document.getElementById('agentKnowledgePrefetch').checked,
        computerInteractive: document.getElementById('agentComputerInteractive').checked,
        browserHeadless: document.getElementById('agentBrowserHeadless').checked,
        devServerUrl: document.getElementById('agentDevServerUrl').value.trim(),
        maxParallelRuns: Math.min(16, Math.max(1, Number(document.getElementById('agentMaxParallel').value) || 1)),
        toolGroups: Array.from(document.querySelectorAll('[data-tool-group]:checked')).map(el => el.getAttribute('data-tool-group')),
        semanticIndex: document.getElementById('agentSemanticIndex').value === 'off' ? 'off' : 'auto',
        retrieveRerank: document.getElementById('agentRetrieveRerank').checked,
        embeddingBaseUrl: document.getElementById('agentEmbeddingBaseUrl').value.trim(),
        embeddingModel: document.getElementById('agentEmbeddingModel').value.trim(),
        embeddingApiKey: document.getElementById('agentEmbeddingApiKey').value,
        checkOnStartup: document.getElementById('agentCheckUpdates').checked,
        githubRepo: document.getElementById('agentGithubRepo').value.trim(),
        updateApiBaseUrl: document.getElementById('agentUpdateApiBaseUrl').value.trim(),
        downloadUrl: document.getElementById('agentDownloadUrl').value.trim(),
        currentVersion: document.getElementById('agentCurrentVersion').value.trim(),
      }
    });
  }));

  function setPrefsSaveError(message) {
    document.querySelectorAll('[data-prefs-error]').forEach(el => {
      el.textContent = message || '';
      el.style.display = message ? 'block' : 'none';
    });
  }

  function renderAutoApproveRevoke(tools) {
    const host = document.getElementById('autoApproveRevokeList');
    if (!host) return;
    host.innerHTML = '';
    if (!tools || !tools.length) {
      host.textContent = 'No per-tool always-allow entries.';
      return;
    }
    tools.forEach(function (tool) {
      const row = document.createElement('div');
      row.style.display = 'flex';
      row.style.gap = '8px';
      row.style.alignItems = 'center';
      row.style.marginTop = '4px';
      const name = document.createElement('code');
      name.textContent = tool;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'secondary';
      btn.textContent = 'Revoke';
      btn.addEventListener('click', function () {
        vscode.postMessage({ type: 'revokeAutoApproveTool', tool: tool });
      });
      row.appendChild(name);
      row.appendChild(btn);
      host.appendChild(row);
    });
  }

  document.getElementById('agentRevokePermissions').addEventListener('click', function () {
    vscode.postMessage({ type: 'revokePermissions' });
  });
  document.getElementById('agentShowTrace').addEventListener('click', () => {
    vscode.postMessage({ type: 'showTrace' });
  });
  document.getElementById('agentGenerateInstructions').addEventListener('click', () => {
    vscode.postMessage({ type: 'generateInstructions' });
  });
  document.getElementById('agentIndexEmbeddings').addEventListener('click', () => {
    vscode.postMessage({ type: 'indexEmbeddings' });
  });
  document.getElementById('indexInspect').addEventListener('click', () => {
    vscode.postMessage({ type: 'inspectWorkspace' });
  });
  document.getElementById('agentCheckForUpdates').addEventListener('click', () => {
    vscode.postMessage({ type: 'checkForUpdates' });
  });

  function renderAgent() {
    if (agentDirty || !agent || agent.enabled === undefined) return;
    document.getElementById('agentEnabled').checked = !!agent.enabled;
    document.getElementById('agentBusySend').value =
      agent.busySend === 'steer' || agent.busySend === 'interrupt' ? agent.busySend : 'queue';
    document.getElementById('agentMode').value =
      (agent.mode === 'ask' || agent.mode === 'plan' || agent.mode === 'explore')
        ? agent.mode
        : 'agent';
    document.getElementById('agentCollapse').checked = !!agent.collapseToolCards;
    document.getElementById('agentTrace').value = agent.traceLevel || 'basic';
    document.getElementById('agentCheckpoint').value = agent.agentCheckpointSteps ?? 30;
    document.getElementById('agentHardCap').value = agent.agentHardCap ?? 100;
    document.getElementById('agentAutoApprove').value = (agent.autoApprove || []).join(', ');
    document.getElementById('agentAutoApproveEdits').checked = !!agent.autoApproveEdits;
    document.getElementById('agentPreviewEdits').checked = !!agent.previewEdits;
    document.getElementById('agentShellSandbox').value = agent.shellSandbox || 'restricted';
    document.getElementById('agentFullFreedom').checked = !!agent.fullAgentFreedom;
    document.getElementById('agentAllowAll').checked = !!agent.allowAll;
    document.getElementById('agentConfirmRunPython').checked = !!agent.confirmRunPython;
    document.getElementById('agentOutsideWrites').value = agent.outsideWorkspaceWrites || 'ask';
    renderAutoApproveRevoke(agent.autoApprove || []);
    const active = (state.servers || []).find(s => s.id === state.activeServerId);
    document.getElementById('agentContextBudget').value =
      active && active.numCtx >= 2048 ? String(active.numCtx) : '';
    document.getElementById('agentTabCompletion').checked = !!agent.tabCompletion;
    document.getElementById('agentAutoApproveBrowser').checked = agent.autoApproveBrowser !== false;
    document.getElementById('agentProtectTests').checked = agent.protectExistingTests !== false;
    document.getElementById('agentExploreSubagent').checked = !!agent.exploreSubagent;
    document.getElementById('agentKnowledgePrefetch').checked = agent.knowledgePrefetch !== false;
    document.getElementById('agentComputerInteractive').checked = agent.computerInteractive !== false;
    document.getElementById('agentBrowserHeadless').checked = !!agent.browserHeadless;
    document.getElementById('agentDevServerUrl').value = agent.devServerUrl || '';
    document.getElementById('agentMaxParallel').value = agent.maxParallelRuns || 1;
    const groups = agent.toolGroups || [];
    const shown = groups.length ? groups : ['browser', 'web'];
    document.querySelectorAll('[data-tool-group]').forEach(el => {
      el.checked = shown.indexOf(el.getAttribute('data-tool-group')) >= 0;
    });
    document.getElementById('agentSemanticIndex').value = agent.semanticIndex === 'off' ? 'off' : 'auto';
    document.getElementById('agentRetrieveRerank').checked = agent.retrieveRerank !== false;
    document.getElementById('agentEmbeddingBaseUrl').value = agent.embeddingBaseUrl || '';
    document.getElementById('agentEmbeddingModel').value = agent.embeddingModel || '';
    document.getElementById('agentEmbeddingApiKey').value = agent.embeddingApiKey || '';
    document.getElementById('agentCheckUpdates').checked = agent.checkOnStartup !== false;
    document.getElementById('agentGithubRepo').value = agent.githubRepo || '';
    document.getElementById('agentUpdateApiBaseUrl').value = agent.updateApiBaseUrl || '';
    document.getElementById('agentDownloadUrl').value = agent.downloadUrl || '';
    document.getElementById('agentCurrentVersion').value = agent.currentVersion || '';
  }

  function activeServerModels() {
    const sid = state.activeServerId;
    const server = (state.servers || []).find(s => s.id === sid);
    return (server && server.models) ? server.models.filter(Boolean) : [];
  }

  function fillModelSelect(sel, models, preferred) {
    if (!sel) return;
    const prev = sel.value;
    sel.innerHTML = '';
    if (!models.length) {
      const o = document.createElement('option');
      o.value = '';
      o.textContent = '(fetch models on the Models tab)';
      sel.appendChild(o);
      return;
    }
    for (const m of models) {
      const o = document.createElement('option');
      o.value = m;
      o.textContent = m;
      sel.appendChild(o);
    }
    const pick = models.includes(prev) ? prev : (models.includes(preferred) ? preferred : models[0]);
    sel.value = pick;
  }

  function renderCalibrate() {
    const models = activeServerModels();
    const preferred = state.activeModel || models[0] || '';
    fillModelSelect(document.getElementById('calibrateModel'), models, preferred);
    const runBtn = document.getElementById('calibrateRun');
    const reviseBtn = document.getElementById('reviseHarness');
    const hint = document.getElementById('calibrateHint');
    const available = !!calibrateMeta.available;
    const busy = !!calibrateMeta.busy;
    if (runBtn) {
      runBtn.disabled = busy || !available || models.length < 1;
      runBtn.textContent = busy ? 'Running benchmark…' : 'Run benchmark & calibrate';
      if (reviseBtn) reviseBtn.disabled = busy || !available || models.length < 1;
    }
    if (hint) {
      hint.textContent = !available
        ? 'Benchmark suite missing — rebuild the extension (syncs resources/calibrate-bench).'
        : !models.length
          ? 'Fetch models on the Models tab first.'
          : 'Calibrate classifies weak vs strong from protocol. Revise harness asks this model for one change and keeps it only if T2 and T4 improve over 3 reps.';
    }
    const openBtn = document.getElementById('calibrateOpenReport');
    if (openBtn) openBtn.style.display = lastCalibrateReport ? '' : 'none';
  }

  document.getElementById('reviseHarness').addEventListener('click', () => {
    const model = document.getElementById('calibrateModel').value;
    const reps = Number(document.getElementById('calibrateReps').value) || 3;
    const log = document.getElementById('calibrateLog');
    const summary = document.getElementById('calibrateSummary');
    log.style.display = 'block';
    log.textContent = '';
    summary.textContent = '';
    vscode.postMessage({ type: 'reviseHarness', model, reps });
  });
  document.getElementById('calibrateRun').addEventListener('click', () => {
    const model = document.getElementById('calibrateModel').value;
    const reps = Number(document.getElementById('calibrateReps').value) || 3;
    const log = document.getElementById('calibrateLog');
    const summary = document.getElementById('calibrateSummary');
    if (log) { log.style.display = 'block'; log.textContent = ''; }
    if (summary) summary.textContent = '';
    vscode.postMessage({ type: 'calibrateProfiles', model, reps });
  });
  document.getElementById('calibrateOpenReport').addEventListener('click', () => {
    if (lastCalibrateReport) vscode.postMessage({ type: 'openCalibrateReport', path: lastCalibrateReport });
  });

  function pluginInstalled(plugin) {
    if (plugin.kind !== 'mcp' || !plugin.matchMcp) return false;
    const mcpServers = state.mcpServers || [];
    const ids = plugin.matchMcp.ids || [];
    const nameRx = plugin.matchMcp.nameRe ? new RegExp(plugin.matchMcp.nameRe, 'i') : null;
    const argsRx = plugin.matchMcp.argsRe ? new RegExp(plugin.matchMcp.argsRe, 'i') : null;
    const urlRx = plugin.matchMcp.urlRe ? new RegExp(plugin.matchMcp.urlRe, 'i') : null;
    return mcpServers.some(s => {
      if (ids.includes(s.id)) return true;
      if (nameRx && nameRx.test((s.name || '').trim())) return true;
      if (argsRx && (s.args || []).some(a => argsRx.test(a))) return true;
      if (urlRx && s.url && urlRx.test(s.url)) return true;
      return false;
    });
  }

  function filterPlugins(list) {
    return list.filter(p => {
      if (pluginsQuery) {
        const hay = (p.name + ' ' + p.description + ' ' + p.kind + ' ' + p.section).toLowerCase();
        if (!hay.includes(pluginsQuery)) return false;
      }
      if (pluginsFilter === 'codeforge' && p.marketplace !== 'codeforge') return false;
      if (pluginsFilter === 'personal') return false;
      if (pluginsFilter === 'installed' && !pluginInstalled(p)) return false;
      return true;
    });
  }

  function esc(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function pluginIcon(p, sm) {
    return '<div class="plugin-icon' + (sm ? ' sm' : '') + '" style="background:' + esc(p.iconColor) + '">' + esc(p.iconLabel) + '</div>';
  }

  function pluginRowHtml(p) {
    const installed = pluginInstalled(p);
    const btn = installed
      ? '<button type="button" class="p-installed" disabled>Installed</button>'
      : (p.installAction === 'none'
        ? '<button type="button" class="p-add" data-install="' + esc(p.id) + '">View</button>'
        : '<button type="button" class="p-add" data-install="' + esc(p.id) + '">Add</button>');
    return '<div class="plugin-row">' +
      pluginIcon(p, true) +
      '<div class="p-meta"><div class="p-name">' + esc(p.name) + '</div>' +
      '<div class="p-desc">' + esc(p.description) + '</div></div>' +
      btn +
      '</div>';
  }

  function sectionGrid(title, items, expandKey, limit) {
    if (!items.length) return '';
    const expanded = !!pluginsExpanded[expandKey];
    const shown = expanded || !limit ? items : items.slice(0, limit);
    const more = items.length - shown.length;
    let html = '<div class="plugins-section"><h2>' + esc(title) + '</h2><div class="plugin-grid">';
    shown.forEach(p => { html += pluginRowHtml(p); });
    html += '</div>';
    if (more > 0) {
      html += '<button type="button" class="show-more" data-expand="' + esc(expandKey) + '">Show ' + more + ' more</button>';
    }
    html += '</div>';
    return html;
  }

  function renderPlugins() {
    const body = document.getElementById('pluginsBody');
    if (!body) return;

    if (pluginsFilter === 'personal') {
      const personal = (state.mcpServers || []).filter(s => !PLUGIN_CATALOG.some(p => isPluginInstalledAgainst(p, s)));
      if (!personal.length) {
        body.innerHTML = '<div class="plugins-empty">No personal MCPs yet. Add a custom server under <strong>Manage</strong>, or pick a marketplace preset above.</div>';
        return;
      }
      let html = '<div class="plugins-section"><h2>Personal</h2><div class="plugin-grid">';
      personal.forEach(s => {
        html += '<div class="plugin-row">' +
          '<div class="plugin-icon sm" style="background:#6B7280">MCP</div>' +
          '<div class="p-meta"><div class="p-name">' + esc(s.name) + '</div>' +
          '<div class="p-desc">' + esc((s.command || s.url || 'Custom MCP') + '') + '</div></div>' +
          '<button type="button" class="p-installed" disabled>Installed</button></div>';
      });
      html += '</div></div>';
      body.innerHTML = html;
      return;
    }

    const all = filterPlugins(PLUGIN_CATALOG);
    if (!all.length) {
      body.innerHTML = '<div class="plugins-empty">No plugins match your search.</div>';
      return;
    }

    let html = '';
    const discover = all.filter(p => p.discover);
    if (discover.length && pluginsFilter !== 'installed') {
      html += '<div class="plugins-section"><h2>Discover</h2><div class="discover-row">';
      discover.forEach(p => {
        html += '<div class="discover-card" data-install="' + esc(p.id) + '" role="button" tabindex="0">' +
          pluginIcon(p, false) +
          '<div class="d-name">' + esc(p.name) + '</div>' +
          '<div class="d-desc">' + esc(p.description) + '</div>' +
          '<div class="d-pub">' + esc(p.publisher) + '</div></div>';
      });
      html += '</div></div>';
    }

    const featured = all.filter(p => p.featured);
    html += sectionGrid('Featured', featured, 'featured', 4);

    const productivity = all.filter(p => p.section === 'productivity' && !p.featured);
    html += sectionGrid('Productivity', productivity, 'productivity', 4);

    const infra = all.filter(p => p.section === 'infrastructure' && !p.featured);
    html += sectionGrid('Infrastructure', infra, 'infrastructure', 4);

    const skills = all.filter(p => p.section === 'skills');
    html += sectionGrid('Skills', skills, 'skills', 4);

    body.innerHTML = html || '<div class="plugins-empty">No plugins match your search.</div>';

    body.querySelectorAll('[data-install]').forEach(el => {
      const go = () => vscode.postMessage({ type: 'installPlugin', pluginId: el.getAttribute('data-install') });
      el.addEventListener('click', (ev) => {
        if (el.classList.contains('discover-card') || el.classList.contains('p-add')) {
          ev.preventDefault();
          go();
        }
      });
      if (el.classList.contains('discover-card')) {
        el.addEventListener('keydown', (ev) => {
          if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); go(); }
        });
      }
    });
    body.querySelectorAll('[data-expand]').forEach(btn => {
      btn.addEventListener('click', () => {
        const key = btn.getAttribute('data-expand');
        pluginsExpanded[key] = true;
        renderPlugins();
      });
    });
  }

  function isPluginInstalledAgainst(plugin, server) {
    if (!plugin.matchMcp) return false;
    const ids = plugin.matchMcp.ids || [];
    const nameRx = plugin.matchMcp.nameRe ? new RegExp(plugin.matchMcp.nameRe, 'i') : null;
    const argsRx = plugin.matchMcp.argsRe ? new RegExp(plugin.matchMcp.argsRe, 'i') : null;
    const urlRx = plugin.matchMcp.urlRe ? new RegExp(plugin.matchMcp.urlRe, 'i') : null;
    if (ids.includes(server.id)) return true;
    if (nameRx && nameRx.test((server.name || '').trim())) return true;
    if (argsRx && (server.args || []).some(a => argsRx.test(a))) return true;
    if (urlRx && server.url && urlRx.test(server.url)) return true;
    return false;
  }

  function profileKey(serverId, model) {
    return encodeURIComponent(serverId) + '::' + encodeURIComponent(model);
  }
  function parseProfileKey(key) {
    const i = String(key || '').indexOf('::');
    if (i < 0) return { serverId: '', model: '' };
    return {
      serverId: decodeURIComponent(key.slice(0, i)),
      model: decodeURIComponent(key.slice(i + 2)),
    };
  }
  function selectedProfileTarget() {
    const pick = document.getElementById('profilePick');
    return parseProfileKey(pick && pick.value);
  }
  function markProfileDirty() {
    profileDirty = true;
    const st = document.getElementById('profileStatus');
    if (st && !/unsaved/i.test(st.textContent || '')) {
      st.textContent = (st.textContent ? st.textContent + ' · ' : '') + 'Unsaved changes';
    }
  }
  function fillProfileForm(profile) {
    if (!profile) return;
    profileCurrent = profile;
    document.getElementById('profThinkEscalate').checked = profile.thinking?.escalate !== false;
    document.getElementById('profThinkToolRounds').checked = !!profile.thinking?.toolRounds;
    document.getElementById('profThinkMaxEsc').value = profile.thinking?.maxEscalationsPerTurn ?? 6;
    document.getElementById('profThinkMaxTokens').value = profile.thinking?.maxTokens ?? 12288;
    const meta = [];
    if (profile.thinking?.supported === true) meta.push('Thinking probe: supported');
    if (profile.thinking?.supported === false) meta.push('Thinking probe: not supported');
    if (profile.calibration?.classification) {
      meta.push(
        'Calibrated ' +
          profile.calibration.classification +
          (profile.calibration.at ? ' · ' + profile.calibration.at.slice(0, 10) : '')
      );
    }
    document.getElementById('profThinkMeta').textContent = meta.join(' · ');
    const optNum = (id, v) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.value = v === undefined || v === null || Number.isNaN(Number(v)) ? '' : String(v);
    };
    document.getElementById('profTempTool').value = profile.sampling?.toolThinking?.temperature ?? 0.7;
    document.getElementById('profTopPTool').value = profile.sampling?.toolThinking?.top_p ?? 0.8;
    optNum('profTopKTool', profile.sampling?.toolThinking?.top_k);
    optNum('profPpTool', profile.sampling?.toolThinking?.presence_penalty ?? 0);
    optNum('profRpTool', profile.sampling?.toolThinking?.repeat_penalty);
    optNum('profMinPTool', profile.sampling?.toolThinking?.min_p);
    document.getElementById('profTempReason').value = profile.sampling?.toolReasoning?.temperature ?? 0.7;
    document.getElementById('profTopPReason').value = profile.sampling?.toolReasoning?.top_p ?? 0.8;
    optNum('profTopKReason', profile.sampling?.toolReasoning?.top_k);
    optNum('profPpReason', profile.sampling?.toolReasoning?.presence_penalty ?? 0);
    optNum('profRpReason', profile.sampling?.toolReasoning?.repeat_penalty);
    optNum('profMinPReason', profile.sampling?.toolReasoning?.min_p);
    document.getElementById('profTempPlain').value = profile.sampling?.plain?.temperature ?? 0.2;
    document.getElementById('profTopPPlain').value = profile.sampling?.plain?.top_p ?? 1;
    optNum('profTopKPlain', profile.sampling?.plain?.top_k);
    optNum('profMinPPlain', profile.sampling?.plain?.min_p);
    document.getElementById('profTempPlan').value = profile.sampling?.plan?.temperature ?? 0.6;
    document.getElementById('profTopPPlan').value = profile.sampling?.plan?.top_p ?? 0.95;
    optNum('profTopKPlan', profile.sampling?.plan?.top_k);
    optNum('profMinPPlan', profile.sampling?.plan?.min_p);
    document.getElementById('profMutMax').value = profile.completion?.mutatingMaxTokens ?? 6144;
    document.getElementById('profReadMax').value = profile.completion?.readOnlyMaxTokens ?? 3072;
    document.getElementById('profTransport').value = profile.toolTransport || '';
    profileDirty = false;
  }
  function optionalNum(id) {
    const raw = String(document.getElementById(id)?.value ?? '').trim();
    if (!raw) return undefined;
    const n = Number(raw);
    return Number.isFinite(n) ? n : undefined;
  }
  function readSamplingSlice(prefix, requiredPresence) {
    const out = {
      temperature: Number(document.getElementById('profTemp' + prefix).value),
      top_p: Number(document.getElementById('profTopP' + prefix).value),
    };
    const topK = optionalNum('profTopK' + prefix);
    if (topK !== undefined) out.top_k = topK;
    const minP = optionalNum('profMinP' + prefix);
    if (minP !== undefined) out.min_p = minP;
    if (requiredPresence) {
      const pp = optionalNum('profPp' + prefix);
      out.presence_penalty = pp !== undefined ? pp : 0;
      const rp = optionalNum('profRp' + prefix);
      if (rp !== undefined) out.repeat_penalty = rp;
    }
    return out;
  }
  function readProfileForm() {
    const { serverId, model } = selectedProfileTarget();
    return {
      serverId,
      model,
      thinking: {
        escalate: document.getElementById('profThinkEscalate').checked,
        toolRounds: document.getElementById('profThinkToolRounds').checked,
        maxEscalationsPerTurn: Number(document.getElementById('profThinkMaxEsc').value),
        maxTokens: Number(document.getElementById('profThinkMaxTokens').value),
      },
      sampling: {
        toolThinking: readSamplingSlice('Tool', true),
        toolReasoning: readSamplingSlice('Reason', true),
        plain: readSamplingSlice('Plain', false),
        plan: readSamplingSlice('Plan', false),
      },
      completion: {
        mutatingMaxTokens: Number(document.getElementById('profMutMax').value),
        readOnlyMaxTokens: Number(document.getElementById('profReadMax').value),
      },
      toolTransport: document.getElementById('profTransport').value || '',
    };
  }
  function applyLocalAgentPreset() {
    document.getElementById('profThinkEscalate').checked = false;
    document.getElementById('profThinkToolRounds').checked = false;
    document.getElementById('profThinkMaxEsc').value = 1;
    document.getElementById('profThinkMaxTokens').value = 2048;
    document.getElementById('profTempTool').value = 0.3;
    document.getElementById('profTempReason').value = 0.3;
    document.getElementById('profTempPlain').value = 0.2;
    markProfileDirty();
    const st = document.getElementById('profileStatus');
    if (st) st.textContent = 'Local-agent preset applied (not saved yet)';
  }
  function renderProfileList(profiles, activeServerId, activeModel) {
    const pick = document.getElementById('profilePick');
    if (!pick) return;
    profileList = profiles || [];
    const prev = pick.value;
    pick.innerHTML = '';
    if (!profileList.length) {
      const o = document.createElement('option');
      o.value = '';
      o.textContent = '(add a model on the Models tab)';
      pick.appendChild(o);
      return;
    }
    for (const p of profileList) {
      const o = document.createElement('option');
      o.value = profileKey(p.serverId, p.model);
      o.textContent = p.model + ' · ' + p.serverId.slice(0, 8) + (p.exists ? '' : ' (new)');
      pick.appendChild(o);
    }
    const preferred =
      activeServerId && activeModel ? profileKey(activeServerId, activeModel) : '';
    const keys = profileList.map(p => profileKey(p.serverId, p.model));
    pick.value = keys.includes(prev) ? prev : keys.includes(preferred) ? preferred : keys[0];
    const target = parseProfileKey(pick.value);
    if (target.serverId && target.model) {
      vscode.postMessage({ type: 'loadModelProfile', serverId: target.serverId, model: target.model });
    }
  }
  function updateProfilePathHint() {
    const hint = document.getElementById('profilePathHint');
    const st = document.getElementById('profileStatus');
    if (hint) hint.textContent = profilePath || '';
    if (st && !profileDirty) {
      st.textContent = profileExists ? 'Loaded from disk' : 'No file yet — Save creates profile.json';
    }
  }

  [
    'profThinkEscalate', 'profThinkToolRounds', 'profThinkMaxEsc', 'profThinkMaxTokens',
    'profTempTool', 'profTopPTool', 'profTopKTool', 'profPpTool', 'profRpTool', 'profMinPTool',
    'profTempReason', 'profTopPReason', 'profTopKReason', 'profPpReason', 'profRpReason', 'profMinPReason',
    'profTempPlain', 'profTopPPlain', 'profTopKPlain', 'profMinPPlain',
    'profTempPlan', 'profTopPPlan', 'profTopKPlan', 'profMinPPlan',
    'profMutMax', 'profReadMax', 'profTransport'
  ].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('change', markProfileDirty);
    if (el.tagName === 'INPUT' && el.type === 'number') el.addEventListener('input', markProfileDirty);
  });
  document.getElementById('profilePick')?.addEventListener('change', () => {
    if (profileDirty) {
      const ok = confirm('Discard unsaved profile changes?');
      if (!ok) return;
    }
    const { serverId, model } = selectedProfileTarget();
    if (serverId && model) vscode.postMessage({ type: 'loadModelProfile', serverId, model });
  });
  document.getElementById('profileSave')?.addEventListener('click', () => {
    const profile = readProfileForm();
    if (!profile.serverId || !profile.model) return;
    vscode.postMessage({ type: 'saveModelProfile', profile, toolTransport: profile.toolTransport });
  });
  document.getElementById('profileReload')?.addEventListener('click', () => {
    const { serverId, model } = selectedProfileTarget();
    if (serverId && model) vscode.postMessage({ type: 'loadModelProfile', serverId, model });
  });
  document.getElementById('profileDefaults')?.addEventListener('click', () => {
    const { serverId, model } = selectedProfileTarget();
    if (serverId && model) vscode.postMessage({ type: 'resetModelProfileForm', serverId, model });
  });
  document.getElementById('profileOpenFile')?.addEventListener('click', () => {
    const { serverId, model } = selectedProfileTarget();
    if (serverId && model) vscode.postMessage({ type: 'openModelProfileFile', serverId, model });
  });
  document.getElementById('profileLocalPreset')?.addEventListener('click', applyLocalAgentPreset);
  document.getElementById('profileImportHf')?.addEventListener('click', () => {
    const { serverId, model } = selectedProfileTarget();
    if (serverId && model) vscode.postMessage({ type: 'importHfSampling', serverId, model });
  });

  window.addEventListener('message', (e) => {
    if (e.data.type === 'selectTab') {
      selectTab(e.data.tab);
      return;
    }
    if (e.data.type === 'calibrateProgress') {
      const log = document.getElementById('calibrateLog');
      if (log) {
        log.style.display = 'block';
        log.textContent = (log.textContent ? log.textContent + '\\n' : '') + (e.data.message || '');
        log.scrollTop = log.scrollHeight;
      }
      return;
    }
    if (e.data.type === 'calibrateResult') {
      const summary = document.getElementById('calibrateSummary');
      if (summary) {
        summary.textContent = e.data.ok
          ? (e.data.summary || e.data.reportMarkdown || 'Done.')
          : (e.data.error || 'Failed.');
      }
      if (e.data.reportPath) {
        lastCalibrateReport = e.data.reportPath;
        const openBtn = document.getElementById('calibrateOpenReport');
        if (openBtn) openBtn.style.display = '';
      }
      return;
    }
    if (e.data.type === 'modelProfileList') {
      renderProfileList(e.data.profiles || [], e.data.activeServerId, e.data.activeModel);
      return;
    }
    if (e.data.type === 'modelProfile') {
      if (e.data.error) {
        const st = document.getElementById('profileStatus');
        if (st) st.textContent = e.data.error;
        return;
      }
      profilePath = e.data.path || '';
      profileExists = !!e.data.exists;
      fillProfileForm(e.data.profile);
      if (e.data.saved) {
        profileExists = true;
        const st = document.getElementById('profileStatus');
        if (st) st.textContent = 'Saved';
      } else if (e.data.reset) {
        markProfileDirty();
        const st = document.getElementById('profileStatus');
        if (st) st.textContent = 'Defaults filled (not saved yet)';
      } else {
        updateProfilePathHint();
      }
      if (e.data.path) {
        const hint = document.getElementById('profilePathHint');
        if (hint) hint.textContent = e.data.path;
      }
      return;
    }
    if (e.data.type === 'preselectCalibrateModel') {
      const sel = document.getElementById('calibrateModel');
      if (sel && e.data.model) {
        const opt = Array.from(sel.options).find(o => o.value === e.data.model);
        if (opt) sel.value = e.data.model;
      }
      return;
    }
    if (e.data.type === 'stealthSmokeProgress') {
      document.querySelectorAll('[data-contract-slot]').forEach(slot => {
        const status = slot.querySelector('[data-smoke-status]');
        if (status) status.textContent = e.data.message || 'Calibrating…';
      });
      return;
    }
    if (e.data.type === 'diskSaved') {
      diskSaveError = e.data.ok ? '' : (e.data.error || 'Save failed.');
      if (e.data.ok && e.data.id) govOpenId = e.data.id;
      renderGov();
      finishPending(e.data.ok);
      return;
    }
    if (e.data.type === 'prefsSaved') {
      if (e.data.ok) {
        agentDirty = false;
        setPrefsSaveError('');
      } else {
        setPrefsSaveError(e.data.error || 'Save failed.');
      }
      finishPending(e.data.ok);
      return;
    }
    if (e.data.type === 'actionDone') {
      finishPending(e.data.ok);
      return;
    }
    if (e.data.type === 'state') {
      state = e.data.state;
      governance = e.data.governance || governance;
      applied = e.data.applied || applied;
      diskSkills = e.data.diskSkills || diskSkills;
      diskRules = e.data.diskRules || diskRules;
      agent = e.data.agent || agent;
      if (e.data.calibrate) calibrateMeta = e.data.calibrate;
      if (e.data.modelContract) modelContract = e.data.modelContract;
      withPreservedScroll(() => {
        render();
        renderGov();
        renderAgent();
        renderCalibrate();
        renderPlugins();
      });
    }
  });

  function getScrollMain() {
    return document.querySelector('.main');
  }

  function withPreservedScroll(fn) {
    const main = getScrollMain();
    const top = main ? main.scrollTop : 0;
    const left = main ? main.scrollLeft : 0;
    fn();
    const restore = () => {
      const el = getScrollMain();
      if (!el) return;
      el.scrollTop = top;
      el.scrollLeft = left;
    };
    restore();
    requestAnimationFrame(() => {
      restore();
      requestAnimationFrame(restore);
    });
  }

  function matchesGovQuery(text) {
    if (!govQuery) return true;
    return String(text || '').toLowerCase().includes(govQuery);
  }

  function cardById(root, id) {
    const cards = root.querySelectorAll('.card[data-id]');
    for (let i = 0; i < cards.length; i++) {
      if (cards[i].getAttribute('data-id') === id) return cards[i];
    }
    return null;
  }

  function bindCardToggle(card, id, openIdName) {
    const head = card.querySelector('.card-head');
    head.addEventListener('click', () => {
      const open = card.classList.contains('collapsed');
      if (openIdName === 'mcp') mcpOpenId = open ? id : '';
      else govOpenId = open ? id : '';
      const root = card.parentElement;
      root.querySelectorAll('.card').forEach(other => {
        const isOpen = other.getAttribute('data-id') === (openIdName === 'mcp' ? mcpOpenId : govOpenId);
        other.classList.toggle('collapsed', !isOpen);
      });
    });
  }

  function diskOrigin(scope) {
    if (scope === 'extension' || scope === 'system') return 'extension';
    if (scope === 'user' || scope === 'global') return 'user';
    return 'workspace';
  }

  function renderMcpApplied() {
    const host = document.getElementById('mcpApplied');
    if (!host) return;
    const rows = (applied.mcp || []).filter(m => m.enabled);
    host.textContent = rows.length
      ? rows.map(m => m.name + ' (' + m.transport + ')').join(', ')
      : 'None enabled.';
  }

  function readDiskCard(card, item, kind) {
    const title = card.querySelector('[data-f="title"]').value.trim() || item.title;
    const description = card.querySelector('[data-f="description"]').value.trim();
    const content = card.querySelector('[data-f="content"]').value;
    if (kind === 'skill') {
      return {
        type: 'diskSave',
        kind: 'skill',
        id: item.id,
        title,
        description,
        content,
        triggers: card.querySelector('[data-f="triggers"]').value.split(',').map(s => s.trim()).filter(Boolean),
        enabled: item.enabled !== false,
      };
    }
    return {
      type: 'diskSave',
      kind: 'rule',
      id: item.id,
      title,
      description,
      content,
      alwaysApply: !!card.querySelector('[data-f="alwaysApply"]').checked,
      globs: card.querySelector('[data-f="globs"]').value.split(',').map(s => s.trim()).filter(Boolean),
      enabled: item.enabled !== false,
    };
  }

  function renderGov() {
    const hints = {
      skills: 'Governance skills enter the prompt. Disk skills stay behind the skill tool until the agent calls skill.',
      rules: 'Governance rules enter the prompt. Disk rules with alwaysApply also enter the prompt.',
      policies: 'Enabled policies and what each one does in the loop.',
      guardrails: 'Enabled guardrails and the gate each one enforces.',
    };
    document.getElementById('govHint').textContent = diskSaveError || hints[govKind] || '';
    const root = document.getElementById('govList');
    const focusedId = focusedCardIdIn(root);
    const keepCard = focusedId ? cardById(root, focusedId) : null;
    clearChildrenExcept(root, keepCard);

    const govItems = (governance[govKind] || []).filter(item => matchesGovQuery((item.title || '') + ' ' + (item.id || '') + ' ' + (item.description || '')));
    const diskItems = govKind === 'skills'
      ? diskSkills.filter(item => matchesGovQuery((item.title || '') + ' ' + (item.id || '') + ' ' + (item.description || '')))
      : govKind === 'rules'
        ? diskRules.filter(item => matchesGovQuery((item.title || '') + ' ' + (item.id || '') + ' ' + (item.description || '')))
        : [];

    diskItems.forEach(item => {
      if (keepCard && item.id === focusedId) {
        root.appendChild(keepCard);
        return;
      }
      const kind = govKind === 'skills' ? 'skill' : 'rule';
      const enabled = item.enabled !== false;
      const card = document.createElement('div');
      card.className = 'card' + (govOpenId === item.id ? '' : ' collapsed');
      card.setAttribute('data-id', item.id);
      card.innerHTML =
        '<div class="card-head"><div class="title"></div>' +
        '<span class="badge">' + diskOrigin(item.scope) + '</span>' +
        '<span class="badge ' + (enabled ? 'on' : '') + '">' + (enabled ? 'On' : 'Off') + '</span></div>' +
        '<div class="card-body">' +
        '<div class="hint"></div>' +
        '<div class="row"><label>Title</label><input data-f="title" /></div>' +
        '<div class="row"><label>Description</label><input data-f="description" /></div>' +
        (kind === 'skill' ? '<div class="row"><label>Triggers</label><input data-f="triggers" /></div>' : '') +
        (kind === 'rule' ? '<div class="row"><label>Always apply</label><input data-f="alwaysApply" type="checkbox" /></div>' : '') +
        (kind === 'rule' ? '<div class="row"><label>Globs</label><input data-f="globs" /></div>' : '') +
        '<div class="row"><label>Content</label><textarea data-f="content"></textarea></div>' +
        '<div class="actions">' +
        '<button class="primary" data-act="save">Save</button>' +
        '<button class="secondary" data-act="toggle">' + (enabled ? 'Disable' : 'Enable') + '</button>' +
        '</div></div>';
      card.querySelector('.title').textContent = item.title;
      card.querySelector('.hint').textContent = kind === 'skill'
        ? 'Body enters only when the agent calls skill.'
        : (item.alwaysApply ? 'Enters the prompt.' : 'Loaded when a matching file is in play.');
      card.querySelector('[data-f="title"]').value = item.title || '';
      card.querySelector('[data-f="description"]').value = item.description || '';
      card.querySelector('[data-f="content"]').value = item.content || '';
      if (kind === 'skill') {
        card.querySelector('[data-f="triggers"]').value = (item.triggers || []).join(', ');
      } else {
        card.querySelector('[data-f="alwaysApply"]').checked = !!item.alwaysApply;
        card.querySelector('[data-f="globs"]').value = (item.globs || []).join(', ');
      }
      bindCardToggle(card, item.id, 'gov');
      card.querySelector('[data-act="save"]').addEventListener('click', (ev) => {
        ev.stopPropagation();
        govOpenId = item.id;
        vscode.postMessage(readDiskCard(card, item, kind));
      });
      card.querySelector('[data-act="toggle"]').addEventListener('click', (ev) => {
        ev.stopPropagation();
        govOpenId = item.id;
        const next = readDiskCard(card, item, kind);
        next.enabled = !enabled;
        vscode.postMessage(next);
      });
      root.appendChild(card);
    });

    govItems.forEach(item => {
      if (keepCard && item.id === focusedId) {
        root.appendChild(keepCard);
        return;
      }
      const card = document.createElement('div');
      card.className = 'card' + (govOpenId === item.id ? '' : ' collapsed');
      card.setAttribute('data-id', item.id);
      const params = item.params || {};
      const paramKeys = Object.keys(params);
      card.innerHTML =
        '<div class="card-head"><div class="title"></div>' +
        (item.builtin ? '<span class="badge">built-in</span>' : '<span class="badge">custom</span>') +
        '<span class="badge ' + (item.enabled ? 'on' : '') + '">' + (item.enabled ? 'On' : 'Off') + '</span></div>' +
        '<div class="card-body">' +
        '<div class="row"><label>Title</label><input data-f="title" /></div>' +
        '<div class="row"><label>Description</label><input data-f="description" /></div>' +
        (item.kind === 'skill' ? '<div class="row"><label>Triggers</label><input data-f="triggers" /></div>' : '') +
        (item.kind === 'guardrail' ? '<div class="row"><label>gateId</label><input data-f="gateId" /></div>' : '') +
        '<div class="row"><label>Content</label><textarea data-f="content"></textarea></div>' +
        (paramKeys.length ? '<div class="row"><label>Params</label><div class="params" data-params></div></div>' : '') +
        '<div class="actions">' +
        '<button class="primary" data-act="save">Save</button>' +
        '<button class="secondary" data-act="toggle">' + (item.enabled ? 'Disable' : 'Enable') + '</button>' +
        (item.builtin
          ? '<button class="secondary" data-act="reset">Reset default</button>'
          : '<button class="danger" data-act="delete">Delete</button>') +
        '</div></div>';
      card.querySelector('.title').textContent = item.title;
      card.querySelector('[data-f="title"]').value = item.title || '';
      card.querySelector('[data-f="description"]').value = item.description || '';
      card.querySelector('[data-f="content"]').value = item.content || '';
      if (item.kind === 'skill') {
        card.querySelector('[data-f="triggers"]').value = (item.triggers || []).join(', ');
      }
      if (item.kind === 'guardrail') {
        const g = card.querySelector('[data-f="gateId"]');
        g.value = item.gateId || '';
        g.disabled = !!item.builtin;
      }
      const paramsEl = card.querySelector('[data-params]');
      if (paramsEl) {
        paramKeys.forEach(k => {
          const row = document.createElement('div');
          row.className = 'param-row';
          const val = params[k];
          if (typeof val === 'boolean') {
            row.innerHTML = '<label></label><select data-param="' + k + '"><option value="true">true</option><option value="false">false</option></select>';
            row.querySelector('label').textContent = k;
            row.querySelector('select').value = String(val);
          } else {
            row.innerHTML = '<label></label><input data-param="' + k + '" type="number" />';
            row.querySelector('label').textContent = k;
            row.querySelector('input').value = String(val);
          }
          paramsEl.appendChild(row);
        });
      }
      bindCardToggle(card, item.id, 'gov');
      card.querySelector('[data-act="save"]').addEventListener('click', (ev) => {
        ev.stopPropagation();
        govOpenId = item.id;
        const next = Object.assign({}, item);
        next.title = card.querySelector('[data-f="title"]').value.trim() || item.title;
        next.description = card.querySelector('[data-f="description"]').value.trim();
        next.content = card.querySelector('[data-f="content"]').value;
        if (item.kind === 'skill') {
          next.triggers = card.querySelector('[data-f="triggers"]').value.split(',').map(s => s.trim()).filter(Boolean);
        }
        if (item.kind === 'guardrail' && !item.builtin) {
          next.gateId = card.querySelector('[data-f="gateId"]').value.trim() || item.gateId;
        }
        if (item.params) {
          const p = Object.assign({}, item.params);
          card.querySelectorAll('[data-param]').forEach(el => {
            const key = el.getAttribute('data-param');
            if (typeof item.params[key] === 'boolean') p[key] = el.value === 'true';
            else {
              const n = Number(el.value);
              p[key] = Number.isFinite(n) ? n : item.params[key];
            }
          });
          next.params = p;
        }
        vscode.postMessage({ type: 'govUpsert', item: next });
      });
      card.querySelector('[data-act="toggle"]').addEventListener('click', (ev) => {
        ev.stopPropagation();
        govOpenId = item.id;
        vscode.postMessage({ type: 'govToggle', kind: item.kind, id: item.id, enabled: !item.enabled });
      });
      const resetBtn = card.querySelector('[data-act="reset"]');
      if (resetBtn) resetBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        vscode.postMessage({ type: 'govReset', kind: item.kind, id: item.id });
      });
      const delBtn = card.querySelector('[data-act="delete"]');
      if (delBtn) delBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        vscode.postMessage({ type: 'govDelete', kind: item.kind, id: item.id });
      });
      root.appendChild(card);
    });

    if (!root.children.length) {
      root.innerHTML = '<div class="empty">No items yet.</div>';
    }
  }

  function focusedCardIdIn(root) {
    const el = document.activeElement;
    if (!el || !root.contains(el)) return null;
    // Only preserve the card while editing fields — not when focus is on a chip/button
    // (otherwise setActive never repaints .chip.active).
    const tag = (el.tagName || '').toLowerCase();
    if (tag !== 'input' && tag !== 'select' && tag !== 'textarea') return null;
    const card = el.closest && el.closest('.card[data-id]');
    return card ? card.getAttribute('data-id') : null;
  }

  function fillContractSlot(card, server) {
    const row = card.querySelector('[data-contract-row]');
    const slot = card.querySelector('[data-contract-slot]');
    if (!row || !slot) return;
    slot.innerHTML = '';
    const isActive = server.id === state.activeServerId && !!state.activeModel;
    const mc = modelContract;
    const show =
      isActive && mc.serverId === server.id && mc.model === state.activeModel;
    row.style.display = show ? '' : 'none';
    if (!show) return;

    const sel = document.createElement('select');
    sel.setAttribute('aria-label', 'I/O contract class');
    sel.innerHTML =
      '<option value="auto">Auto (benchmark)</option>' +
      '<option value="weak">Weak</option>' +
      '<option value="strong">Strong</option>';
    sel.value = mc.choice === 'weak' || mc.choice === 'strong' ? mc.choice : 'auto';
    sel.addEventListener('change', () => {
      vscode.postMessage({
        type: 'setContractClass',
        serverId: server.id,
        model: state.activeModel,
        choice: sel.value,
      });
    });
    slot.appendChild(sel);

    const hint = document.createElement('div');
    hint.className = 'hint';
    const eff = mc.effective === 'strong' ? 'Strong' : 'Weak';
    hint.textContent =
      mc.choice === 'auto'
        ? 'Effective: ' + eff + ' (from benchmark when fresh)'
        : 'Effective: ' + eff + ' (fixed)';
    slot.appendChild(hint);

    if (mc.calibrating) {
      const cal = document.createElement('div');
      cal.className = 'contract-calibrating';
      const status = document.createElement('span');
      status.className = 'hint';
      status.style.marginTop = '0';
      status.setAttribute('data-smoke-status', '1');
      status.textContent = 'Calibrating…';
      const cancel = document.createElement('button');
      cancel.type = 'button';
      cancel.className = 'secondary';
      cancel.textContent = 'Cancel';
      cancel.addEventListener('click', () => vscode.postMessage({ type: 'cancelStealthSmoke' }));
      cal.appendChild(status);
      cal.appendChild(cancel);
      slot.appendChild(cal);
    }

    if (mc.showBanner) {
      const banner = document.createElement('div');
      banner.className = 'contract-banner';
      const text = document.createElement('div');
      text.className = 'hint';
      text.style.marginTop = '0';
      text.textContent =
        'This model is on the weak I/O contract. A 1-rep smoke is not enough to promote it, or has not finished yet. Run the full Benchmark (reps 3) to promote.';
      const actions = document.createElement('div');
      actions.className = 'actions';
      actions.style.marginTop = '8px';
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'secondary';
      open.textContent = 'Open Benchmark';
      open.addEventListener('click', () => {
        vscode.postMessage({ type: 'openBenchmarkTab', model: state.activeModel });
      });
      actions.appendChild(open);
      banner.appendChild(text);
      banner.appendChild(actions);
      slot.appendChild(banner);
    }
  }

  function syncCardActiveState(card, server) {
    const isActive = server.id === state.activeServerId;
    const head = card.querySelector('.card-head');
    if (head) {
      head.querySelectorAll('.badge').forEach(b => {
        if (b.textContent === 'Active') b.remove();
      });
      const enabled = head.querySelector('.badge');
      if (isActive) {
        const badge = document.createElement('span');
        badge.className = 'badge on';
        badge.textContent = 'Active';
        head.appendChild(badge);
      }
      void enabled;
    }
    card.querySelectorAll('[data-models] .chip').forEach(chip => {
      const label = chip.dataset.model || (chip.textContent || '').replace(/×\\s*$/, '').trim();
      const on = isActive && state.activeModel === label;
      chip.classList.toggle('active', on);
      chip.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    fillContractSlot(card, server);
  }

  function clearChildrenExcept(root, keep) {
    Array.from(root.children).forEach(child => {
      if (child !== keep) child.remove();
    });
  }

  function bindAutoSave(card, saveFn) {
    card.querySelectorAll('input, select, textarea').forEach(el => {
      if (el.getAttribute('data-f') === 'newModel') return;
      el.addEventListener('change', saveFn);
    });
  }

  function render() {
    const active = state.servers.find(s => s.id === state.activeServerId);
    document.getElementById('activeLabel').textContent = active && state.activeModel
      ? ('Active: ' + active.name + ' · ' + state.activeModel)
      : 'No active model';

    renderMcpApplied();
    const root = document.getElementById('servers');
    const focusedServerId = focusedCardIdIn(root);
    const keepServerId = focusedServerId && state.servers.some(s => s.id === focusedServerId)
      ? focusedServerId
      : null;
    const keepServerCard = keepServerId
      ? root.querySelector('.card[data-id="' + keepServerId + '"]')
      : null;
    clearChildrenExcept(root, keepServerCard);
    document.getElementById('serversEmpty').style.display = state.servers.length ? 'none' : 'block';

    state.servers.forEach(server => {
      if (keepServerCard && server.id === keepServerId) {
        root.appendChild(keepServerCard);
        syncCardActiveState(keepServerCard, server);
        return;
      }

      const card = document.createElement('div');
      card.className = 'card';
      card.setAttribute('data-id', server.id);
      const isActive = server.id === state.activeServerId;
      card.innerHTML = \`
        <div class="card-head">
          <div class="title"></div>
          <span class="badge \${server.enabled ? 'on' : ''}">\${server.enabled ? 'Enabled' : 'Disabled'}</span>
          \${isActive ? '<span class="badge on">Active</span>' : ''}
        </div>
        <div class="card-body">
          <div class="row"><label>Name</label><input data-f="name" /></div>
          <div class="row"><label>Provider</label><select data-f="kind">${kinds}</select></div>
          <div class="row"><label>Base URL</label><input data-f="baseUrl" placeholder="https://api… or http://localhost:11434/v1" /></div>
          <div class="row"><label>API key</label><input data-f="apiKey" type="password" placeholder="Optional for local servers" /></div>
          <div class="row"><label>Context window</label>
            <div>
              <input data-f="numCtx" type="number" min="2048" step="1024" placeholder="from server" readonly />
              <div class="hint">Always the live server window (/models or llama.cpp /slots). Compact and caps use this value.</div>
            </div>
          </div>
          <div class="row"><label>Force JSON</label>
            <div>
              <label style="display:flex;align-items:center;gap:8px;color:var(--fg);padding-top:0">
                <input data-f="forceJson" type="checkbox" />
                Require JSON responses (response_format)
              </label>
              <div class="hint">Useful for local Tabby/exllama that put tool_calls in content as JSON. Some clouds ignore this.</div>
            </div>
          </div>
          <div class="row"><label>Models</label>
            <div>
              <div class="models" data-models></div>
              <div class="actions" style="margin-top:8px">
                <input data-f="newModel" placeholder="Add model id" style="flex:1" />
                <button class="secondary" data-act="addModel">Add</button>
                <button class="secondary" data-act="fetch">Refresh from API</button>
              </div>
              <div class="hint">Click a model to make it active. Use QuickPick in the editor to switch while working.</div>
            </div>
          </div>
          <div class="row" data-contract-row style="display:none">
            <label>Class</label>
            <div data-contract-slot></div>
          </div>
          <div class="actions">
            <button class="primary" data-act="save">Save</button>
            <button class="secondary" data-act="toggle">\${server.enabled ? 'Disable' : 'Enable'}</button>
            <button class="danger" data-act="delete">Remove</button>
          </div>
        </div>\`;

      card.querySelector('.title').textContent = server.name;
      card.querySelector('[data-f="name"]').value = server.name;
      card.querySelector('[data-f="kind"]').value = server.kind;
      card.querySelector('[data-f="baseUrl"]').value = server.baseUrl || '';
      card.querySelector('[data-f="apiKey"]').value = server.apiKey || '';
      card.querySelector('[data-f="numCtx"]').value =
        server.numCtx && server.numCtx >= 2048 ? String(server.numCtx) : '';
      card.querySelector('[data-f="forceJson"]').checked = !!server.forceJson;

      const modelsEl = card.querySelector('[data-models]');
      (server.models || []).forEach(m => {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.dataset.model = m;
        chip.className = 'chip' + (isActive && state.activeModel === m ? ' active' : '');
        chip.setAttribute('aria-pressed', isActive && state.activeModel === m ? 'true' : 'false');
        const label = document.createElement('span');
        label.textContent = m;
        chip.appendChild(label);
        const remove = document.createElement('span');
        remove.className = 'x';
        remove.title = 'Remove';
        remove.textContent = '×';
        chip.appendChild(remove);
        chip.addEventListener('click', (ev) => {
          if (ev.target === remove || (ev.target && ev.target.classList && ev.target.classList.contains('x'))) {
            const next = readServer(card, server);
            next.models = (next.models || []).filter(x => x !== m);
            vscode.postMessage({ type: 'updateServer', server: next });
            return;
          }
          vscode.postMessage({ type: 'setActive', serverId: server.id, model: m });
        });
        modelsEl.appendChild(chip);
      });
      fillContractSlot(card, server);

      const persistServer = () => {
        vscode.postMessage({ type: 'updateServer', server: readServer(card, server) });
      };
      bindAutoSave(card, persistServer);

      card.querySelector('[data-act="addModel"]').addEventListener('click', () => {
        const input = card.querySelector('[data-f="newModel"]');
        const val = (input.value || '').trim();
        if (!val) return;
        server.models = Array.from(new Set([...(server.models || []), val]));
        input.value = '';
        vscode.postMessage({ type: 'updateServer', server: readServer(card, server) });
      });

      card.querySelector('[data-act="fetch"]').addEventListener('click', () => {
        vscode.postMessage({ type: 'updateServer', server: readServer(card, server) });
        vscode.postMessage({ type: 'fetchModels', serverId: server.id });
      });

      card.querySelector('[data-act="save"]').addEventListener('click', () => {
        vscode.postMessage({ type: 'updateServer', server: readServer(card, server), notify: true });
      });

      card.querySelector('[data-act="toggle"]').addEventListener('click', () => {
        const next = readServer(card, server);
        next.enabled = !next.enabled;
        vscode.postMessage({ type: 'updateServer', server: next });
      });

      card.querySelector('[data-act="delete"]').addEventListener('click', () => {
        vscode.postMessage({ type: 'deleteServer', id: server.id });
      });

      root.appendChild(card);
    });

    // MCP
    const mcpRoot = document.getElementById('mcpList');
    const focusedMcpId = focusedCardIdIn(mcpRoot);
    const keepMcpId = focusedMcpId && state.mcpServers.some(s => s.id === focusedMcpId)
      ? focusedMcpId
      : null;
    const keepMcpCard = keepMcpId
      ? mcpRoot.querySelector('.card[data-id="' + keepMcpId + '"]')
      : null;
    clearChildrenExcept(mcpRoot, keepMcpCard);
    document.getElementById('mcpEmpty').style.display = state.mcpServers.length ? 'none' : 'block';
    state.mcpServers.forEach(mcp => {
      if (keepMcpCard && mcp.id === keepMcpId) {
        keepMcpCard.classList.toggle('collapsed', mcpOpenId !== mcp.id);
        mcpRoot.appendChild(keepMcpCard);
        return;
      }

      const card = document.createElement('div');
      card.className = 'card' + (mcpOpenId === mcp.id ? '' : ' collapsed');
      card.setAttribute('data-id', mcp.id);
      card.innerHTML = \`
        <div class="card-head">
          <div class="title"></div>
          <span class="badge \${mcp.enabled ? 'on' : ''}">\${mcp.enabled ? 'On' : 'Off'}</span>
        </div>
        <div class="card-body">
          <div class="row"><label>Name</label><input data-f="name" /></div>
          <div class="row"><label>Transport</label>
            <select data-f="transport">
              <option value="stdio">stdio</option>
              <option value="http">http</option>
            </select>
          </div>
          <div class="row"><label>Command</label><input data-f="command" placeholder="npx / node / uvx" /></div>
          <div class="row"><label>Args</label><textarea class="lines" data-f="args" placeholder="one argument per line"></textarea></div>
          <div class="row"><label>URL</label><input data-f="url" placeholder="http://127.0.0.1:3000/mcp" /></div>
          <div class="row"><label>API key</label><input data-f="apiKey" type="password" placeholder="Optional for HTTP" /></div>
          <div class="row"><label>Env</label><textarea class="lines" data-f="env" placeholder="KEY=value"></textarea></div>
          <div class="actions">
            <button class="primary" data-act="save">Save</button>
            <button class="secondary" data-act="toggle">\${mcp.enabled ? 'Disable' : 'Enable'}</button>
            <button class="danger" data-act="delete">Remove</button>
          </div>
        </div>\`;
      card.querySelector('.title').textContent = mcp.name;
      card.querySelector('[data-f="name"]').value = mcp.name || '';
      card.querySelector('[data-f="transport"]').value = mcp.transport || (mcp.url ? 'http' : 'stdio');
      card.querySelector('[data-f="command"]').value = mcp.command || '';
      card.querySelector('[data-f="args"]').value = (mcp.args || []).join('\\n');
      card.querySelector('[data-f="url"]').value = mcp.url || '';
      card.querySelector('[data-f="apiKey"]').value = mcp.apiKey || '';
      card.querySelector('[data-f="env"]').value = envToString(mcp.env);
      bindCardToggle(card, mcp.id, 'mcp');

      const persistMcp = () => {
        vscode.postMessage({ type: 'updateMcp', server: readMcp(card, mcp) });
      };
      bindAutoSave(card, persistMcp);

      card.querySelector('[data-act="save"]').addEventListener('click', () => {
        vscode.postMessage({ type: 'updateMcp', server: readMcp(card, mcp), notify: true });
      });
      card.querySelector('[data-act="toggle"]').addEventListener('click', () => {
        const next = readMcp(card, mcp);
        next.enabled = !next.enabled;
        vscode.postMessage({ type: 'updateMcp', server: next });
      });
      card.querySelector('[data-act="delete"]').addEventListener('click', () => {
        vscode.postMessage({ type: 'deleteMcp', id: mcp.id });
      });
      mcpRoot.appendChild(card);
    });
  }

  function readServer(card, prev) {
    const numCtx = prev.numCtx && prev.numCtx >= 2048 ? prev.numCtx : undefined;
    return {
      ...prev,
      name: card.querySelector('[data-f="name"]').value.trim() || prev.name,
      kind: card.querySelector('[data-f="kind"]').value,
      baseUrl: card.querySelector('[data-f="baseUrl"]').value.trim(),
      apiKey: card.querySelector('[data-f="apiKey"]').value,
      numCtx,
      forceJson: !!card.querySelector('[data-f="forceJson"]').checked,
      models: prev.models || [],
      enabled: prev.enabled,
    };
  }

  function readMcp(card, prev) {
    const transport = card.querySelector('[data-f="transport"]').value || 'stdio';
    return {
      ...prev,
      name: card.querySelector('[data-f="name"]').value.trim() || prev.name,
      transport,
      command: card.querySelector('[data-f="command"]').value.trim(),
      args: parseArgsClient(card.querySelector('[data-f="args"]').value),
      url: card.querySelector('[data-f="url"]').value.trim(),
      apiKey: card.querySelector('[data-f="apiKey"]').value,
      env: parseEnvClient(card.querySelector('[data-f="env"]').value),
      enabled: prev.enabled,
    };
  }

  function parseArgsClient(text) {
    const raw = String(text || '');
    if (raw.indexOf('\\n') >= 0) {
      return raw.split(/\\r?\\n/).map(s => s.trim()).filter(Boolean);
    }
    return raw.trim().split(/\\s+/).filter(Boolean);
  }

  function parseEnvClient(text) {
    const env = {};
    const raw = String(text || '');
    const parts = raw.indexOf('\\n') >= 0 ? raw.split(/\\r?\\n/) : raw.trim().split(/\\s+/);
    parts.map(s => s.trim()).filter(Boolean).forEach(pair => {
      const i = pair.indexOf('=');
      if (i > 0) env[pair.slice(0, i).trim()] = pair.slice(i + 1);
    });
    return env;
  }

  function envToString(env) {
    if (!env) return '';
    return Object.entries(env).map(([k, v]) => k + '=' + v).join('\\n');
  }

  vscode.postMessage({ type: 'ready' });
  selectTab(document.body.dataset.initialTab || 'models');
</script>
</body>
</html>`;
	}
}

function sanitizeForWebview(state: AiSettingsState): AiSettingsState {
	return {
		...state,
		servers: state.servers.map(s => maskStateForWebview(s)),
		mcpServers: state.mcpServers.map(m => maskStateForWebview(m)),
	};
}

async function fetchRemoteModels(
	server: AiServer
): Promise<{ models: string[]; contextWindow?: number; visionModels?: string[] }> {
	const rawBase = (server.baseUrl || defaultBaseUrlFor(server.kind)).replace(/\/$/, '');
	if (!rawBase) {
		throw new Error('Base URL is empty');
	}

	if (server.kind === 'anthropic') {
		return { models: defaultModelsFor('anthropic') };
	}

	const headers: Record<string, string> = {
		...(server.apiKey ? { Authorization: `Bearer ${server.apiKey}` } : {}),
	};

	// Try common OpenAI-compatible + Ollama native endpoints
	const candidates = [
		`${rawBase}/models`,
		rawBase.endsWith('/v1') ? '' : `${rawBase}/v1/models`,
		`${rawBase}/api/tags`,
	].filter(Boolean);

	const errors: string[] = [];

	for (const url of candidates) {
		try {
			const res = await fetch(url, { headers });
			if (!res.ok) {
				errors.push(`${url} → ${res.status}`);
				continue;
			}
			const data = (await res.json()) as ModelsListResponse;
			let ids: string[] = [];
			if (Array.isArray(data.data)) {
				ids = data.data.map(m => m.id).filter((x): x is string => Boolean(x));
			}
			if (!ids.length && Array.isArray(data.models)) {
				ids = data.models
					.map(m => m.name || m.model)
					.filter((x): x is string => Boolean(x));
			}
			if (!ids.length) {
				errors.push(`${url} → empty list`);
				continue;
			}
			const fromList = contextWindowFromModelsList(data);
			const fromSlots =
				fromList === undefined
					? await fetchSlotsContextWindow(rawBase, server.apiKey, ids[0])
					: undefined;
			const contextWindow = fromList ?? fromSlots;
			const visionModels = visionModelIdsFromModelsResponse(data);
			return { models: ids, contextWindow, visionModels: visionModels.length ? visionModels : undefined };
		} catch (err) {
			errors.push(`${url} → ${err instanceof Error ? err.message : String(err)}`);
		}
	}

	throw new Error(
		`No models endpoint found. Tried:\n${errors.join('\n')}\n\nTip: use a base URL like https://host/v1 (OpenAI-compatible) or http://localhost:11434 for Ollama.`
	);
}

/** Fallback when /models has ids but no n_ctx — llama.cpp GET /slots. */
async function fetchSlotsContextWindow(
	baseUrl: string,
	apiKey: string | undefined,
	modelId: string
): Promise<number | undefined> {
	if (!shouldProbeLlamaSlots(baseUrl)) return undefined;
	const root = serverRoot(baseUrl);
	const urls = [
		`${root}/slots?model=${encodeURIComponent(modelId)}`,
		`${root}/slots`,
	];
	for (const url of urls) {
		try {
			const res = await fetch(url, {
				headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
			});
			if (!res.ok) continue;
			const caps = parseLlamaSlots(await res.json());
			if (caps && caps.slotContext >= 2048) return caps.slotContext;
		} catch {
			/* try next */
		}
	}
	return undefined;
}

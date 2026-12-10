/**
 * CodeForge AI — server / model / MCP configuration store
 *
 * Settings UI owns the full catalog.
 * QuickPick only switches the active model while working.
 */

import * as vscode from 'vscode';
import { randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import * as fs from 'fs/promises';
import * as path from 'path';
import { aiSettingsFile, ensureDir, homeRoot } from '../storage/paths';
import { readSettingsFromProfileDbs } from './settingsProfileImport';
import {
	loadMcpSecrets,
	loadServerSecrets,
	migrateLegacySecretsToStorage,
	persistMcpSecrets,
	persistServerSecret,
} from './aiSecrets';

export type ServerKind =
	| 'openai'
	| 'anthropic'
	| 'google'
	| 'xai'
	| 'openrouter'
	| 'ollama'
	| 'vllm'
	| 'lmstudio'
	| 'custom';

/** Optional sampling overrides for an AI server (applied over llmSamplingOptions). */
export interface AiServerSampling {
	temperature?: number;
	top_p?: number;
	top_k?: number;
	presence_penalty?: number;
	repeat_penalty?: number;
	min_p?: number;
	dry_multiplier?: number;
}

export interface AiServer {
	id: string;
	name: string;
	kind: ServerKind;
	baseUrl: string;
	apiKey?: string;
	/** Models available on this server (user-managed list). */
	models: string[];
	/**
	 * Subset of `models` confirmed to accept image input, from "Refresh from API"
	 * reading capability metadata (llama.cpp/llama-swap `capabilities: [...,"multimodal"]`).
	 * Unset/empty → `visionRouting.visionModelsForServer` falls back to a name heuristic.
	 */
	visionModels?: string[];
	/**
	 * Context window for this server (tokens). Always the live server value
	 * (/models or llama.cpp /slots). Compact, caps, and the UI mirror this.
	 */
	numCtx?: number;
	/**
	 * When true, requests send response_format=json_object (OpenAI-compat).
	 * Useful for local servers that dump tool_calls into content as JSON.
	 */
	forceJson?: boolean;
	/** Optional embedding model id for semantic retrieve. */
	embeddingModel?: string;
	/** Optional sampling overrides for this server. */
	sampling?: AiServerSampling;
	enabled: boolean;
}

export interface McpServerConfig {
	id: string;
	name: string;
	transport?: 'stdio' | 'http';
	command?: string;
	args?: string[];
	url?: string;
	/** HTTP/SSE headers from Cursor mcp.json (`headers`). */
	headers?: Record<string, string>;
	apiKey?: string;
	env?: Record<string, string>;
	/** Path to .env file (Cursor `envFile`, stdio only). */
	envFile?: string;
	enabled: boolean;
}

export interface AiSettingsState {
	servers: AiServer[];
	/** Active server id */
	activeServerId: string | null;
	/** Active model id/name on that server */
	activeModel: string | null;
	mcpServers: McpServerConfig[];
}

const STATE_KEY = 'codeforge.ai.settings.v1';
const LEGACY_STATE_KEY = 'opencodeide.ai.settings.v1';

const DEFAULT_MODELS: Record<ServerKind, string[]> = {
	openai: ['gpt-4o', 'gpt-4o-mini', 'o3-mini'],
	anthropic: ['claude-sonnet-4-20250514', 'claude-3-5-haiku-latest'],
	google: ['gemini-2.0-flash', 'gemini-1.5-pro'],
	xai: ['grok-2', 'grok-2-mini'],
	openrouter: ['anthropic/claude-sonnet-4', 'openai/gpt-4o'],
	ollama: ['llama3.2', 'qwen2.5-coder', 'deepseek-coder-v2'],
	vllm: ['default'],
	lmstudio: ['local-model'],
	custom: ['default'],
};

const DEFAULT_BASE_URL: Partial<Record<ServerKind, string>> = {
	openai: 'https://api.openai.com/v1',
	// Prefer OpenAI-compatible Anthropic endpoint when available; native API handled in agent loop
	anthropic: 'https://api.anthropic.com/v1',
	google: 'https://generativelanguage.googleapis.com/v1beta',
	xai: 'https://api.x.ai/v1',
	openrouter: 'https://openrouter.ai/api/v1',
	ollama: 'http://localhost:11434/v1',
	vllm: 'http://localhost:8000/v1',
	lmstudio: 'http://localhost:1234/v1',
	custom: '',
};

function emptyState(): AiSettingsState {
	return {
		servers: [],
		activeServerId: null,
		activeModel: null,
		mcpServers: [],
	};
}

/** Cloud providers without an API key are not usable for chat. */
function isUsableServer(server: AiServer): boolean {
	const local = server.kind === 'ollama' || server.kind === 'lmstudio' || server.kind === 'vllm';
	if (local) {
		return Boolean(server.baseUrl?.trim()) && server.enabled !== false;
	}
	if (server.kind === 'custom') {
		return Boolean(server.baseUrl?.trim());
	}
	return Boolean(server.apiKey?.trim());
}

/** Old first-run seed filled DEFAULT_MODELS without a key — not a user draft. */
function looksLikeLegacyAutoSeed(server: AiServer): boolean {
	if (server.apiKey?.trim()) return false;
	const local = server.kind === 'ollama' || server.kind === 'lmstudio' || server.kind === 'vllm';
	if (local || server.kind === 'custom') return false;
	const defaults = DEFAULT_MODELS[server.kind] ?? [];
	if (!defaults.length || !server.models?.length) return false;
	return defaults.every(m => server.models.includes(m));
}

/** Overlay from a vertical (TriageHub / MS2 / CodeForgeZ) while a tenant is active. */
export interface SettingsProfile {
	id: string;
	label: string;
	state: AiSettingsState;
	onSave?: (s: AiSettingsState) => void | Promise<void>;
}

/** @deprecated alias — Studio callers may use AiSettingsProfile */
export type AiSettingsProfile = SettingsProfile;

let boundStore: AiSettingsStore | undefined;

export function getAiSettingsStore(): AiSettingsStore | undefined {
	return boundStore;
}

function bindStore(store: AiSettingsStore): void {
	boundStore = store;
}

export class AiSettingsStore {
	private readonly _onDidChange = new vscode.EventEmitter<AiSettingsState>();
	readonly onDidChange = this._onDidChange.event;
	private purgedPlaceholders = false;
	private unifiedOnce = false;
	private activeProfileOverlay: SettingsProfile | undefined;

	private secretsReady = false;
	private secretOverlay: AiSettingsState | undefined;
	/** Disk and secret writes in this window must not notify twice. */
	private ignoreDiskEvents = false;
	private lastNotified = '';
	private externalReload: Promise<void> | undefined;
	private reloadPending = false;

	constructor(private readonly context: vscode.ExtensionContext) {
		bindStore(this);
		this.watchSharedSettings();
	}

	/**
	 * Another window writes ~/.CodeForge/ai/settings.json and SecretStorage
	 * without firing this window's `onDidChange`. Watch both and republish
	 * only when the merged state actually differs.
	 */
	private watchSharedSettings(): void {
		const file = aiSettingsFile();
		const pattern = new vscode.RelativePattern(vscode.Uri.file(path.dirname(file)), path.basename(file));
		const watcher = vscode.workspace.createFileSystemWatcher(pattern);
		const reload = () => this.queueExternalReload();
		this.context.subscriptions.push(
			watcher,
			watcher.onDidChange(reload),
			watcher.onDidCreate(reload),
			watcher.onDidDelete(reload),
			this.context.secrets.onDidChange(reload)
		);
	}

	private queueExternalReload(): void {
		if (this.ignoreDiskEvents || this.activeProfileOverlay) return;
		if (this.externalReload) {
			this.reloadPending = true;
			return;
		}
		this.externalReload = this.drainExternalReloads().finally(() => {
			this.externalReload = undefined;
		});
	}

	private async drainExternalReloads(): Promise<void> {
		do {
			this.reloadPending = false;
			await this.reloadFromExternal();
		} while (this.reloadPending && !this.ignoreDiskEvents && !this.activeProfileOverlay);
	}

	private async reloadFromExternal(): Promise<void> {
		const raw = this.readDiskSync() ?? this.readRawState();
		if (this.secretsReady) {
			const servers = await loadServerSecrets(this.context, raw.servers ?? []);
			const mcpServers = await loadMcpSecrets(this.context, raw.mcpServers ?? []);
			this.secretOverlay = { ...raw, servers, mcpServers };
		}
		if (this.ignoreDiskEvents || this.activeProfileOverlay) return;
		const state = this.getState();
		const fingerprint = JSON.stringify(state);
		if (fingerprint === this.lastNotified) return;
		this.lastNotified = fingerprint;
		this._onDidChange.fire(state);
	}

	private emitChange(state: AiSettingsState): void {
		this.lastNotified = JSON.stringify(state);
		this._onDidChange.fire(state);
	}

	/** Load API keys / MCP secrets from SecretStorage (call once during activation). */
	async bootstrapSecrets(): Promise<void> {
		if (this.secretsReady) return;
		this.ignoreDiskEvents = true;
		try {
			const raw = this.readRawState();
			await migrateLegacySecretsToStorage(this.context, raw);
			const withServers = await loadServerSecrets(this.context, raw.servers);
			const withMcp = await loadMcpSecrets(this.context, raw.mcpServers);
			const merged: AiSettingsState = {
				...raw,
				servers: withServers,
				mcpServers: withMcp,
			};
			this.secretOverlay = merged;
			await this.context.globalState.update(STATE_KEY, this.stripSecretsForPersistence(merged));
			await this.writeDisk(this.stripSecretsForPersistence(merged));
			this.secretsReady = true;
			this.emitChange(this.getState());
		} finally {
			this.ignoreDiskEvents = false;
		}
	}

	private readRawState(): AiSettingsState {
		if (this.activeProfileOverlay) {
			return structuredClone(this.activeProfileOverlay.state);
		}
		const disk = this.readDiskSync();
		const raw =
			this.context.globalState.get<AiSettingsState>(STATE_KEY) ??
			this.context.globalState.get<AiSettingsState>(LEGACY_STATE_KEY);
		if (disk && Array.isArray(disk.servers)) return disk;
		if (raw && Array.isArray(raw.servers)) return raw;
		return this.seedFromLegacySettings();
	}

	private stripSecretsForPersistence(state: AiSettingsState): AiSettingsState {
		return {
			...state,
			servers: (state.servers ?? []).map(s => ({ ...s, apiKey: undefined })),
			mcpServers: (state.mcpServers ?? []).map(m => ({
				...m,
				apiKey: undefined,
				env: undefined,
				headers: undefined,
			})),
		};
	}

	private mergeSecretOverlay(state: AiSettingsState): AiSettingsState {
		const overlay = this.secretOverlay;
		if (!overlay) return state;
		const servers = state.servers.map(s => {
			const from = overlay.servers.find(x => x.id === s.id);
			return from?.apiKey ? { ...s, apiKey: from.apiKey } : s;
		});
		const mcpServers = state.mcpServers.map(m => {
			const from = overlay.mcpServers.find(x => x.id === m.id);
			return from
				? {
						...m,
						apiKey: from.apiKey ?? m.apiKey,
						env: from.env ?? m.env,
						headers: from.headers ?? m.headers,
					}
				: m;
		});
		return { ...state, servers, mcpServers };
	}

	/** Point the AI panel at a tenant profile; pass undefined to restore global settings. */
	applyProfile(profile: SettingsProfile | undefined): void {
		this.activeProfileOverlay = profile
			? { ...profile, state: structuredClone(profile.state) }
			: undefined;
		this.emitChange(this.getState());
	}

	/** @deprecated use applyProfile */
	setProfile(profile: SettingsProfile | undefined): void {
		this.applyProfile(profile);
	}

	activeProfile(): { id: string; label: string } | undefined {
		const p = this.activeProfileOverlay;
		return p ? { id: p.id, label: p.label } : undefined;
	}

	/** @deprecated use activeProfile */
	getProfile(): { id: string; label: string } | undefined {
		return this.activeProfile();
	}

	getState(): AiSettingsState {
		if (this.activeProfileOverlay) {
			return this.normalizeState(this.activeProfileOverlay.state);
		}
		const disk = this.readDiskSync();
		const raw =
			this.context.globalState.get<AiSettingsState>(STATE_KEY) ??
			this.context.globalState.get<AiSettingsState>(LEGACY_STATE_KEY);
		let state: AiSettingsState;
		if (disk && Array.isArray(disk.servers)) {
			// Shared disk file is the source of truth across profiles.
			state = disk;
		} else if (raw && Array.isArray(raw.servers)) {
			state = raw;
		} else {
			return this.seedFromLegacySettings();
		}
		return this.mergeSecretOverlay(this.normalizeState(state));
	}

	private normalizeState(state: AiSettingsState): AiSettingsState {
		const next: AiSettingsState = {
			servers: (state.servers ?? []).map(s => ({
				...s,
				numCtx: typeof s.numCtx === 'number' && s.numCtx >= 2048 ? s.numCtx : undefined,
				forceJson: s.forceJson === true,
			})),
			activeServerId: state.activeServerId ?? null,
			activeModel: state.activeModel ?? null,
			mcpServers: state.mcpServers ?? [],
		};
		return this.dropUnconfiguredPlaceholders(next);
	}

	/**
	 * Import install + vscode:dev catalogs into ~/.CodeForge/ai/settings.json only
	 * when that file does not exist yet. Once it exists, it is the catalog:
	 * a removed server or a cleared URL/model list must not come back from an
	 * older profile database on the next launch.
	 */
	async unifyProfiles(log?: (line: string) => void): Promise<AiSettingsState> {
		if (this.unifiedOnce) {
			return this.getState();
		}
		this.unifiedOnce = true;

		const disk = this.readDiskSync();
		if (!shouldImportProfileCatalogs(disk)) {
			log?.(
				`AI settings kept from ${aiSettingsFile()} (${disk?.servers.length ?? 0} server(s)); profile catalogs are not merged back`
			);
			return this.getState();
		}

		const current = this.getState();
		const fromProfiles = await readSettingsFromProfileDbs(log);
		const merged = resolveSharedCatalog(undefined, [current, ...fromProfiles]);
		await this.save(merged);
		log?.(
			`AI settings unified: ${merged.servers.length} server(s), active=${merged.activeModel ?? '(none)'} → ${aiSettingsFile()}`
		);
		return merged;
	}

	async save(state: AiSettingsState): Promise<void> {
		this.ignoreDiskEvents = true;
		try {
			for (const s of state.servers) {
				await persistServerSecret(this.context, s.id, s.apiKey);
			}
			for (const m of state.mcpServers) {
				await persistMcpSecrets(this.context, m);
			}
			const persisted = this.stripSecretsForPersistence(state);
			if (this.activeProfileOverlay?.onSave) {
				this.activeProfileOverlay.state = state;
				await this.activeProfileOverlay.onSave(persisted);
				this.emitChange(this.getState());
				return;
			}
			// Overlay without onSave must not trap getState() on a stale in-memory copy
			// (e.g. a tenant MCP push that only set mcpServers). Persist globally.
			if (this.activeProfileOverlay) {
				this.activeProfileOverlay = undefined;
			}
			this.secretOverlay = state;
			await this.context.globalState.update(STATE_KEY, persisted);
			await this.writeDisk(persisted);
			await this.syncActiveToWorkspaceSettings(state);
			this.emitChange(this.getState());
		} finally {
			this.ignoreDiskEvents = false;
		}
	}

	private readDiskSync(): AiSettingsState | undefined {
		try {
			// sync read — getState is sync today
			const raw = readFileSync(aiSettingsFile(), 'utf8');
			const parsed = JSON.parse(raw) as AiSettingsState;
			if (parsed && Array.isArray(parsed.servers)) {
				return parsed;
			}
		} catch {
			/* missing */
		}
		return undefined;
	}

	private async writeDisk(state: AiSettingsState): Promise<void> {
		try {
			await ensureDir(path.join(homeRoot(), 'ai'));
			await fs.writeFile(aiSettingsFile(), JSON.stringify(state, null, 2), 'utf8');
		} catch (err) {
			console.warn(
				'[codeforge] failed to write shared AI settings:',
				err instanceof Error ? err.message : err
			);
		}
	}

	getActiveServer(): AiServer | undefined {
		const state = this.getState();
		return state.servers.find(s => s.id === state.activeServerId && s.enabled && isUsableServer(s));
	}

	getActiveSelection(): { server?: AiServer; model?: string } {
		const state = this.getState();
		const server = state.servers.find(
			s => s.id === state.activeServerId && s.enabled && isUsableServer(s)
		);
		if (!server) {
			return {};
		}
		const model =
			state.activeModel && server.models.includes(state.activeModel)
				? state.activeModel
				: server.models[0];
		return { server, model };
	}

	async setActiveModel(serverId: string, model: string): Promise<void> {
		const state = this.getState();
		state.activeServerId = serverId;
		state.activeModel = model;
		await this.save(state);
	}

	/** Persist n_ctx reported by the live server (/models or llama.cpp /slots). */
	async applyServerNumCtx(serverId: string, numCtx: number): Promise<void> {
		const n = Math.floor(numCtx);
		if (!Number.isFinite(n) || n < 2048) return;
		const state = this.getState();
		const server = state.servers.find(s => s.id === serverId);
		if (!server) return;
		if (server.numCtx !== n) {
			server.numCtx = n;
			await this.save(state);
			return;
		}
		const cfg = vscode.workspace.getConfiguration('codeforge.ai');
		if (cfg.get<number>('contextBudget') !== n) {
			await cfg.update('contextBudget', n, vscode.ConfigurationTarget.Global);
		}
	}

	createServerDraft(kind: ServerKind = 'openai'): AiServer {
		return {
			id: randomUUID(),
			name: kindLabel(kind),
			kind,
			baseUrl: DEFAULT_BASE_URL[kind] ?? '',
			apiKey: '',
			// Start empty — user fetches models or types ids after adding a real server.
			models: [],
			forceJson: false,
			enabled: true,
		};
	}

	createMcpDraft(): McpServerConfig {
		return {
			id: randomUUID(),
			name: 'MCP Server',
			transport: 'stdio',
			command: '',
			args: [],
			url: '',
			apiKey: '',
			env: undefined,
			enabled: true,
		};
	}

	/**
	 * Official Atlassian Rovo MCP (Jira / Confluence / …) via mcp-remote OAuth proxy.
	 * Same remote as Cursor’s Atlassian plugin: https://mcp.atlassian.com/v2/mcp
	 */
	createAtlassianMcpPreset(): McpServerConfig {
		return {
			id: 'atlassian-rovo',
			name: 'Atlassian',
			transport: 'stdio',
			command: 'npx',
			args: ['-y', 'mcp-remote@latest', 'https://mcp.atlassian.com/v2/mcp'],
			url: '',
			apiKey: '',
			env: undefined,
			enabled: true,
		};
	}

	/** Add Atlassian preset if missing; returns the config (existing or new). */
	async ensureAtlassianMcp(): Promise<{ added: boolean; server: McpServerConfig }> {
		const state = this.getState();
		const existing = state.mcpServers.find(
			s =>
				s.id === 'atlassian-rovo' ||
				/^atlassian$/i.test(s.name.trim()) ||
				(s.args ?? []).some(a => /mcp\.atlassian\.com/i.test(a))
		);
		if (existing) {
			return { added: false, server: existing };
		}
		const server = this.createAtlassianMcpPreset();
		state.mcpServers.push(server);
		await this.save(state);
		return { added: true, server };
	}

	/**
	 * Official Azure MCP Server (`@azure/mcp`) — same args as Cursor / VS Code docs.
	 * Auth uses local Azure credentials (`az login` / Entra ID).
	 */
	createAzureMcpPreset(): McpServerConfig {
		return {
			id: 'azure-mcp',
			name: 'Azure',
			transport: 'stdio',
			command: 'npx',
			args: ['-y', '@azure/mcp@latest', 'server', 'start'],
			url: '',
			apiKey: '',
			env: undefined,
			enabled: true,
		};
	}

	/** Add Azure preset if missing; returns the config (existing or new). */
	async ensureAzureMcp(): Promise<{ added: boolean; server: McpServerConfig }> {
		const state = this.getState();
		const existing = state.mcpServers.find(
			s =>
				s.id === 'azure-mcp' ||
				/^azure(\s+mcp(\s+server)?)?$/i.test(s.name.trim()) ||
				(s.args ?? []).some(a => /@azure\/mcp/i.test(a))
		);
		if (existing) {
			return { added: false, server: existing };
		}
		const server = this.createAzureMcpPreset();
		state.mcpServers.push(server);
		await this.save(state);
		return { added: true, server };
	}

	/**
	 * Official GitHub remote MCP (hosted): https://api.githubcopilot.com/mcp/
	 * Auth: paste a GitHub PAT into the MCP server API key field.
	 */
	createGithubMcpPreset(): McpServerConfig {
		return {
			id: 'github-mcp',
			name: 'GitHub',
			transport: 'http',
			command: '',
			args: [],
			url: 'https://api.githubcopilot.com/mcp/',
			apiKey: '',
			env: undefined,
			enabled: true,
		};
	}

	async ensureGithubMcp(): Promise<{ added: boolean; server: McpServerConfig }> {
		const state = this.getState();
		const existing = state.mcpServers.find(
			s =>
				s.id === 'github-mcp' ||
				/^github$/i.test(s.name.trim()) ||
				/api\.githubcopilot\.com\/mcp/i.test(s.url ?? '') ||
				(s.args ?? []).some(a => /github-mcp-server|@modelcontextprotocol\/server-github/i.test(a))
		);
		if (existing) {
			return { added: false, server: existing };
		}
		const server = this.createGithubMcpPreset();
		state.mcpServers.push(server);
		await this.save(state);
		return { added: true, server };
	}

	/**
	 * Local Azure DevOps MCP (`@azure-devops/mcp`) — recommended for clients
	 * without Microsoft Entra OAuth (same guidance as Cursor / Claude).
	 */
	createAzureDevOpsMcpPreset(organization: string): McpServerConfig {
		const org = organization
			.trim()
			.replace(/^https?:\/\/dev\.azure\.com\//i, '')
			.replace(/\/$/, '');
		return {
			id: 'azure-devops-mcp',
			name: 'Azure DevOps',
			transport: 'stdio',
			command: 'npx',
			args: ['-y', '@azure-devops/mcp', org],
			url: '',
			apiKey: '',
			env: undefined,
			enabled: true,
		};
	}

	async ensureAzureDevOpsMcp(
		organization?: string
	): Promise<{ added: boolean; server: McpServerConfig; cancelled?: boolean }> {
		const state = this.getState();
		const existing = state.mcpServers.find(
			s =>
				s.id === 'azure-devops-mcp' ||
				/azure\s*devops|^ado$/i.test(s.name.trim()) ||
				(s.args ?? []).some(a => /@azure-devops\/mcp|mcp\.dev\.azure\.com/i.test(a)) ||
				/mcp\.dev\.azure\.com/i.test(s.url ?? '')
		);
		if (existing) {
			return { added: false, server: existing };
		}
		let org = (organization ?? '').trim();
		if (!org) {
			org =
				(
					await vscode.window.showInputBox({
						title: 'Azure DevOps organization',
						prompt: 'Organization name only (e.g. contoso), not the full URL',
						placeHolder: 'contoso',
						ignoreFocusOut: true,
						validateInput: v =>
							!v?.trim()
								? 'Organization is required'
								: /\s/.test(v.trim())
									? 'Use the organization slug, without spaces'
									: undefined,
					})
				)?.trim() ?? '';
		}
		if (!org) {
			return {
				added: false,
				cancelled: true,
				server: this.createAzureDevOpsMcpPreset('YOUR_ORG'),
			};
		}
		const server = this.createAzureDevOpsMcpPreset(org);
		state.mcpServers.push(server);
		await this.save(state);
		return { added: true, server };
	}

	/**
	 * Only migrate legacy vscode settings when the user actually configured
	 * a key or base URL. Never invent a fake OpenAI/gpt-4o server on first run.
	 */
	private seedFromLegacySettings(): AiSettingsState {
		const cfg = vscode.workspace.getConfiguration('codeforge.ai');
		const apiKey = (cfg.get<string>('apiKey') ?? '').trim();
		const baseUrl = (cfg.get<string>('baseUrl') ?? '').trim();
		const kind = (cfg.get<string>('provider') as ServerKind) || 'openai';

		// Only migrate when the user actually configured something.
		if (!apiKey && !baseUrl) {
			const empty = emptyState();
			void this.context.globalState.update(STATE_KEY, empty);
			return empty;
		}

		const model = (cfg.get<string>('model') ?? '').trim();
		const server: AiServer = {
			id: randomUUID(),
			name: kindLabel(kind),
			kind,
			baseUrl: baseUrl || DEFAULT_BASE_URL[kind] || '',
			apiKey,
			models: model ? [model] : [],
			forceJson: false,
			enabled: true,
		};
		if (!isUsableServer(server)) {
			const empty = emptyState();
			void this.context.globalState.update(STATE_KEY, empty);
			return empty;
		}
		const state: AiSettingsState = {
			servers: [server],
			activeServerId: server.id,
			activeModel: model || null,
			mcpServers: [],
		};
		void this.context.globalState.update(STATE_KEY, state);
		return state;
	}

	/** Remove previously auto-seeded cloud servers (fake gpt-4o etc.), keep user drafts. */
	private dropUnconfiguredPlaceholders(state: AiSettingsState): AiSettingsState {
		const kept = state.servers.filter(s => !looksLikeLegacyAutoSeed(s));
		if (kept.length === state.servers.length) {
			return state;
		}
		const next: AiSettingsState = {
			...state,
			servers: kept,
			activeServerId: kept.some(s => s.id === state.activeServerId)
				? state.activeServerId
				: kept[0]?.id ?? null,
			activeModel: kept.some(s => s.id === state.activeServerId)
				? state.activeModel
				: kept[0]?.models[0] ?? null,
		};
		if (!this.purgedPlaceholders) {
			this.purgedPlaceholders = true;
			void this.context.globalState.update(STATE_KEY, next);
		}
		return next;
	}

	private async syncActiveToWorkspaceSettings(state: AiSettingsState): Promise<void> {
		const server = state.servers.find(s => s.id === state.activeServerId);
		const cfg = vscode.workspace.getConfiguration('codeforge.ai');
		if (!server) {
			await Promise.all([
				cfg.update('provider', 'openai', vscode.ConfigurationTarget.Global),
				cfg.update('baseUrl', '', vscode.ConfigurationTarget.Global),
				cfg.update('apiKey', '', vscode.ConfigurationTarget.Global),
				cfg.update('model', '', vscode.ConfigurationTarget.Global),
			]);
			return;
		}
		const updates: Thenable<unknown>[] = [
			cfg.update('provider', server.kind, vscode.ConfigurationTarget.Global),
			cfg.update('baseUrl', server.baseUrl, vscode.ConfigurationTarget.Global),
			cfg.update('apiKey', '', vscode.ConfigurationTarget.Global),
			cfg.update('model', state.activeModel ?? server.models[0] ?? '', vscode.ConfigurationTarget.Global),
		];
		if (server.numCtx && server.numCtx >= 2048) {
			updates.push(cfg.update('contextBudget', server.numCtx, vscode.ConfigurationTarget.Global));
		}
		await Promise.all(updates);
	}
}

export function kindLabel(kind: ServerKind): string {
	switch (kind) {
		case 'openai': return 'OpenAI';
		case 'anthropic': return 'Anthropic';
		case 'google': return 'Google';
		case 'xai': return 'xAI';
		case 'openrouter': return 'OpenRouter';
		case 'ollama': return 'Ollama';
		case 'vllm': return 'vLLM';
		case 'lmstudio': return 'LM Studio';
		case 'custom': return 'Custom OpenAI-compatible';
		default: return kind;
	}
}

export function defaultModelsFor(kind: ServerKind): string[] {
	return [...(DEFAULT_MODELS[kind] ?? ['default'])];
}

export function defaultBaseUrlFor(kind: ServerKind): string {
	return DEFAULT_BASE_URL[kind] ?? '';
}

/**
 * Profile databases are imported only before the shared settings file exists.
 * An existing file, even with an empty server list, is the user's catalog.
 */
export function shouldImportProfileCatalogs(disk: AiSettingsState | undefined): boolean {
	return !(disk && Array.isArray(disk.servers));
}

/**
 * When `disk` is present, return it unchanged.
 * Otherwise fold profile snapshots with {@link mergeSettingsStates}.
 */
export function resolveSharedCatalog(
	disk: AiSettingsState | undefined,
	profileSnapshots: AiSettingsState[]
): AiSettingsState {
	if (disk && Array.isArray(disk.servers)) {
		return disk;
	}
	let merged = emptyState();
	for (const other of profileSnapshots) {
		merged = mergeSettingsStates(merged, other);
	}
	return merged;
}

/** Merge catalogs by server id, then by kind+baseUrl+name. Prefer keys / richer model lists. */
export function mergeSettingsStates(a: AiSettingsState, b: AiSettingsState): AiSettingsState {
	const servers = new Map<string, AiServer>();
	const fingerprint = (s: AiServer) =>
		`${s.kind}::${(s.baseUrl || '').replace(/\/$/, '').toLowerCase()}::${(s.name || '').toLowerCase()}`;

	const upsert = (s: AiServer) => {
		const byId = servers.get(s.id);
		const byFp = [...servers.values()].find(x => fingerprint(x) === fingerprint(s));
		const existing = byId ?? byFp;
		if (!existing) {
			servers.set(s.id, { ...s, models: [...(s.models || [])] });
			return;
		}
		const merged: AiServer = {
			...existing,
			...s,
			id: existing.id,
			apiKey: (s.apiKey || '').trim() ? s.apiKey : existing.apiKey,
			baseUrl: (s.baseUrl || '').trim() ? s.baseUrl : existing.baseUrl,
			models: Array.from(new Set([...(existing.models || []), ...(s.models || [])])),
			numCtx: s.numCtx && s.numCtx > 0 ? s.numCtx : existing.numCtx,
			forceJson: s.forceJson === true || existing.forceJson === true,
			embeddingModel: s.embeddingModel || existing.embeddingModel,
			enabled: s.enabled !== false && existing.enabled !== false,
		};
		if (byFp && byFp.id !== existing.id) {
			servers.delete(byFp.id);
		}
		servers.set(existing.id, merged);
	};

	for (const s of a.servers || []) upsert(s);
	for (const s of b.servers || []) upsert(s);

	const list = [...servers.values()];
	const mcpById = new Map<string, McpServerConfig>();
	for (const m of [...(a.mcpServers || []), ...(b.mcpServers || [])]) {
		mcpById.set(m.id, { ...(mcpById.get(m.id) || {}), ...m });
	}

	const preferActive = (state: AiSettingsState): { serverId: string | null; model: string | null } => {
		if (state.activeServerId && list.some(s => s.id === state.activeServerId)) {
			const srv = list.find(s => s.id === state.activeServerId)!;
			const model =
				state.activeModel && srv.models.includes(state.activeModel)
					? state.activeModel
					: srv.models[0] ?? null;
			return { serverId: state.activeServerId, model };
		}
		return { serverId: null, model: null };
	};

	// Prefer current profile active (a), then b, then first usable.
	const fromA = preferActive(a);
	const fromB = preferActive(b);
	const activeServerId = fromA.serverId || fromB.serverId || list[0]?.id || null;
	let activeModel = fromA.model || fromB.model || list[0]?.models[0] || null;
	if (activeServerId) {
		const srv = list.find(s => s.id === activeServerId);
		if (srv && activeModel && !srv.models.includes(activeModel)) {
			activeModel = srv.models[0] ?? null;
		}
	}

	return {
		servers: list,
		activeServerId,
		activeModel,
		mcpServers: [...mcpById.values()],
	};
}

/**
 * Persist AI chat sessions to ~/.CodeForge/ai/sessions/ (with globalState migration).
 */

import * as vscode from 'vscode';
import { randomUUID } from 'crypto';
import * as fs from 'fs/promises';
import * as path from 'path';
import { StableFacts, normalizeFacts } from '../agent/stableFacts';
import { normalizeGoal, type SessionGoal } from './sessionGoal';
import { ensureDir, ensureHomeLayout, sessionDir, sessionsDir, workspaceHash } from '../storage/paths';
import { getSessionWikiStore } from '../memory/sessionWiki';
import { salvageSessionProgress } from '../agent/projectStatus';
import { appendTranscript, removeTranscript, transcriptPath } from '../agent/transcriptLog';
import type { ProtocolEntry } from '../agent/protocolHistory';
import type { PrefixMessage, SessionPromptPrefix } from '../agent/sessionPrefix';
import {
	dataVersion,
	deleteSessionRows,
	importJsonSessions,
	insertMessage,
	insertProtocol,
	insertToolTrace,
	loadAllSessions,
	replaceSession,
} from '../storage/stateDb';

export type { ProtocolEntry };

export type SessionState = 'running' | 'completed' | 'failed' | 'paused' | 'cancelled';

/** Ask / Plan / Explore / Agent chip stored on one conversation. */
export type SessionChatMode = 'ask' | 'plan' | 'explore' | 'agent';

export function parseSessionChatMode(value: unknown): SessionChatMode | undefined {
	if (value === 'ask' || value === 'plan' || value === 'explore' || value === 'agent') return value;
	return undefined;
}

/** Stored mode when present; otherwise the new-chat default from settings. */
export function sessionChatMode(stored: unknown, fallback: SessionChatMode): SessionChatMode {
	return parseSessionChatMode(stored) ?? fallback;
}

export interface MessageTimings {
	promptTokens?: number;
	completionTokens?: number;
	durationMs?: number;
	tokensPerSecond?: number;
}

export interface SessionMessage {
	role: 'user' | 'assistant';
	content: string;
	timestamp: string;
	/** Model reasoning / chain-of-thought (assistant only). */
	reasoning?: string;
	/** Aggregated LLM timings for this reply (assistant only). */
	timings?: MessageTimings;
	/** Structured checkpoint hidden in the chat, still sent to the model. */
	checkpoint?: string;
	/** Attachment chips shown under the user bubble. */
	attachments?: Array<{ label: string; path?: string; kind: string }>;
	/** What the model saw for this user turn (attachment paths, pasted text) when it differs from content. */
	llmContent?: string;
}

export interface ToolTraceEntry {
	id: string;
	name: string;
	arguments: Record<string, unknown>;
	output: string;
	success: boolean;
	error?: string;
	durationMs: number;
	timestamp: string;
	/** Index of the user message this tool call belongs to (0-based among user turns). */
	turn?: number;
}

export interface SessionCheckpoint {
	id: string;
	reason: string;
	createdAt: string;
	messageCount: number;
	toolTraceCount: number;
	rollingSummary?: string;
	pendingToolCall?: {
		name: string;
		arguments: Record<string, unknown>;
	};
}

export interface ChatSession {
	id: string;
	title: string;
	task: string;
	state: SessionState;
	messages: SessionMessage[];
	toolTraces: ToolTraceEntry[];
	/** Assistant tool_calls and tool results, in the order the model saw them. */
	toolProtocol?: ProtocolEntry[];
	checkpoints: SessionCheckpoint[];
	rollingSummary?: string;
	stableFacts?: StableFacts;
	workspaceFolder?: string;
	createdAt: string;
	updatedAt: string;
	model?: string;
	serverName?: string;
	/** Chip for this conversation. Absent on sessions saved before per-session mode. */
	mode?: SessionChatMode;
	/** Frozen system + tool names for this mode and model. */
	promptPrefix?: SessionPromptPrefix;
	/** Prompt history without the system row, reused on the next turn. */
	promptHistory?: PrefixMessage[];
	/** Objective and next move from the latest structured summary. */
	tldr?: string;
	/** Goal kept until update_goal marks it done. */
	goal?: SessionGoal;
}

const STORAGE_KEY = 'codeforge.ai.sessions.v2';
const LEGACY_KEY = 'codeforge.ai.sessions.v1';
const ACTIVE_KEY = 'codeforge.ai.activeSessionId';
const ACTIVE_BY_WORKSPACE_KEY = 'codeforge.ai.activeSessionByWorkspace';
const MAX_SESSIONS = 100;
const INDEX_FILE = 'index.json';

export class SessionStore {
	private readonly _onDidChange = new vscode.EventEmitter<void>();
	readonly onDidChange = this._onDidChange.event;
	private cache: ChatSession[] | null = null;
	private ready: Promise<void>;
	private writeQueue: Promise<void> = Promise.resolve();
	private seenDataVersion = -1;
	private writing = false;

	constructor(private readonly context: vscode.ExtensionContext) {
		this.ready = this.bootstrap();
	}

	private async bootstrap(): Promise<void> {
		await ensureHomeLayout();
		await this.migrateFromGlobalState();
		await this.loadFromDisk();
	}

	private async ensureReady(): Promise<void> {
		await this.ready;
	}

	/** Resolves after the SQLite import so views can render the loaded sessions. */
	whenReady(): Promise<void> {
		return this.ready;
	}

	list(opts?: { workspaceOnly?: boolean }): ChatSession[] {
		this.reloadIfDbChanged();
		const workspace = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
		let sessions = [...(this.cache ?? [])].map(normalizeSession);
		if (opts?.workspaceOnly && workspace) {
			sessions = sessions.filter(
				s => !s.workspaceFolder || s.workspaceFolder === workspace
			);
		}
		return sessions.sort(
			(a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
		);
	}

	get(id: string): ChatSession | undefined {
		return this.list().find(s => s.id === id);
	}

	getActiveId(): string | undefined {
		const ws = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
		if (ws) {
			const map =
				this.context.globalState.get<Record<string, string>>(ACTIVE_BY_WORKSPACE_KEY) ?? {};
			const id = map[workspaceHash(ws)];
			if (id) return id;
		}
		return this.context.globalState.get<string>(ACTIVE_KEY);
	}

	async setActiveId(id: string | null): Promise<void> {
		const ws = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
		if (ws) {
			const map = {
				...(this.context.globalState.get<Record<string, string>>(ACTIVE_BY_WORKSPACE_KEY) ??
					{}),
			};
			const key = workspaceHash(ws);
			if (id) {
				map[key] = id;
			} else {
				delete map[key];
			}
			await this.context.globalState.update(ACTIVE_BY_WORKSPACE_KEY, map);
		}
		await this.context.globalState.update(ACTIVE_KEY, id ?? undefined);
	}

	latest(): ChatSession | undefined {
		return this.list({ workspaceOnly: true })[0] ?? this.list()[0];
	}

	async create(partial: {
		task: string;
		model?: string;
		serverName?: string;
		mode?: SessionChatMode;
	}): Promise<ChatSession> {
		await this.ensureReady();
		const now = new Date().toISOString();
		const session: ChatSession = {
			id: randomUUID(),
			title: truncate(partial.task, 80),
			task: partial.task,
			state: 'running',
			messages: [],
			toolTraces: [],
			toolProtocol: [],
			checkpoints: [],
			workspaceFolder: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
			createdAt: now,
			updatedAt: now,
			model: partial.model,
			serverName: partial.serverName,
			mode: parseSessionChatMode(partial.mode),
		};
		const all = this.list();
		all.unshift(session);
		const trimmed = all.slice(0, MAX_SESSIONS);
		this.cache = trimmed;
		await this.persistChanged(session.id, { rewriteIndex: true });
		await this.setActiveId(session.id);
		await getSessionWikiStore().ensure(session.id, partial.task);
		return session;
	}

	/** Opens `id` when it already exists; otherwise creates that id so a worker can resume the IDE session. */
	async ensureSession(
		id: string,
		partial: {
			task: string;
			model?: string;
			serverName?: string;
			mode?: SessionChatMode;
		}
	): Promise<ChatSession> {
		await this.ensureReady();
		const existing = this.get(id);
		if (existing) return existing;
		const now = new Date().toISOString();
		const session: ChatSession = {
			id,
			title: truncate(partial.task, 80),
			task: partial.task,
			state: 'running',
			messages: [],
			toolTraces: [],
			toolProtocol: [],
			checkpoints: [],
			workspaceFolder: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
			createdAt: now,
			updatedAt: now,
			model: partial.model,
			serverName: partial.serverName,
			mode: parseSessionChatMode(partial.mode),
		};
		const all = this.list();
		all.unshift(session);
		this.cache = all.slice(0, MAX_SESSIONS);
		await this.persistChanged(session.id, { rewriteIndex: true });
		await this.setActiveId(session.id);
		await getSessionWikiStore().ensure(session.id, partial.task);
		return session;
	}

	async appendMessage(
		id: string,
		role: 'user' | 'assistant',
		content: string,
		extra?: {
			reasoning?: string;
			timings?: MessageTimings;
			checkpoint?: string;
			attachments?: SessionMessage['attachments'];
			llmContent?: string;
		}
	): Promise<ChatSession | undefined> {
		await this.ensureReady();
		const all = this.list();
		const idx = all.findIndex(s => s.id === id);
		if (idx < 0) return undefined;
		const session = all[idx];
		const message: SessionMessage = {
			role,
			content,
			timestamp: new Date().toISOString(),
		};
		if (extra?.reasoning) message.reasoning = extra.reasoning;
		if (extra?.timings) message.timings = extra.timings;
		if (extra?.checkpoint) message.checkpoint = extra.checkpoint;
		if (extra?.attachments?.length) message.attachments = extra.attachments;
		if (extra?.llmContent && extra.llmContent !== content) message.llmContent = extra.llmContent;
		session.messages.push(message);
		session.updatedAt = new Date().toISOString();
		if (role === 'user' && session.messages.filter(m => m.role === 'user').length === 1) {
			session.title = truncate(content, 80);
			session.task = content;
		}
		all.splice(idx, 1);
		all.unshift(session);
		this.cache = all;
		await this.persistChanged(session.id, { rewriteIndex: true, incremental: 'message' });
		return session;
	}

	async replaceLastAssistantMessage(id: string, content: string): Promise<ChatSession | undefined> {
		await this.ensureReady();
		const all = this.list();
		const idx = all.findIndex(s => s.id === id);
		if (idx < 0) return undefined;
		const session = all[idx];
		const last = session.messages[session.messages.length - 1];
		if (last?.role === 'assistant') {
			last.content = content;
			session.updatedAt = new Date().toISOString();
			await this.persistChanged(session.id, { rewriteIndex: true, incremental: 'message' });
			return session;
		}
		return this.appendMessage(id, 'assistant', content);
	}

	async updateMode(id: string, mode: SessionChatMode): Promise<ChatSession | undefined> {
		await this.ensureReady();
		const next = parseSessionChatMode(mode);
		if (!next) return this.get(id);
		const all = this.list();
		const session = all.find(s => s.id === id);
		if (!session) return undefined;
		if (session.mode === next) return session;
		session.mode = next;
		session.updatedAt = new Date().toISOString();
		this.cache = all;
		await this.persistChanged(session.id, { rewriteIndex: true });
		return session;
	}

	async updateSessionTitle(id: string, title: string): Promise<ChatSession | undefined> {
		await this.ensureReady();
		const all = this.list();
		const session = all.find(s => s.id === id);
		if (!session) return undefined;
		const next = title.replace(/\s+/g, ' ').trim();
		if (!next) return session;
		session.title = truncate(next, 80);
		session.updatedAt = new Date().toISOString();
		this.cache = all;
		await this.persistChanged(session.id, { rewriteIndex: true });
		return session;
	}

	async setGoal(id: string, text: string): Promise<ChatSession | undefined> {
		await this.ensureReady();
		const all = this.list();
		const session = all.find(s => s.id === id);
		if (!session) return undefined;
		const goal = normalizeGoal({ text, status: 'open' });
		if (!goal) return session;
		session.goal = goal;
		session.updatedAt = new Date().toISOString();
		this.cache = all;
		await this.persistChanged(session.id, { rewriteIndex: true });
		return session;
	}

	async completeGoal(id: string): Promise<ChatSession | undefined> {
		return this.setGoalStatus(id, 'done');
	}

	async blockGoal(id: string): Promise<ChatSession | undefined> {
		return this.setGoalStatus(id, 'blocked');
	}

	private async setGoalStatus(
		id: string,
		status: 'done' | 'blocked'
	): Promise<ChatSession | undefined> {
		await this.ensureReady();
		const all = this.list();
		const session = all.find(s => s.id === id);
		if (!session?.goal) return session;
		session.goal = { ...session.goal, status };
		session.updatedAt = new Date().toISOString();
		this.cache = all;
		await this.persistChanged(session.id, { rewriteIndex: true });
		return session;
	}

	/**
	 * Clone a session up to (and including) `messageIndex` into a new session.
	 * Does not mutate the source. Used by Branch → new tab.
	 */
	async forkFrom(sourceId: string, messageIndex: number): Promise<ChatSession | undefined> {
		await this.ensureReady();
		const source = this.get(sourceId);
		if (!source) return undefined;
		if (
			!Number.isFinite(messageIndex) ||
			messageIndex < 0 ||
			messageIndex >= source.messages.length
		) {
			return undefined;
		}

		const messages = source.messages
			.slice(0, messageIndex + 1)
			.map(m => ({ ...m, timings: m.timings ? { ...m.timings } : undefined }));
		const userTurns = messages.filter(m => m.role === 'user').length;
		const toolTraces = (source.toolTraces ?? [])
			.filter(t => t.turn === undefined || t.turn < userTurns)
			.map(t => ({ ...t, id: randomUUID() }));
		const toolProtocol = (source.toolProtocol ?? [])
			.filter(entry => entry.turn < userTurns)
			.map(entry => ({
				...entry,
				toolCalls: entry.toolCalls?.map(call => ({ ...call, function: { ...call.function } })),
			}));

		const lastUser = [...messages].reverse().find(m => m.role === 'user');
		const now = new Date().toISOString();
		const session: ChatSession = {
			id: randomUUID(),
			title: truncate(`Branch: ${source.title}`, 80),
			task: lastUser?.content ?? source.task,
			state: 'completed',
			messages,
			toolTraces,
			toolProtocol,
			checkpoints: [],
			rollingSummary: source.rollingSummary,
			stableFacts: source.stableFacts ? normalizeFacts(source.stableFacts) : undefined,
			promptPrefix: source.promptPrefix,
			promptHistory: source.promptHistory,
			workspaceFolder: source.workspaceFolder,
			createdAt: now,
			updatedAt: now,
			model: source.model,
			serverName: source.serverName,
			mode: source.mode,
		};

		const all = this.list();
		all.unshift(session);
		this.cache = all.slice(0, MAX_SESSIONS);
		await this.persistChanged(session.id, { rewriteIndex: true });
		await this.setActiveId(session.id);
		await getSessionWikiStore().ensure(session.id, session.task);
		if (session.workspaceFolder) {
			await appendTranscript(session.workspaceFolder, session.id, {
				type: 'forked_from',
				path: transcriptPath(session.workspaceFolder, sourceId),
				at: now,
			});
		}
		return session;
	}

	async appendToolTrace(
		id: string,
		entry: Omit<ToolTraceEntry, 'id' | 'timestamp'> & { id?: string }
	): Promise<void> {
		await this.ensureReady();
		const all = this.list();
		const session = all.find(s => s.id === id);
		if (!session) return;
		session.toolTraces.push({
			...entry,
			id: entry.id || randomUUID(),
			timestamp: new Date().toISOString(),
		});
		session.updatedAt = new Date().toISOString();
		this.cache = all;
		await this.persistChanged(id, { incremental: 'trace' });
	}

	async appendProtocol(id: string, entry: ProtocolEntry): Promise<void> {
		await this.ensureReady();
		const all = this.list();
		const session = all.find(s => s.id === id);
		if (!session) return;
		session.toolProtocol = session.toolProtocol ?? [];
		session.toolProtocol.push(entry);
		session.updatedAt = new Date().toISOString();
		this.cache = all;
		await this.persistChanged(id, { incremental: 'protocol' });
	}

	async createCheckpoint(
		id: string,
		reason: string,
		pendingToolCall?: SessionCheckpoint['pendingToolCall'],
		opts?: { pause?: boolean }
	): Promise<SessionCheckpoint | undefined> {
		await this.ensureReady();
		const all = this.list();
		const session = all.find(s => s.id === id);
		if (!session) return undefined;
		const checkpoint: SessionCheckpoint = {
			id: randomUUID(),
			reason,
			createdAt: new Date().toISOString(),
			messageCount: session.messages.length,
			toolTraceCount: session.toolTraces.length,
			rollingSummary: session.rollingSummary,
			pendingToolCall,
		};
		session.checkpoints.push(checkpoint);
		if (opts?.pause !== false && !reason.startsWith('approval:')) {
			session.state = 'paused';
		} else if (opts?.pause === true) {
			session.state = 'paused';
		}
		session.updatedAt = new Date().toISOString();
		this.cache = all;
		await this.persistChanged(id);
		return checkpoint;
	}

	async setPromptPrefix(id: string, prefix: SessionPromptPrefix): Promise<void> {
		await this.ensureReady();
		const all = this.list();
		const session = all.find(s => s.id === id);
		if (!session) return;
		session.promptPrefix = prefix;
		session.updatedAt = new Date().toISOString();
		this.cache = all;
		await this.persistChanged(id);
	}

	async setPromptHistory(id: string, history: PrefixMessage[]): Promise<void> {
		await this.ensureReady();
		const all = this.list();
		const session = all.find(s => s.id === id);
		if (!session) return;
		session.promptHistory = history;
		session.updatedAt = new Date().toISOString();
		this.cache = all;
		await this.persistChanged(id);
	}

	async setRollingSummary(id: string, summary: string): Promise<void> {
		await this.ensureReady();
		const all = this.list();
		const session = all.find(s => s.id === id);
		if (!session) return;
		session.rollingSummary = summary;
		session.updatedAt = new Date().toISOString();
		this.cache = all;
		await this.persistChanged(id);
	}

	async setStableFacts(id: string, facts: StableFacts): Promise<void> {
		await this.ensureReady();
		const all = this.list();
		const session = all.find(s => s.id === id);
		if (!session) return;
		session.stableFacts = normalizeFacts(facts);
		session.updatedAt = new Date().toISOString();
		this.cache = all;
		await this.persistChanged(id);
		await getSessionWikiStore().setStableFacts(id, session.stableFacts);
	}

	async updateState(id: string, state: SessionState): Promise<void> {
		await this.ensureReady();
		const all = this.list();
		const session = all.find(s => s.id === id);
		if (!session) return;
		session.state = state;
		session.updatedAt = new Date().toISOString();
		this.cache = all;
		await this.persistChanged(id);
	}

	/**
	 * Drop messages from `messageIndex` onward and tool traces for turns at/after
	 * the user-turn count at that index. Used by Restore checkpoint.
	 */
	async truncateFrom(id: string, messageIndex: number): Promise<ChatSession | undefined> {
		await this.ensureReady();
		const all = this.list();
		const idx = all.findIndex(s => s.id === id);
		if (idx < 0) return undefined;
		const session = all[idx];
		if (messageIndex < 0 || messageIndex >= session.messages.length) return session;
		const kept = session.messages.slice(0, messageIndex);
		const userTurnsKept = kept.filter(m => m.role === 'user').length;
		session.messages = kept;
		session.toolTraces = (session.toolTraces ?? []).filter(
			t => t.turn === undefined || t.turn < userTurnsKept
		);
		session.toolProtocol = (session.toolProtocol ?? []).filter(entry => entry.turn < userTurnsKept);
		session.updatedAt = new Date().toISOString();
		all.splice(idx, 1);
		all.unshift(session);
		this.cache = all;
		await this.persistChanged(session.id, { rewriteIndex: true });
		await appendTranscript(session.workspaceFolder, session.id, {
			type: 'rewind',
			toMessageIndex: messageIndex,
			at: session.updatedAt,
		});
		return session;
	}

	async remove(id: string): Promise<void> {
		await this.ensureReady();
		const session = this.list().find(s => s.id === id);
		await this.keepProjectProgress(session);
		await removeTranscript(session?.workspaceFolder, id);
		deleteSessionRows(id);
		this.cache = this.list().filter(s => s.id !== id);
		await this.persistChanged(undefined, { rewriteIndex: true });
		try {
			await fs.rm(sessionDir(id), { recursive: true, force: true });
		} catch {
			/* ignore */
		}
		if (this.getActiveId() === id) {
			await this.setActiveId(null);
		}
	}

	async clear(): Promise<void> {
		await this.ensureReady();
		const sessions = this.list();
		for (const session of sessions) {
			await this.keepProjectProgress(session);
			await removeTranscript(session.workspaceFolder, session.id);
			deleteSessionRows(session.id);
		}
		this.cache = [];
		await this.persistChanged(undefined, { rewriteIndex: true });
		await this.setActiveId(null);
		for (const session of sessions) {
			try {
				await fs.rm(sessionDir(session.id), { recursive: true, force: true });
			} catch {
				/* ignore */
			}
		}
	}

	/** Chat is disposable. The stop point stays in the workspace memory file. */
	private async keepProjectProgress(session: ChatSession | undefined): Promise<void> {
		if (!session?.workspaceFolder) return;
		let plan = '';
		let blockers = '';
		try {
			const wiki = await getSessionWikiStore().load(session.id);
			plan = wiki.workingMemory.plan.join('; ');
			blockers = wiki.workingMemory.blockers.join('; ');
		} catch {
			/* session wiki is optional */
		}
		const lastAssistant = [...session.messages].reverse().find(m => m.role === 'assistant' && m.content.trim());
		await salvageSessionProgress({
			workspaceFolder: session.workspaceFolder,
			task: session.task,
			rollingSummary: session.rollingSummary,
			lastAssistant: lastAssistant?.content,
			plan,
			blockers,
		});
	}

	async exportSession(id: string): Promise<string | undefined> {
		await this.ensureReady();
		const session = this.get(id);
		if (!session) return undefined;
		const uri = await vscode.window.showSaveDialog({
			defaultUri: vscode.Uri.file(`CodeForge-session-${id.slice(0, 8)}.json`),
			filters: { JSON: ['json'] },
		});
		if (!uri) return undefined;
		await fs.writeFile(uri.fsPath, JSON.stringify(session, null, 2), 'utf8');
		return uri.fsPath;
	}

	async importSession(filePath: string): Promise<ChatSession | undefined> {
		await this.ensureReady();
		const raw = await fs.readFile(filePath, 'utf8');
		const parsed = normalizeSession(JSON.parse(raw) as ChatSession);
		parsed.id = randomUUID();
		parsed.updatedAt = new Date().toISOString();
		parsed.workspaceFolder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
		const all = this.list();
		all.unshift(parsed);
		this.cache = all.slice(0, MAX_SESSIONS);
		await this.persistChanged(parsed.id, { rewriteIndex: true });
		await this.setActiveId(parsed.id);
		return parsed;
	}

	private async migrateFromGlobalState(): Promise<void> {
		const indexPath = path.join(sessionsDir(), INDEX_FILE);
		try {
			await fs.access(indexPath);
			return; // disk already has data
		} catch {
			/* migrate */
		}
		let legacy = this.context.globalState.get<ChatSession[]>(STORAGE_KEY);
		if (!legacy?.length) {
			const v1 = this.context.globalState.get<Array<Partial<ChatSession>>>(LEGACY_KEY);
			if (v1?.length) {
				legacy = v1.map(s => normalizeSession(s as ChatSession));
			}
		}
		if (legacy?.length) {
			this.cache = legacy.map(normalizeSession);
			await this.persistAllSessions(this.cache);
			await this.context.globalState.update(STORAGE_KEY, undefined);
			await this.context.globalState.update(LEGACY_KEY, undefined);
		}
	}

	private async loadFromDisk(): Promise<void> {
		try {
			await importJsonSessions();
			this.cache = loadAllSessions().map(normalizeSession);
			this.seenDataVersion = dataVersion();
			this._onDidChange.fire();
		} catch (err) {
			this.cache = this.cache ?? [];
			throw err;
		}
	}

	/** Another window wrote the database. Skip while this process is mid-write. */
	private reloadIfDbChanged(): void {
		if (this.writing || !this.cache) return;
		let version = this.seenDataVersion;
		try {
			version = dataVersion();
		} catch {
			return;
		}
		if (version === this.seenDataVersion) return;
		try {
			this.cache = loadAllSessions().map(normalizeSession);
			this.seenDataVersion = version;
		} catch {
			/* keep the cache we already have */
		}
	}

	private enqueueWrite(task: () => Promise<void>): Promise<void> {
		const run = this.writeQueue.then(task, task);
		this.writeQueue = run.catch(() => {});
		return run;
	}

	private async atomicWrite(filePath: string, body: string): Promise<void> {
		const dir = path.dirname(filePath);
		await ensureDir(dir);
		const tmp = path.join(dir, `${path.basename(filePath)}.${randomUUID()}.tmp`);
		await fs.writeFile(tmp, body, 'utf8');
		await fs.rename(tmp, filePath);
	}

	private async writeSessionToDisk(session: ChatSession): Promise<void> {
		await ensureDir(sessionDir(session.id));
		const file = path.join(sessionDir(session.id), 'session.json');
		await this.atomicWrite(file, JSON.stringify(normalizeSession(session), null, 2));
	}

	private async writeIndexToDisk(): Promise<void> {
		const ids = (this.cache ?? []).slice(0, MAX_SESSIONS).map(s => s.id);
		await this.atomicWrite(path.join(sessionsDir(), INDEX_FILE), JSON.stringify(ids, null, 2));
	}

	/** Write one session (and optionally refresh index.json). */
	private async persistChanged(
		sessionId: string | undefined,
		opts?: { rewriteIndex?: boolean; incremental?: 'message' | 'trace' | 'protocol' }
	): Promise<void> {
		await this.enqueueWrite(async () => {
			await ensureDir(sessionsDir());
			this.writing = true;
			try {
				if (sessionId) {
					const session = (this.cache ?? []).find(s => s.id === sessionId);
					if (session) {
						if (opts?.incremental === 'message') {
							const message = session.messages[session.messages.length - 1];
							if (message) insertMessage(session, message);
						} else if (opts?.incremental === 'trace') {
							const trace = session.toolTraces[session.toolTraces.length - 1];
							if (trace) insertToolTrace(session, trace);
						} else if (opts?.incremental === 'protocol') {
							const entry = session.toolProtocol?.[session.toolProtocol.length - 1];
							if (entry) insertProtocol(session, entry);
						} else {
							replaceSession(session);
						}
					}
				}
				if (opts?.rewriteIndex) {
					await this.writeIndexToDisk();
				}
				this.seenDataVersion = dataVersion();
				this._onDidChange.fire();
			} finally {
				this.writing = false;
			}
		});
	}

	/** Migration / full rewrite — every session file + index. */
	private async persistAllSessions(sessions: ChatSession[]): Promise<void> {
		this.cache = sessions;
		await this.enqueueWrite(async () => {
			await ensureDir(sessionsDir());
			this.writing = true;
			try {
				for (const session of sessions.slice(0, MAX_SESSIONS)) {
					replaceSession(session);
				}
				await this.writeIndexToDisk();
				this.seenDataVersion = dataVersion();
				this._onDidChange.fire();
			} finally {
				this.writing = false;
			}
		});
	}
}

function normalizeSession(s: ChatSession): ChatSession {
	return {
		...s,
		toolTraces: s.toolTraces ?? [],
		toolProtocol: s.toolProtocol ?? [],
		checkpoints: s.checkpoints ?? [],
		messages: s.messages ?? [],
		stableFacts: s.stableFacts ? normalizeFacts(s.stableFacts) : undefined,
		goal: normalizeGoal(s.goal),
		mode: parseSessionChatMode(s.mode),
		promptPrefix: s.promptPrefix,
		promptHistory: s.promptHistory,
	};
}

function truncate(text: string, max: number): string {
	const oneLine = text.replace(/\s+/g, ' ').trim();
	return oneLine.length <= max ? oneLine : oneLine.slice(0, max - 1) + '…';
}

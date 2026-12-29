/**
 * CodeForge AI - Chat View (Cursor-like right sidebar)
 *
 * Layout target: Explorer left · Editor center · AI Agent right
 */

import * as vscode from 'vscode';
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { VSCodeAIBridge } from '../bridge/vscodeBridge';
import { AiSettingsStore } from '../settings/aiSettingsStore';
import { readAiPref } from '../settings/agentPrefs';
import { readBusySend } from '../agent/busySend';
import { cancelledMessageForSession } from '../sessions/cancelTrace';
import { foldLegacySteerMessages, remapLegacyTurns, storedIndexForVisibleMessage } from '../sessions/legacySteer';
import { runAgentWithTools, AgentActivityEvent, type AgentLoopOptions } from '../agent/agentLoop';
import {
	compactionActivityLabel,
	isHarnessActivity,
	isProtocolNoiseLabel,
	phaseActivityId,
	shortenLiveStatusLabel,
} from '../agent/activityUi';
import { stripOperationalFooter } from './assistantContent';
import { SteeringQueue } from '../agent/steeringQueue';
import {
	cachedLlamaSlots,
	effectiveContextBudget,
	llamaSlotsProbed,
	refreshLlamaSlots,
} from '../agent/llamaSlots';
import { runOrchestrated } from '../agent/orchestratorRun';
import { runReviewPipeline } from '../agent/reviewPipeline';
import {
	anyVisionModelAvailable,
	modelLikelySupportsVision,
	resolveReachableVisionRoute,
	visionModelsForServer,
} from '../agent/visionRouting';
import {
	SessionStore,
	sessionChatMode,
	type ChatSession,
	type MessageTimings,
	type SessionMessage,
} from '../sessions/sessionStore';
import { searchSessions, stateDbEnabled } from '../storage/stateDb';
import { handoffSessionToWorker, runThreadWorker } from '../worker/handoff';
import { workerOwnsSession } from '../worker/workerRecord';
import {
	confirmPlan,
	createThreadWorktree,
	finishConfirmedPlan,
	proposeThreads,
	readProjectPlan,
	startConfirmedThreads,
	writeProjectPlan,
	type ProjectPlan,
} from '../projects/coordinator';
import { splitStructuredSummary, stripCheckpointForChat } from '../agent/structuredCompaction';
import { getApprovalPolicy, PermissionLevel } from '../policy/approvalPolicy';
import { ensureWorkspaceIndex, getIndexedCount } from '../intelligence/workspaceIndex';
import { onWorkspaceIndexReady } from '../intelligence/indexWatcher';
import {
	PendingAttachment,
	attachmentFromBlob,
	attachmentFromHttpUrl,
	attachmentsFromUris,
	composeUserTurn,
	isHttpUrl,
	mergeAttachments,
	parseDroppedUriList,
} from './attachments';
import {
	folderFileCap,
	mentionIsInstructionOnly,
	type MentionKind,
} from './mentions';
import {
	formatNoteForContext,
	getNote,
	listNotes,
	slugify,
} from '../memory/notepad';
import {
	SLASH_COMMANDS,
	formatSlashHelp,
	parseSlashInput,
	getSlashCommand,
} from './slashCommands';
import { parseLoopArgs } from '../agent/chatLoop';
import { runLiteralShell } from '../agent/literalShell';
import {
	agentsMdExists,
	generateAgentsMd,
	loadAgentsMdForPrompt,
} from '../agent/projectInstructions';
import {
	contextSizeChoices,
	formatContextK,
	loadModelProfile,
	parseReasoningEffort,
	reasoningEffortChoices,
	reasoningEffortLabel,
	resolveContractClass,
	saveModelProfile,
} from '../agent/modelProfile';
import {
	createProtocolAggregator,
	flushRunTelemetry,
	type ProtocolAggregator,
} from '../agent/protocolTelemetry';
import {
	getEditJournal,
	OriginalContentProvider,
	absFromRel,
	type JournalSummary,
} from '../agent/editJournal';

import { randomBytes } from 'crypto';
import { AsyncLocalStorage } from 'async_hooks';
import { getChatViewHtml } from './chatViewHtml';
import {
	setAskUserHost,
	type AskUserAnswer,
	type AskUserPromptResult,
	type AskUserRequest,
} from '../system/askUserPrompt';
import { admitChatRun, parallelRunLimit, tabSwitchAllowed } from '../agent/chatRuns';
import { releasePathLeases, setLeaseOwnerTitle } from '../agent/pathLease';
import type { ExternalChatHandle, ExternalChatSession } from '../api';
import {
	CONTINUE_TURN_PROMPT,
	type AgentsTurnResult,
	type LoopExit,
	type TurnObserver,
	type TurnOutcome,
} from './turnContract';

const OPEN_TABS_KEY = 'codeforge.ai.openSessionIds';

type AgentMode = 'ask' | 'plan' | 'explore' | 'agent';
type Permissions = PermissionLevel;

export type { ExternalChatHandle, ExternalChatSession };

interface TimelineItem {
	id: string;
	kind: AgentActivityEvent['kind'] | 'steer';
	label: string;
	detail?: string;
	tool?: string;
	success?: boolean;
	toolCallId?: string;
	toolStatus?: 'running' | 'ok' | 'failed';
	/** Basename / pattern / command token (UI only — not sent to the model). */
	target?: string;
	/** Workspace-relative path for openPath (UI only). */
	path?: string;
	/** Human sentence on a shell card (UI only). */
	description?: string;
	/** Thought duration in milliseconds (UI only). */
	durationMs?: number;
	/** Harness bookkeeping: shown in the turn's closed harness group (UI only). */
	harness?: boolean;
	/** Must be seen: never hidden as noise and never folded (UI only). */
	attention?: boolean;
	/** User-turn index (0-based). */
	turn?: number;
	ts: number;
}

interface ChatMessage {
	role: 'user' | 'assistant';
	content: string;
	status?: string;
	timestamp: Date;
	reasoning?: string;
	timings?: MessageTimings;
	model?: string;
	/** Live wait label shown while status === 'pending' (Cursor-style Thinking…). */
	liveStatus?: string;
	/** Show Continue when the tool loop hit the step budget. */
	continueAvailable?: boolean;
	/** Structured summary, rendered collapsed. The full text stays in content. */
	checkpoint?: string;
	/** Attachment chips under the user bubble. */
	attachments?: SessionMessage['attachments'];
	/** What the model saw for this user turn; the bubble shows content. */
	llmContent?: string;
}

interface WebviewMessage {
	type: string;
	text?: unknown;
	mode?: unknown;
	level?: unknown;
	action?: unknown;
	uriList?: unknown;
	blobs?: unknown;
	url?: unknown;
	path?: unknown;
	id?: unknown;
	kind?: unknown;
	label?: unknown;
	insert?: unknown;
	messageIndex?: unknown;
	code?: unknown;
	fromRunButton?: unknown;
	question?: unknown;
	options?: unknown;
	multiple?: unknown;
	allowFreeText?: unknown;
	selected?: unknown;
	dismissed?: unknown;
	effort?: unknown;
	tokens?: unknown;
	serverId?: unknown;
	model?: unknown;
}

interface ChatRun {
	sessionId: string | null;
	/** Viewed session id when this run started. A later session id updates the tab only if it still matches. */
	anchorViewed: string | null;
	messages: ChatMessage[];
	timeline: TimelineItem[];
	cancelled: boolean;
	abort?: AbortController;
	running: boolean;
	queue: SteeringQueue;
	interruptAfterCancel?: { text: string; mode?: AgentMode };
	/** Aborts only the in-flight model request so a steer can enter this turn. */
	steerAbort?: AbortController;
	currentTurn: number;
	lastLoopExit: LoopExit | undefined;
	turnObserver: TurnObserver | undefined;
	turnSettled: ((outcome: TurnOutcome) => void) | undefined;
	runKind?: 'cards' | 'plan-run' | 'review';
	lastStreamPaint: number;
	liveStatusBase: string;
	lastStepAt: number;
	stallTimer: ReturnType<typeof setInterval> | undefined;
	protocolAgg: ProtocolAggregator | undefined;
	protocolMeta: { serverId: string; model: string; startedAt: number } | undefined;
	protocolThrash: { exploreCalls: number; exploreQueryRepeats: number; exploreCapHits: number };
	turnReasoning: string;
	turnTimings: MessageTimings | undefined;
	toolBridge?: VSCodeAIBridge;
	/** Chip chosen before the first message creates a session. */
	draftMode?: AgentMode;
}

export class ChatViewProvider implements vscode.WebviewViewProvider {
	private _view?: vscode.WebviewView;
	private _extensionUri: vscode.Uri;
	/** Per session, plus one draft run under the empty key before the first message creates a session. */
	private _runs = new Map<string, ChatRun>();
	private _runScope = new AsyncLocalStorage<ChatRun>();
	private _viewedSessionId: string | null = null;
	/** Last workspace root the chat UI was bound to (rebind on Add Folder / root change). */
	private _boundWorkspaceRoot: string | null | undefined = undefined;
	private _slotQueue: Array<{ run: ChatRun; text: string; mode?: AgentMode }> = [];
	private _bridge: VSCodeAIBridge;
	private _store: AiSettingsStore;
	private _sessions: SessionStore;
	private _external?: {
		session: ExternalChatSession;
		messages: Array<{ role: 'user' | 'assistant'; content: string; status?: string }>;
		timeline: Array<{
			id: string;
			kind: 'tool' | 'thought' | 'checkpoint';
			label: string;
			detail?: string;
			tool?: string;
			toolStatus?: 'running' | 'ok' | 'failed';
			turn?: number;
		}>;
		running: boolean;
	};
	/** Last 10 editors the user focused, workspace-relative. */
	private _recentFiles: string[] = [];
	private _loopTimer?: ReturnType<typeof setInterval>;
	private _loopPrompt?: string;
	private _mode: AgentMode = 'agent';
	private _permissions: Permissions = 'default';
	private _contextBadge = { indexed: 0, inContext: 0 };
	private _contextUsage: {
		used: number;
		limit: number;
		cacheKnown?: boolean;
		cachedTokens?: number;
		cacheWriteTokens?: number;
	} | null = null;
	private _editSummary: JournalSummary | null = null;
	private _notepadNotes: Array<{ id: string; title: string; slug: string }> = [];
	private _weakHarness = false;
	private _pendingAttachments: PendingAttachment[] = [];
	/** Turn instructions from @codebase / @web (not attachments). */
	private _mentionInstructions: string[] = [];
	private _pendingImages: Array<{ mime: string; dataUrl: string; label?: string }> = [];
	private _hasAgentsMd = false;
	private _openSessionIds: string[] = [];
	private _pythonProc: ChildProcessWithoutNullStreams | undefined;
	private _context?: vscode.ExtensionContext;
	private _pendingAsk?: {
		request: AskUserRequest;
		resolve: (result: AskUserPromptResult) => void;
	};

	private runKey(id: string | null): string {
		return id ?? '';
	}

	private createRun(sessionId: string | null): ChatRun {
		return {
			sessionId,
			anchorViewed: sessionId,
			messages: [],
			timeline: [],
			cancelled: false,
			running: false,
			queue: new SteeringQueue(),
			currentTurn: 0,
			lastLoopExit: undefined,
			turnObserver: undefined,
			turnSettled: undefined,
			lastStreamPaint: 0,
			liveStatusBase: '',
			lastStepAt: 0,
			stallTimer: undefined,
			protocolAgg: undefined,
			protocolMeta: undefined,
			protocolThrash: { exploreCalls: 0, exploreQueryRepeats: 0, exploreCapHits: 0 },
			turnReasoning: '',
			turnTimings: undefined,
		};
	}

	private ensureRun(sessionId: string | null): ChatRun {
		const key = this.runKey(sessionId);
		let run = this._runs.get(key);
		if (!run) {
			run = this.createRun(sessionId);
			this._runs.set(key, run);
		}
		return run;
	}

	private rekey(run: ChatRun, sessionId: string | null): void {
		this._runs.delete(this.runKey(run.sessionId));
		run.sessionId = sessionId;
		this._runs.set(this.runKey(sessionId), run);
	}

	/** The tab on screen. A bound run does not follow a tab switch. */
	private openRun(): ChatRun {
		return this.ensureRun(this._viewedSessionId);
	}

	/** The run whose turn is on this async stack, or the open tab. */
	private activeRun(): ChatRun {
		return this._runScope.getStore() ?? this.openRun();
	}

	/** Background turns must not repaint the tab the user is looking at. */
	private paintsHere(): boolean {
		const bound = this._runScope.getStore();
		return !bound || bound === this.openRun();
	}

	private parallelLimit(): number {
		const { server, model } = this._store.getActiveSelection();
		const probed = server && model ? cachedLlamaSlots(server.id, model)?.parallel : undefined;
		const configured = readAiPref<number>('maxParallelRuns', 1);
		return parallelRunLimit(probed, configured);
	}

	private runningCount(): number {
		let count = 0;
		for (const run of this._runs.values()) {
			if (run.running) count++;
		}
		return count;
	}

	private anyRunning(): boolean {
		for (const run of this._runs.values()) {
			if (run.running) return true;
		}
		return false;
	}

	private get _currentSessionId(): string | null {
		const bound = this._runScope.getStore();
		return bound ? bound.sessionId : this._viewedSessionId;
	}

	private set _currentSessionId(sessionId: string | null) {
		const bound = this._runScope.getStore();
		if (bound) {
			this.rekey(bound, sessionId);
			if (this._viewedSessionId === bound.anchorViewed) {
				this._viewedSessionId = sessionId;
				bound.anchorViewed = sessionId;
			}
			return;
		}
		this._viewedSessionId = sessionId;
	}

	private get _messages(): ChatMessage[] {
		return this.activeRun().messages;
	}
	private set _messages(value: ChatMessage[]) {
		this.activeRun().messages = value;
	}
	private get _timeline(): TimelineItem[] {
		return this.activeRun().timeline;
	}
	private set _timeline(value: TimelineItem[]) {
		this.activeRun().timeline = value;
	}
	private get _cancelled(): boolean {
		return this.activeRun().cancelled;
	}
	private set _cancelled(value: boolean) {
		this.activeRun().cancelled = value;
	}
	private get _abort(): AbortController | undefined {
		return this.activeRun().abort;
	}
	private set _abort(value: AbortController | undefined) {
		this.activeRun().abort = value;
	}
	private get _running(): boolean {
		return this.activeRun().running;
	}
	private set _running(value: boolean) {
		this.activeRun().running = value;
	}
	private get _queue(): SteeringQueue {
		return this.activeRun().queue;
	}
	private get _currentTurn(): number {
		return this.activeRun().currentTurn;
	}
	private set _currentTurn(value: number) {
		this.activeRun().currentTurn = value;
	}
	private get _lastLoopExit(): LoopExit | undefined {
		return this.activeRun().lastLoopExit;
	}
	private set _lastLoopExit(value: LoopExit | undefined) {
		this.activeRun().lastLoopExit = value;
	}
	private get _turnObserver(): TurnObserver | undefined {
		return this.activeRun().turnObserver;
	}
	private set _turnObserver(value: TurnObserver | undefined) {
		this.activeRun().turnObserver = value;
	}
	private get _turnSettled(): ((outcome: TurnOutcome) => void) | undefined {
		return this.activeRun().turnSettled;
	}
	private set _turnSettled(value: ((outcome: TurnOutcome) => void) | undefined) {
		this.activeRun().turnSettled = value;
	}
	private get _runKind(): 'cards' | 'plan-run' | 'review' | undefined {
		return this.activeRun().runKind;
	}
	private set _runKind(value: 'cards' | 'plan-run' | 'review' | undefined) {
		this.activeRun().runKind = value;
	}
	private get _lastStreamPaint(): number {
		return this.activeRun().lastStreamPaint;
	}
	private set _lastStreamPaint(value: number) {
		this.activeRun().lastStreamPaint = value;
	}
	private get _liveStatusBase(): string {
		return this.activeRun().liveStatusBase;
	}
	private set _liveStatusBase(value: string) {
		this.activeRun().liveStatusBase = value;
	}
	private get _lastStepAt(): number {
		return this.activeRun().lastStepAt;
	}
	private set _lastStepAt(value: number) {
		this.activeRun().lastStepAt = value;
	}
	private get _stallTimer(): ReturnType<typeof setInterval> | undefined {
		return this.activeRun().stallTimer;
	}
	private set _stallTimer(value: ReturnType<typeof setInterval> | undefined) {
		this.activeRun().stallTimer = value;
	}
	private get _protocolAgg(): ProtocolAggregator | undefined {
		return this.activeRun().protocolAgg;
	}
	private set _protocolAgg(value: ProtocolAggregator | undefined) {
		this.activeRun().protocolAgg = value;
	}
	private get _protocolMeta(): ChatRun['protocolMeta'] {
		return this.activeRun().protocolMeta;
	}
	private set _protocolMeta(value: ChatRun['protocolMeta']) {
		this.activeRun().protocolMeta = value;
	}
	private get _protocolThrash(): ChatRun['protocolThrash'] {
		return this.activeRun().protocolThrash;
	}
	private set _protocolThrash(value: ChatRun['protocolThrash']) {
		this.activeRun().protocolThrash = value;
	}
	private get _turnReasoning(): string {
		return this.activeRun().turnReasoning;
	}
	private set _turnReasoning(value: string) {
		this.activeRun().turnReasoning = value;
	}
	private get _turnTimings(): MessageTimings | undefined {
		return this.activeRun().turnTimings;
	}
	private set _turnTimings(value: MessageTimings | undefined) {
		this.activeRun().turnTimings = value;
	}

	/** Shows an external session in the chat (e.g. ticket mirror from a Studio vertical). */
	attachExternal(session: ExternalChatSession): ExternalChatHandle {
		const previous = this._external;
		const state: NonNullable<typeof this._external> = {
			session,
			messages: [],
			timeline: [],
			running: false,
		};
		this._external = state;
		if (previous && previous.session !== session) previous.session.onDetach?.();
		void vscode.commands.executeCommand('codeforge.focusChat');
		if (this._view) this._view.title = session.title || 'Agent';
		const isCurrent = () => this._external === state;
		return {
			id: session.id,
			get attached() {
				return isCurrent();
			},
			setMessages: (messages, timeline) => {
				state.messages = messages;
				state.timeline = timeline;
			},
			setRunning: running => {
				state.running = running;
			},
			update: patch => {
				Object.assign(state.session, patch);
				if (isCurrent() && this._view && patch.title) this._view.title = patch.title;
			},
			dispose: () => {
				if (isCurrent()) {
					this._external = undefined;
					if (this._view) this._view.title = 'Agent';
					previous?.session.onDetach?.();
				}
			},
		};
	}

	constructor(
		extensionUri: vscode.Uri,
		bridge: VSCodeAIBridge,
		_output: vscode.OutputChannel,
		store: AiSettingsStore,
		sessions: SessionStore,
		context?: vscode.ExtensionContext
	) {
		this._extensionUri = extensionUri;
		this._bridge = bridge;
		this._store = store;
		this._sessions = sessions;
		this._context = context;
		this._openSessionIds = this.readOpenTabs();
		const cfg = vscode.workspace.getConfiguration('codeforge.ai');
		const rawMode = cfg.get<string>('mode');
		// Migrate legacy "auto" mode → agent + allowAll permissions.
		if (rawMode === 'auto') {
			this._mode = 'agent';
			this._permissions = 'allowAll';
			void cfg.update('mode', 'agent', vscode.ConfigurationTarget.Global);
			try {
				void getApprovalPolicy().allowAutoSession();
			} catch {
				/* ignore */
			}
		} else {
			this._mode = normalizeMode(rawMode);
			try {
				this._permissions = getApprovalPolicy().getPermissionLevel(this._mode);
			} catch {
				this._permissions = readAiPref<boolean>('previewEdits', false) ? 'assisted' : 'default';
			}
		}
		void ensureWorkspaceIndex().then(() => {
			this._contextBadge = { indexed: getIndexedCount(), inContext: this._contextBadge.inContext };
			this.pushConfig();
		});
		context?.subscriptions.push(
			onWorkspaceIndexReady(({ indexed }) => {
				this._contextBadge = {
					indexed,
					inContext: this._contextBadge.inContext,
				};
				this.pushConfig();
			})
		);
		void agentsMdExists().then(v => {
			this._hasAgentsMd = v;
			this.pushConfig();
		});
		void this.refreshNotepadNotes().then(() => this.pushConfig());
		this._boundWorkspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? null;
		getEditJournal().onDidChange(() => {
			void this.refreshEditSummary();
		});
		context?.subscriptions.push(
			vscode.window.onDidChangeActiveTextEditor(editor => {
				if (!editor) return;
				const rel = this.workspaceRelative(editor.document.uri);
				if (!rel) return;
				this._recentFiles = [rel, ...this._recentFiles.filter(f => f !== rel)].slice(0, 10);
			}),
			vscode.workspace.onDidChangeWorkspaceFolders(() => {
				void this.rebindChatToWorkspace();
			})
		);
		setAskUserHost({
			ask: (request, signal) => this.promptAskUser(request, signal),
		});
		vscode.workspace.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration('codeforge.ai.mode')) {
				this.applyNewChatDefaultFromSettings();
			}
			if (
				e.affectsConfiguration('codeforge.ai.collapseToolCards') ||
				e.affectsConfiguration('codeforge.ai.enabled') ||
				e.affectsConfiguration('codeforge.ai.allowAll')
			) {
				if (e.affectsConfiguration('codeforge.ai.allowAll')) {
					try {
						this._permissions = getApprovalPolicy().getPermissionLevel(this._mode);
					} catch {
						/* ignore */
					}
					this.pushConfig();
				}
				this.updateView();
			}
		});
	}

	refreshConfig() {
		void this.refreshNotepadNotes().then(() => this.pushConfig());
	}

	private async promptAskUser(request: AskUserRequest, signal?: AbortSignal): Promise<AskUserPromptResult> {
		if (signal?.aborted) return { kind: 'answer', answer: { dismissed: true } };
		this.finishAskUser({ kind: 'answer', answer: { dismissed: true } });
		await this.focus();
		const view = await this.waitForChatView(5000);
		if (!view) {
			return { kind: 'unavailable', reason: 'Not run: chat view is not available.' };
		}
		return await new Promise<AskUserPromptResult>(resolve => {
			const onAbort = () => this.finishAskUser({ kind: 'answer', answer: { dismissed: true } });
			this._pendingAsk = {
				request,
				resolve: result => {
					signal?.removeEventListener('abort', onAbort);
					resolve(result);
				},
			};
			signal?.addEventListener('abort', onAbort);
			this.repostAskUser();
		});
	}

	private async waitForChatView(timeoutMs: number): Promise<vscode.WebviewView | undefined> {
		const start = Date.now();
		while (!this._view && Date.now() - start < timeoutMs) {
			await new Promise(r => setTimeout(r, 50));
		}
		return this._view;
	}

	private repostAskUser(): void {
		const pending = this._pendingAsk;
		if (!pending || !this._view) return;
		void this._view.webview.postMessage({
			type: 'askUser',
			id: pending.request.id,
			question: pending.request.question,
			options: pending.request.options,
			multiple: pending.request.multiple,
			allowFreeText: pending.request.allowFreeText,
		});
	}

	private onAskUserAnswer(message: WebviewMessage): void {
		const pending = this._pendingAsk;
		if (!pending || String(message.id ?? '') !== pending.request.id) return;
		const selected = Array.isArray(message.selected)
			? message.selected.map(v => String(v))
			: [];
		const answer: AskUserAnswer = message.dismissed
			? { dismissed: true }
			: message.text !== undefined && message.text !== null && !selected.length
				? { text: String(message.text) }
				: { selected };
		this.finishAskUser({ kind: 'answer', answer });
	}

	private finishAskUser(result: AskUserPromptResult): void {
		const pending = this._pendingAsk;
		if (!pending) return;
		this._pendingAsk = undefined;
		void this._view?.webview.postMessage({ type: 'askUserClear' });
		pending.resolve(result);
	}

	getCurrentSessionId(): string | null {
		return this._currentSessionId;
	}

	async loadSession(sessionId: string, options: { reveal?: boolean } = {}): Promise<void> {
		if (
			this._viewedSessionId !== sessionId &&
			!tabSwitchAllowed(this.parallelLimit(), this.anyRunning())
		) {
			void vscode.window.showWarningMessage('Stop the agent before switching chats.');
			this.pushTabs();
			return;
		}
		const session = this._sessions.get(sessionId);
		if (!session) {
			void vscode.window.showWarningMessage('Session not found');
			return;
		}
		this.stopPython();
		this._currentSessionId = session.id;
		await this._sessions.setActiveId(session.id);
		this.applyStoredSessionMode(session);
		const live = this.ensureRun(session.id);
		if (live.running) {
			this.ensureOpenTab(session.id);
			if (options.reveal !== false) {
				await this.focus();
			}
			this.updateView();
			this.pushTabs();
			this.pushQueue();
			if (this._view) {
				this._view.title = session.title.slice(0, 40);
			}
			return;
		}
		getEditJournal().hydrate(session.id);
		this.ensureOpenTab(session.id);
		try {
			getApprovalPolicy().clearSession();
		} catch {
			/* ignore */
		}
		this._cancelled = false;
		const restored = restoreSessionChat(session);
		this._timeline = restored.timeline;
		this._messages = restored.messages.map(m => ({
			role: m.role,
			content: m.content,
			timestamp: new Date(m.timestamp),
			reasoning: m.reasoning,
			timings: m.timings,
			model: session.model,
			checkpoint: m.checkpoint,
			attachments: m.attachments,
			llmContent: m.llmContent,
		}));
		this._currentTurn = restored.lastTurn;
		this._queue.clear();
		this.pushQueue();
		if (options.reveal !== false) {
			await this.focus();
		}
		this.updateView();
		this.pushTabs();
		if (this._view) {
			this._view.title = session.title.slice(0, 40);
		}
		void this.refreshEditSummary();
	}

	/** Searchable QuickPick of past sessions (history icon in view title). */
	pickSessionHistory(): void {
		const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
		type HistoryItem = vscode.QuickPickItem & { id: string };
		const listItems = (): HistoryItem[] =>
			this._sessions.list({ workspaceOnly: true }).map(s => ({
				label: s.title || 'Untitled',
				description: new Date(s.updatedAt).toLocaleString(),
				detail: s.state,
				id: s.id,
			}));
		const pick = vscode.window.createQuickPick<HistoryItem>();
		pick.placeholder = 'Search chat history';
		pick.items = listItems();
		if (!pick.items.length) {
			pick.dispose();
			void vscode.window.showInformationMessage('No chat sessions yet.');
			return;
		}
		pick.onDidChangeValue(value => {
			const query = value.trim();
			if (query.length < 2 || !stateDbEnabled()) {
				pick.items = listItems();
				return;
			}
			try {
				const hits = searchSessions(query, root, 20);
				pick.items = hits.length
					? hits.map(hit => ({
							label: hit.title || 'Untitled',
							description: hit.updatedAt ? new Date(hit.updatedAt).toLocaleString() : '',
							detail: hit.snippet,
							id: hit.sessionId,
						}))
					: listItems();
			} catch {
				pick.items = listItems();
			}
		});
		pick.onDidAccept(async () => {
			const id = pick.selectedItems[0]?.id;
			pick.hide();
			if (id) await this.loadSession(id);
		});
		pick.onDidHide(() => pick.dispose());
		pick.show();
	}

	resolveWebviewView(
		webviewView: vscode.WebviewView,
		_context: vscode.WebviewViewResolveContext,
		_token: vscode.CancellationToken
	) {
		this._view = webviewView;
		webviewView.title = 'Agent';
		webviewView.description = this.getModelLabel();

		webviewView.webview.options = {
			enableScripts: true,
			localResourceRoots: [
				this._extensionUri,
				vscode.Uri.joinPath(this._extensionUri, 'resources', 'webview'),
			],
		};

		webviewView.webview.html = this._getHtmlContent();
		webviewView.onDidDispose(() => {
			if (this._view === webviewView) this._view = undefined;
			this.finishAskUser({ kind: 'answer', answer: { dismissed: true } });
		});

		webviewView.webview.onDidReceiveMessage(async (message: WebviewMessage) => {
			switch (message.type) {
				case 'ready':
					await this.refreshNotepadNotes();
					this.pushConfig();
					this.pushQueue();
					this.pushTabs();
					await this.restoreActiveSessionIfNeeded();
					this.updateView();
					this.pushTabs();
					this.repostAskUser();
					break;
				case 'copyText':
					await vscode.env.clipboard.writeText(String(message.text ?? ''));
					break;
				case 'askUserAnswer':
					this.onAskUserAnswer(message);
					break;
				case 'sendMessage':
					await this.handleUserMessage(
						String(message.text ?? ''),
						message.mode as AgentMode | undefined
					);
					break;
				case 'continueTurn':
					await this.handleContinueTurn();
					break;
				case 'setMode':
					await this.setMode(normalizeMode(message.mode));
					break;
				case 'setPermissions':
					await this.setPermissions(normalizePermissions(message.level));
					break;
				case 'emptyCta':
					if (String(message.action) === 'start') {
						await this.setMode('agent');
						await this.focus();
						void this._view?.webview.postMessage({ type: 'focusInput' });
					} else if (String(message.action) === 'instructions') {
						await this.runGenerateInstructions();
					}
					break;
				case 'generateInstructions':
					await this.runGenerateInstructions();
					break;
				case 'configure':
					await vscode.commands.executeCommand('codeforge.switchModel');
					this.pushConfig();
					break;
				case 'setActiveModel': {
					const serverId = String(message.serverId ?? '');
					const modelId = String(message.model ?? '');
					if (serverId && modelId) {
						await this._store.setActiveModel(serverId, modelId);
					}
					this.pushConfig();
					break;
				}
				case 'setReasoningEffort': {
					const effort = parseReasoningEffort(message.effort);
					const { server, model } = this._store.getActiveSelection();
					if (!effort || !server || !model) break;
					if (!reasoningEffortChoices(model).includes(effort)) break;
					const profile = loadModelProfile(server.id, model, {
						createIfMissing: true,
						applyHysteresis: false,
					});
					profile.thinking.reasoningEffort = effort;
					saveModelProfile(profile);
					this.pushConfig();
					break;
				}
				case 'setContextTokens': {
					const tokens = Math.floor(Number(message.tokens));
					const { server, model } = this._store.getActiveSelection();
					if (!server || !model || !Number.isFinite(tokens) || tokens < 2048 || tokens > 2_097_152) {
						break;
					}
					const profile = loadModelProfile(server.id, model, {
						createIfMissing: true,
						applyHysteresis: false,
					});
					profile.contextTokens = tokens;
					saveModelProfile(profile);
					this.pushConfig();
					break;
				}
				case 'openSettings':
					await vscode.commands.executeCommand('codeforge.openSettings');
					this.pushConfig();
					break;
				case 'openAgentsWindow':
					await vscode.commands.executeCommand('codeforge.openAgentsWindow');
					break;
				case 'cancel':
					await this.cancelTask();
					break;
				case 'newChat':
					this.newChat();
					break;
				case 'attachFiles':
					await this.pickAttachments();
					break;
				case 'mentionChosen':
					await this.handleMentionChosen({
						kind: String(message.kind ?? '') as MentionKind,
						label: String(message.label ?? ''),
						path: String(message.path ?? ''),
						insert: String(message.insert ?? ''),
					});
					break;
				case 'attachUris':
					await this.attachFromUriList(String(message.uriList ?? ''));
					break;
				case 'attachBlobs':
					await this.attachFromBlobs(
						Array.isArray(message.blobs) ? (message.blobs as Array<{ name: string; mime?: string; base64: string }>) : []
					);
					break;
				case 'attachUrl':
					this.attachHttpUrl(String(message.url ?? ''));
					break;
				case 'removeAttachment':
					this._pendingAttachments = this._pendingAttachments.filter(a => a.id !== String(message.id ?? ''));
					this.pushConfig();
					break;
				case 'clearAttachments':
					this._pendingAttachments = [];
					this.pushConfig();
					break;
				case 'openExternal': {
					const url = String(message.url ?? '');
					if (/^https?:\/\//i.test(url)) {
						await vscode.env.openExternal(vscode.Uri.parse(url));
					}
					break;
				}
				case 'openPath': {
					const rel = String(message.path ?? '').trim();
					if (!rel || /[\n\r]/.test(rel)) break;
					try {
						const abs = absFromRel(rel);
						const uri = vscode.Uri.file(abs);
						const doc = await vscode.workspace.openTextDocument(uri);
						await vscode.window.showTextDocument(doc, { preview: true });
					} catch {
						try {
							const uri = vscode.Uri.file(rel);
							const doc = await vscode.workspace.openTextDocument(uri);
							await vscode.window.showTextDocument(doc, { preview: true });
						} catch {
							void vscode.window.showWarningMessage(`Could not open ${rel}`);
						}
					}
					break;
				}
				case 'removeQueued':
					this.removeQueued(String(message.id ?? ''));
					break;
				case 'clearQueue':
					this._queue.clear();
					this.pushQueue();
					break;
				case 'steer':
					if (!this._running) {
						await this.handleUserMessage(String(message.text ?? ''), message.mode as AgentMode | undefined);
						break;
					}
					await this.enqueueSteering(String(message.text ?? ''), message.mode as AgentMode | undefined);
					break;
				case 'followUp':
					if (!this._running) {
						await this.handleUserMessage(String(message.text ?? ''), message.mode as AgentMode | undefined);
						break;
					}
					this.enqueueMessage(String(message.text ?? ''), message.mode as AgentMode | undefined);
					break;
				case 'busyMessage':
					await this.handleBusyMessage(String(message.text ?? ''), message.mode as AgentMode | undefined);
					break;
				case 'interrupt':
					await this.interruptWith(String(message.text ?? ''), message.mode as AgentMode | undefined);
					break;
				case 'undoAll':
					await this.undoAllEdits();
					break;
				case 'reviewChanges':
					await this.reviewPendingEdits();
					break;
				case 'acceptPath':
					await this.acceptEditPath(String(message.path ?? ''));
					break;
				case 'rejectPath':
					await this.rejectEditPath(String(message.path ?? ''));
					break;
				case 'restoreCheckpoint':
					await this.restoreCheckpoint(Number(message.messageIndex ?? -1));
					break;
				case 'switchTab':
					await this.switchTab(String(message.id ?? ''));
					break;
				case 'closeTab':
					await this.closeTab(String(message.id ?? ''));
					break;
				case 'branchAt':
					await this.branchAt(Number(message.messageIndex ?? -1));
					break;
				case 'regenerate':
					await this.regenerateAt(Number(message.messageIndex ?? -1));
					break;
				case 'runPython':
					if (message.fromRunButton !== true) {
						break;
					}
					await this.runPython(String(message.code ?? ''));
					break;
				case 'stopPython':
					this.stopPython();
					break;
			}
		});
	}

	newChat() {
		if (!tabSwitchAllowed(this.parallelLimit(), this.anyRunning())) {
			void vscode.window.showWarningMessage('Stop the agent before opening a new chat.');
			return;
		}
		const previousSessionId = this._viewedSessionId;
		this.stopPython();
		this._currentSessionId = null;
		this._messages = [];
		this._timeline = [];
		this._queue.clear();
		this._running = false;
		this._cancelled = false;
		this._abort?.abort();
		this._abort = undefined;
		this._currentTurn = 0;
		this._contextUsage = null;
		this._editSummary = null;
		this._pendingAttachments = [];
		this._turnReasoning = '';
		this._turnTimings = undefined;
		void this._sessions.setActiveId(null);
		this._mode = this.defaultMode();
		this.openRun().draftMode = undefined;
		if (previousSessionId && !this.ensureRun(previousSessionId).running) {
			getEditJournal().clearSession(previousSessionId);
		}
		try {
			getApprovalPolicy().clearSession();
			if (this._permissions === 'allowAll') {
				void getApprovalPolicy().allowAutoSession();
			}
		} catch {
			/* policy may not be ready */
		}
		if (this._view) {
			this._view.title = 'Agent';
		}
		this.updateView();
		this.pushQueue();
		this.pushConfig();
		this.pushTabs();
	}

	private async restoreActiveSessionIfNeeded(): Promise<void> {
		if (this._messages.length || this._currentSessionId) return;
		const session = this.sessionForCurrentWorkspace();
		if (session?.messages.length) {
			await this.loadSession(session.id);
		}
	}

	/** Active / latest session that belongs to the current workspace root. */
	private sessionForCurrentWorkspace(): ChatSession | undefined {
		const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
		const forWs = this._sessions.list({ workspaceOnly: true });
		const activeId = this._sessions.getActiveId();
		if (activeId) {
			const active = forWs.find(s => s.id === activeId);
			if (active) return active;
			const raw = this._sessions.get(activeId);
			if (raw && root && raw.workspaceFolder && raw.workspaceFolder !== root) {
				// Global active pointer from another folder; ignore.
			} else if (raw && forWs.some(s => s.id === raw.id)) {
				return raw;
			}
		}
		return forWs[0];
	}

	/**
	 * Add Folder / root change keeps the same Extension Host. Rebind the Agent chat
	 * to this workspace's session so the previous project's conversation does not stick.
	 */
	private async rebindChatToWorkspace(): Promise<void> {
		const folders = vscode.workspace.workspaceFolders ?? [];
		const root = folders[0]?.uri.fsPath ?? null;
		const folderSet = new Set(folders.map(f => f.uri.fsPath));
		const rootChanged = root !== this._boundWorkspaceRoot;
		const viewed = this._viewedSessionId ? this._sessions.get(this._viewedSessionId) : undefined;
		const viewedMissing =
			!!viewed?.workspaceFolder && folderSet.size > 0 && !folderSet.has(viewed.workspaceFolder);
		if (!rootChanged && !viewedMissing) {
			this.filterOpenTabsForWorkspace(root ?? undefined);
			this.pushTabs();
			this.pushConfig();
			return;
		}
		this._boundWorkspaceRoot = root;
		this.filterOpenTabsForWorkspace(root ?? undefined);

		void agentsMdExists().then(v => {
			this._hasAgentsMd = v;
			this.pushConfig();
		});
		void this.refreshNotepadNotes().then(() => this.pushConfig());

		if (this.anyRunning()) {
			void vscode.window.showWarningMessage(
				'Workspace folders changed while the agent is running. Stop the agent to switch the chat to this folder.'
			);
			this.pushTabs();
			this.pushConfig();
			return;
		}

		const viewedOk =
			!!viewed &&
			(!root || !viewed.workspaceFolder || viewed.workspaceFolder === root) &&
			!viewedMissing;
		if (viewedOk) {
			this.pushTabs();
			this.pushConfig();
			this.updateView();
			return;
		}

		const session = this.sessionForCurrentWorkspace();
		if (session?.messages.length) {
			await this.loadSession(session.id, { reveal: false });
			return;
		}

		// Empty chat for this folder — do not wipe another workspace's active map entry
		// (setActiveId uses the current root only).
		this.stopPython();
		this._currentSessionId = null;
		this._messages = [];
		this._timeline = [];
		this._queue.clear();
		this._running = false;
		this._cancelled = false;
		this._abort?.abort();
		this._abort = undefined;
		this._currentTurn = 0;
		this._contextUsage = null;
		this._editSummary = null;
		this._pendingAttachments = [];
		this._turnReasoning = '';
		this._turnTimings = undefined;
		void this._sessions.setActiveId(null);
		this._mode = this.defaultMode();
		this.openRun().draftMode = undefined;
		if (this._view) this._view.title = 'Agent';
		this.updateView();
		this.pushQueue();
		this.pushConfig();
		this.pushTabs();
	}

	private filterOpenTabsForWorkspace(root: string | undefined): void {
		this._openSessionIds = this._openSessionIds.filter(id => {
			const s = this._sessions.get(id);
			if (!s) return false;
			if (!root) return true;
			return !s.workspaceFolder || s.workspaceFolder === root;
		});
		this.persistOpenTabs();
	}

	private async maybeResumeForContinue(task: string): Promise<void> {
		if (this._messages.length > 0 || this._currentSessionId) return;
		if (!looksLikeContinue(task)) return;
		const latest = this._sessions.latest();
		if (!latest?.messages.length) return;
		await this.loadSession(latest.id);
	}

	async focus() {
		await vscode.commands.executeCommand('workbench.action.focusAuxiliaryBar');
		if (this._view) {
			this._view.show?.(true);
		} else {
			await vscode.commands.executeCommand('codeforge.chat.focus');
		}
	}

	/** Used by CodeForgeApi.chat.openWithPrompt. */
	addPendingAttachments(attachments: PendingAttachment[]): void {
		this._pendingAttachments = mergeAttachments(this._pendingAttachments, attachments);
		this.updateView();
	}

	/**
	 * Runs one turn for the Agents window through the same pipeline as the side chat
	 * (sessions, harness, approvals, telemetry). Resolves when the turn's outcome is
	 * known; queued side-chat follow-ups keep running afterwards without blocking it.
	 */
	async runAgentsTurn(
		task: string,
		sessionId: string | undefined,
		observer: TurnObserver,
		token: vscode.CancellationToken
	): Promise<AgentsTurnResult> {
		if (this._running || admitChatRun(this.runningCount(), this.parallelLimit()) === 'queue') {
			return { kind: 'busy' };
		}
		if (sessionId && this._sessions.get(sessionId)) {
			if (this._viewedSessionId !== sessionId) {
				await this.loadSession(sessionId, { reveal: false });
				if (this._viewedSessionId !== sessionId) {
					return { kind: 'busy' };
				}
			}
		} else if (this._viewedSessionId) {
			this.newChat();
		}

		const settled = new Promise<TurnOutcome>(resolve => {
			this._turnSettled = resolve;
		});
		this._turnObserver = observer;
		const cancel = token.onCancellationRequested(() => {
			if (this._turnObserver === observer) {
				void this.cancelTask();
			}
		});
		try {
			const handled = this.handleUserMessage(task).then((): TurnOutcome => {
				const last = this._messages[this._messages.length - 1];
				return {
					sessionId: this._currentSessionId,
					reply: last?.role === 'assistant' ? last.content : '',
					loopExit: 'done',
				};
			});
			const outcome = await Promise.race([settled, handled]);
			return { kind: 'finished', ...outcome };
		} finally {
			cancel.dispose();
			if (this._turnObserver === observer) {
				this._turnObserver = undefined;
				this._turnSettled = undefined;
			}
		}
	}

	private settleTurn(outcome: TurnOutcome): void {
		const settle = this._turnSettled;
		this._turnSettled = undefined;
		this._turnObserver = undefined;
		settle?.(outcome);
	}

	async runTask(task: string, mode?: AgentMode): Promise<void> {
		if (!this._runScope.getStore()) {
			const run = this.openRun();
			run.anchorViewed = this._viewedSessionId;
			return this._runScope.run(run, () => this.runTask(task, mode));
		}
		if (mode) {
			await this.setMode(mode);
		}
		const aiEnabled =
			readAiPref<boolean>('enabled', true) !== false;
		if (!aiEnabled) {
			const disabled =
				'AI Agent is disabled. Enable it in CodeForge Settings → Agent, then try again.';
			this.addMessage('user', task);
			this.addMessage('assistant', disabled);
			this.settleTurn({ sessionId: this._currentSessionId, reply: disabled, loopExit: 'error' });
			return;
		}
		if (this._running) {
			this.enqueueMessage(task, mode);
			return;
		}
		const slotLimit = this.parallelLimit();
		if (admitChatRun(this.runningCount(), slotLimit) === 'queue') {
			this._slotQueue.push({ run: this.activeRun(), text: task, mode });
			void vscode.window.showInformationMessage(`${slotLimit} of ${slotLimit} slots busy`);
			this.pushQueue();
			return;
		}

		this._running = true;
		this._cancelled = false;
		this._abort?.abort();
		this._abort = new AbortController();
		this.pushConfig();
		this.pushQueue();
		// Keep prior-turn timeline; new tools tag with the upcoming turn index.

		await this.maybeResumeForContinue(task);

		// Implicitly accept this session's pending edits. Restores the journal's viewed session
		// so a second run does not accept the other tab's files.
		{
			const owned = this._currentSessionId;
			const journal = getEditJournal();
			if (owned) {
				const prevSid = journal.getSessionId();
				const prevTurn = journal.getTurn();
				journal.setContext(owned, prevTurn);
				journal.accept();
				if (prevSid && prevSid !== owned) journal.setContext(prevSid, prevTurn);
			} else {
				journal.accept();
			}
		}
		void this.refreshEditSummary();

		const { server, model } = this._store.getActiveSelection();
		if (!this._currentSessionId) {
			const session = await this._sessions.create({
				task,
				model: model,
				serverName: server?.name,
				mode: this._mode,
			});
			this._currentSessionId = session.id;
			this.ensureOpenTab(session.id);
			if (this.paintsHere() && this._view) {
				this._view.title = session.title.slice(0, 40);
			}
			this.pushTabs();
		} else {
			if (this.paintsHere()) {
				await this._sessions.setActiveId(this._currentSessionId);
			}
			this.ensureOpenTab(this._currentSessionId);
			this.pushTabs();
		}

		if (this._permissions === 'allowAll' || readAiPref<boolean>('fullAgentFreedom', false) === true) {
			try {
				await getApprovalPolicy().allowAutoSession();
			} catch {
				/* ignore */
			}
		}

		const attached = this._pendingAttachments;
		const mentionInstructions = [...this._mentionInstructions];
		this._mentionInstructions = [];
		const turn = composeUserTurn(task, attached);
		let agentTask = turn.agentTask;
		if (attached.length) {
			this._pendingAttachments = [];
			this.pushConfig();
		}
		if (mentionInstructions.length) {
			const block = mentionInstructions.map(s => `- ${s}`).join('\n');
			agentTask = `${agentTask}\n\n[Mention instructions]\n${block}`;
		}
		this._pendingImages = turn.images;

		// The bubble shows the typed text and chips; later turns replay llmContent (paths, pasted
		// text, image labels — base64 is kept only for this turn).
		const userExtra = { attachments: turn.chips, llmContent: turn.llmContent };
		this.addMessage('user', turn.bubble, undefined, userExtra);
		await this._sessions.appendMessage(this._currentSessionId, 'user', turn.bubble, userExtra);
		await this._sessions.updateState(this._currentSessionId, 'running');

		this._currentTurn = this._messages.filter(m => m.role === 'user').length - 1;
		if (this._currentSessionId) {
			getEditJournal().setAttributionModel(model);
		}

		this.addMessage('assistant', '', 'pending');
		this._lastStreamPaint = 0;
		const pending = this._messages[this._messages.length - 1];
		if (pending?.role === 'assistant') {
			pending.liveStatus = 'Thinking';
			this._liveStatusBase = pending.liveStatus;
			this._lastStepAt = Date.now();
		}
		this._turnReasoning = '';
		this._turnTimings = undefined;
		this._protocolAgg = createProtocolAggregator();
		this._protocolMeta = {
			serverId: server?.id || 'unknown',
			model: model || 'unknown',
			startedAt: Date.now(),
		};
		this._protocolThrash = { exploreCalls: 0, exploreQueryRepeats: 0, exploreCapHits: 0 };
		this.startStallTimer();
		this.updateView();
		this.pushQueue();
		this.pushConfig();

		this._lastLoopExit = undefined;
		let loopExit = 'done' as LoopExit;
		let finalReply = '';
		try {
			const reply = await this.executeLocalAgent(agentTask, turn.images);
			if (!this._cancelled) {
				loopExit = (this._lastLoopExit as LoopExit | undefined) ?? 'done';
				finalReply = reply;
				const split = splitStructuredSummary(reply);
				const extra = {
					reasoning: this._turnReasoning || undefined,
					timings: this._turnTimings,
					continueAvailable: loopExit === 'budget',
					checkpoint: split.checkpoint,
				};
				this.updateLastMessage('assistant', split.prose, undefined, extra);
				await this._sessions.appendMessage(
					this._currentSessionId,
					'assistant',
					split.prose,
					{ reasoning: extra.reasoning, timings: extra.timings, checkpoint: split.checkpoint }
				);
				await this._sessions.updateState(
					this._currentSessionId,
					loopExit === 'budget' ? 'failed' : 'completed'
				);
			} else {
				loopExit = 'cancelled';
				await this._sessions.updateState(this._currentSessionId, 'cancelled');
			}
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			if (this._cancelled || /abort/i.test(message)) {
				loopExit = 'cancelled';
				const cancelled = cancelledMessageForSession(
					this._currentSessionId ? this._sessions.get(this._currentSessionId) : undefined,
					this._currentTurn
				);
				finalReply = cancelled;
				this.updateLastMessage('assistant', cancelled);
				if (this._currentSessionId) {
					const session = this._sessions.get(this._currentSessionId);
					const last = session?.messages[session.messages.length - 1];
					if (last?.role === 'assistant' && /Cancelled/i.test(last.content)) {
						await this._sessions.replaceLastAssistantMessage(this._currentSessionId, cancelled);
					} else {
						await this._sessions.appendMessage(this._currentSessionId, 'assistant', cancelled);
					}
					await this._sessions.updateState(this._currentSessionId, 'cancelled');
				}
			} else {
				loopExit = 'error';
				finalReply = `Error: ${message}`;
				this.updateLastMessage('assistant', `Error: ${message}`);
				if (this._currentSessionId) {
					await this._sessions.appendMessage(
						this._currentSessionId,
						'assistant',
						`Error: ${message}`
					);
					await this._sessions.updateState(this._currentSessionId, 'failed');
				}
			}
		} finally {
			try {
				if (this._protocolAgg && this._protocolMeta) {
					flushRunTelemetry({
						serverId: this._protocolMeta.serverId,
						model: this._protocolMeta.model,
						source: 'chat',
						sessionId: this._currentSessionId ?? undefined,
						loopExit,
						elapsedMs: Date.now() - this._protocolMeta.startedAt,
						aggregator: this._protocolAgg,
					});
				}
			} catch {
				/* best-effort */
			}
			this._protocolAgg = undefined;
			this._protocolMeta = undefined;
			this._abort = undefined;
			/* Keep last thrash snapshot on the chip until the next turn clears it. */
			this._pendingImages = [];
			this._running = false;
			this.stopStallTimer();
			this._liveStatusBase = '';
			const settleLast = this._messages[this._messages.length - 1];
			if (settleLast?.role === 'assistant') {
				delete settleLast.liveStatus;
				if (settleLast.status === 'pending') {
					settleLast.status = undefined;
				}
			}
			void this.refreshEditSummary();
			this.pushConfig();
			this.pushQueue();
			this.updateView();
			this.settleTurn({ sessionId: this._currentSessionId, reply: finalReply, loopExit });
			const finishedSessionId = this._currentSessionId;
			if (finishedSessionId) releasePathLeases(finishedSessionId);
			this.activeRun().toolBridge = undefined;
			const interrupt = this.activeRun().interruptAfterCancel;
			this.activeRun().interruptAfterCancel = undefined;
			if (interrupt) {
				await this.handleUserMessage(interrupt.text, interrupt.mode);
			} else {
				await this.drainQueue();
			}
			await this.pumpSlotQueue();
		}
	}

	private async pumpSlotQueue(): Promise<void> {
		const limit = this.parallelLimit();
		while (this._slotQueue.length > 0 && admitChatRun(this.runningCount(), limit) === 'start') {
			const next = this._slotQueue.shift();
			if (!next || next.run.running) continue;
			await this._runScope.run(next.run, () => this.runTask(next.text, next.mode));
		}
	}

	private observeActivity(ev: AgentActivityEvent): void {
		this._turnObserver?.onActivity(ev);
		// Observe before UI so thrash snapshot includes this event.
		this._protocolAgg?.observe(ev);
		if (ev.kind === 'protocol' && this._protocolAgg) {
			const p = this._protocolAgg.snapshot().protocol;
			const next = {
				exploreCalls: p.exploreCalls,
				exploreQueryRepeats: p.exploreQueryRepeats,
				exploreCapHits: p.exploreCapHits,
			};
			if (
				next.exploreCalls !== this._protocolThrash.exploreCalls ||
				next.exploreQueryRepeats !== this._protocolThrash.exploreQueryRepeats ||
				next.exploreCapHits !== this._protocolThrash.exploreCapHits
			) {
				this._protocolThrash = next;
				this.pushConfig();
			}
		}
		this.pushActivity(ev);
	}

	private enqueueMessage(text: string, mode?: AgentMode): void {
		this._queue.push('followup', text, `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, mode);
		this.pushQueue();
	}

	/** Enter while the agent is working follows Settings → Agent → While the agent is working. */
	private async handleBusyMessage(text: string, mode?: AgentMode): Promise<void> {
		if (!this._running) {
			await this.handleUserMessage(text, mode);
			return;
		}
		const action = readBusySend();
		if (action === 'steer') {
			await this.enqueueSteering(text, mode);
			return;
		}
		if (action === 'interrupt') {
			await this.interruptWith(text, mode);
			return;
		}
		this.enqueueMessage(text, mode);
	}

	/** Stop the current turn, then send this message. Queued follow-ups stay behind it. */
	private async interruptWith(text: string, mode?: AgentMode): Promise<void> {
		const trimmed = text.trim();
		if (!trimmed) return;
		if (!this._running) {
			await this.handleUserMessage(trimmed, mode);
			return;
		}
		this.activeRun().interruptAfterCancel = { text: trimmed, mode };
		await this.cancelTask();
	}

	/** Mid-turn note: painted inside the current turn and injected before the next model request. */
	private async enqueueSteering(text: string, mode?: AgentMode): Promise<void> {
		const item = this._queue.push('steer', text, `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, mode);
		if (!item) return;
		const steerId = `steer:${item.id}`;
		this.upsertTimelineItem({
			id: steerId,
			kind: 'steer',
			label: 'Steer',
			detail: item.text,
			toolCallId: steerId,
			toolStatus: 'ok',
		});
		if (this._currentSessionId) {
			await this._sessions.appendToolTrace(this._currentSessionId, {
				id: steerId,
				name: 'steer',
				arguments: { text: item.text },
				output: item.text,
				success: true,
				durationMs: 0,
				turn: this._currentTurn,
			});
		}
		this.pushQueue();
		this.nudgeSteering();
	}

	/** Drop the in-flight model reply so the queued steer is in the next request of this turn. */
	private beginSteerRound(): AbortSignal {
		const run = this.activeRun();
		const controller = new AbortController();
		run.steerAbort = controller;
		const turn = run.abort?.signal;
		if (turn) {
			if (turn.aborted) controller.abort();
			else turn.addEventListener('abort', () => controller.abort(), { once: true });
		}
		return controller.signal;
	}

	private nudgeSteering(): void {
		this.activeRun().steerAbort?.abort();
	}

	private removeQueued(id: string): void {
		const slotIndex = /^slot-(\d+)$/.exec(id);
		if (slotIndex) {
			const own = this._slotQueue.filter(item => item.run === this.openRun());
			const target = own[Number(slotIndex[1])];
			if (target) {
				const at = this._slotQueue.indexOf(target);
				if (at >= 0) this._slotQueue.splice(at, 1);
			}
		} else {
			this._queue.remove(id);
		}
		this.pushQueue();
	}

	private pushQueue(): void {
		if (!this.paintsHere()) return;
		const waiting = this._slotQueue
			.filter(item => item.run === this.openRun())
			.map((item, index) => ({ id: `slot-${index}`, text: item.text, kind: 'followup' as const }));
		void this._view?.webview.postMessage({
			type: 'queue',
			items: [
				...this._queue.items
					.filter(item => item.kind !== 'steer')
					.map(item => ({ id: item.id, text: item.text, kind: item.kind })),
				...waiting,
			],
			running: this._running,
		});
	}

	private takeSteering(): string[] {
		const notes = this._queue.drainSteering();
		if (notes.length) this.pushQueue();
		return notes;
	}

	private async drainQueue(): Promise<void> {
		const next = this._queue.takeNextAfterTurn();
		this.pushQueue();
		if (!next) return;
		await this.handleUserMessage(next.text, next.mode as AgentMode | undefined);
	}

	async cancelTask() {
		this._cancelled = true;
		this._abort?.abort();
		this.finishAskUser({ kind: 'answer', answer: { dismissed: true } });
		try {
			this.activeRun().toolBridge?.abortRunningShells();
		} catch {
			/* ignore */
		}
		void vscode.window.showInformationMessage('Task cancelled');
		const cancelled = cancelledMessageForSession(
			this._currentSessionId ? this._sessions.get(this._currentSessionId) : undefined,
			this._currentTurn
		);
		this.updateLastMessage('assistant', cancelled);
		this.pushActivity({
			kind: 'checkpoint',
			label: 'Stopped',
			detail: 'User cancelled',
		});
		if (this._currentSessionId) {
			const session = this._sessions.get(this._currentSessionId);
			const last = session?.messages[session.messages.length - 1];
			if (last?.role === 'assistant' && /^Cancelled\./.test(last.content)) {
				await this._sessions.replaceLastAssistantMessage(this._currentSessionId, cancelled);
			} else {
				await this._sessions.appendMessage(this._currentSessionId, 'assistant', cancelled);
			}
			await this._sessions.updateState(this._currentSessionId, 'cancelled');
		}
		this.updateView();
	}

	/** No configured, enabled server has an image-capable model — images must not be attached. */
	private canAttachImages(): boolean {
		return anyVisionModelAvailable(this._store.getState());
	}

	private async pickAttachments(): Promise<void> {
		const uris = await vscode.window.showOpenDialog({
			canSelectMany: true,
			canSelectFiles: true,
			canSelectFolders: false,
			openLabel: 'Attach to Agent',
		});
		if (!uris?.length) return;
		const next = await attachmentsFromUris(uris, this.canAttachImages());
		this._pendingAttachments = mergeAttachments(this._pendingAttachments, next);
		this.pushConfig();
	}

	private async attachFromUriList(uriList: string): Promise<void> {
		const uris = parseDroppedUriList(uriList);
		if (!uris.length) return;
		const next = await attachmentsFromUris(uris, this.canAttachImages());
		this._pendingAttachments = mergeAttachments(this._pendingAttachments, next);
		this.pushConfig();
	}

	private attachFromBlobs(
		blobs: Array<{ name: string; mime?: string; base64: string }>
	): Promise<void> {
		const canImages = this.canAttachImages();
		const next: PendingAttachment[] = [];
		for (const blob of blobs.slice(0, 8)) {
			const att = attachmentFromBlob(blob, canImages);
			if (att) next.push(att);
		}
		if (!next.length) return Promise.resolve();
		this._pendingAttachments = mergeAttachments(this._pendingAttachments, next);
		this.pushConfig();
		return Promise.resolve();
	}

	private attachHttpUrl(url: string): void {
		if (!isHttpUrl(url)) return;
		this._pendingAttachments = mergeAttachments(this._pendingAttachments, [
			attachmentFromHttpUrl(url),
		]);
		this.pushConfig();
	}

	getMode(): AgentMode {
		return this._mode;
	}

	getPermissions(): Permissions {
		return this._permissions;
	}

	async setMode(mode: AgentMode) {
		this._mode = mode;
		const sessionId = this._viewedSessionId;
		if (sessionId) {
			await this._sessions.updateMode(sessionId, mode);
		} else {
			this.openRun().draftMode = mode;
		}
		// Keep Allow all if the session already granted it; otherwise refresh from policy.
		try {
			const fromPolicy = getApprovalPolicy().getPermissionLevel();
			if (fromPolicy === 'allowAll' || this._permissions === 'allowAll') {
				this._permissions = 'allowAll';
			} else if (fromPolicy === 'assisted') {
				this._permissions = 'assisted';
			} else if (this._permissions !== 'assisted') {
				this._permissions = 'default';
			}
		} catch {
			/* keep current permissions */
		}
		this.pushConfig();
	}

	private defaultMode(): AgentMode {
		return normalizeMode(vscode.workspace.getConfiguration('codeforge.ai').get<string>('mode'));
	}

	/** Chip follows the open conversation. A missing field uses the new-chat default. */
	private applyStoredSessionMode(session: ChatSession): void {
		this._mode = sessionChatMode(session.mode, this.defaultMode());
		this.pushConfig();
	}

	/**
	 * codeforge.ai.mode is only the default for a new chat and for sessions
	 * that have never stored a mode. A chip already saved on the conversation stays.
	 */
	private applyNewChatDefaultFromSettings(): void {
		const session = this._viewedSessionId ? this._sessions.get(this._viewedSessionId) : undefined;
		if (session?.mode) return;
		if (!session && this.openRun().draftMode) return;
		const next = this.defaultMode();
		if (next === this._mode) return;
		this._mode = next;
		this.pushConfig();
	}

	async setPermissions(level: Permissions) {
		try {
			await getApprovalPolicy().applyPermissionLevel(level);
			this._permissions = level;
			if (level === 'allowAll' && this._mode === 'ask') {
				await this.setMode('agent');
			} else {
				this.pushConfig();
			}
		} catch (err) {
			void vscode.window.showWarningMessage(
				`Could not set permissions: ${err instanceof Error ? err.message : String(err)}`
			);
			this.pushConfig();
		}
	}

	async runGenerateInstructions(): Promise<void> {
		this.addMessage('user', '/instructions');
		this.addMessage('assistant', 'Generating AGENTS.md…', 'pending');
		try {
			const result = await generateAgentsMd({
				bridge: this._bridge,
				store: this._store,
				abortSignal: this._abort?.signal,
			});
			this._hasAgentsMd = true;
			this.updateLastMessage(
				'assistant',
				result.created
					? `Created ${result.path}. The agent will use these project instructions on the next turn.`
					: `Kept existing ${result.path}.`
			);
			this.pushConfig();
		} catch (err) {
			this.updateLastMessage(
				'assistant',
				`Could not generate AGENTS.md: ${err instanceof Error ? err.message : String(err)}`
			);
		}
	}

	private async resolveNumCtx(
		serverId: string,
		configured: number | undefined,
		model: string,
		baseUrl: string,
		apiKey: string
	): Promise<number | undefined> {
		if (baseUrl && !llamaSlotsProbed(serverId, model)) {
			await refreshLlamaSlots({
				serverId,
				model,
				baseUrl,
				apiKey,
				configuredCtx: configured,
			});
			this.pushConfig();
		}
		const caps = cachedLlamaSlots(serverId, model);
		const budget = effectiveContextBudget(configured, caps);
		if (caps && caps.slotContext >= 2048 && caps.slotContext !== configured) {
			void this._store.applyServerNumCtx(serverId, caps.slotContext);
		}
		const picked = loadModelProfile(serverId, model, {
			createIfMissing: false,
			applyHysteresis: false,
		}).contextTokens;
		if (picked && picked >= 2048) {
			const slot = caps && caps.slotContext >= 2048 ? caps.slotContext : undefined;
			return slot ? Math.min(picked, slot) : picked;
		}
		return budget;
	}

	private getModelLabel(): string {
		const { server, model } = this._store.getActiveSelection();
		if (server && model) {
			const slots = cachedLlamaSlots(server.id, model);
			const parallel = slots ? ` · parallel ${slots.parallel}` : '';
			return `${server.name} · ${model}${parallel}`;
		}
		if (server) {
			return `${server.name} · add a model`;
		}
		return 'Add server in Settings';
	}

	private detectWeakHarness(
		server?: { id?: string; baseUrl?: string; numCtx?: number } | null,
		model?: string | null
	): boolean {
		const serverId = server?.id?.trim();
		const modelId = model?.trim();
		if (!serverId || !modelId) return false;
		const profile = loadModelProfile(serverId, modelId, {
			createIfMissing: true,
			applyHysteresis: false,
		});
		return resolveContractClass(profile) === 'weak';
	}

	private pushConfig() {
		if (!this.paintsHere() || !this._view) return;
		const { server, model } = this._store.getActiveSelection();
		const configured = Boolean(server);
		this._weakHarness = this.detectWeakHarness(server, model);
		this._view.description = this.getModelLabel();
		void this._view.webview.postMessage({
			type: 'config',
			mode: this._mode,
			permissions: this._permissions,
			provider: server?.kind ?? '',
			model: model ?? '',
			serverName: server?.name ?? '',
			configured,
			hasKey: configured,
			workspace: this._bridge.getWorkspaceRoot() ?? null,
			badge: this._contextBadge,
			thrash: this._protocolThrash,
			contextUsage: this._contextUsage,
			editSummary: this._editSummary
				? {
						...this._editSummary,
						fileCount: this._editSummary.files,
						reviewPerFile: !this.editsAutoApproved(),
					}
				: null,
			running: this._running,
			busySend: readBusySend(),
			hasAgentsMd: this._hasAgentsMd,
			weakHarness: this._weakHarness,
			slashCommands: SLASH_COMMANDS,
			canAttachImages: this.canAttachImages(),
			openEditorPaths: this.listOpenEditorPaths(),
			notepadNotes: this._notepadNotes,
			attachments: this._pendingAttachments.map(a => ({
				id: a.id,
				label: a.label,
				kind: a.kind,
			})),
			...this.composerPickPayload(server, model),
		});
	}

	private composerPickPayload(
		server: { id: string; name: string; models: string[] } | undefined,
		model: string | undefined
	) {
		const state = this._store.getState();
		const models = state.servers
			.filter(s => s.enabled && s.models.length)
			.flatMap(s =>
				s.models.map(m => ({
					serverId: s.id,
					serverName: s.name,
					model: m,
					active: s.id === server?.id && m === model,
				}))
			);
		let effort: ReturnType<typeof parseReasoningEffort> = undefined;
		let contextTokens: number | undefined;
		let slotMax: number | undefined;
		if (server && model) {
			const profile = loadModelProfile(server.id, model, {
				createIfMissing: false,
				applyHysteresis: false,
			});
			effort = profile.thinking.reasoningEffort;
			contextTokens = profile.contextTokens;
			slotMax = cachedLlamaSlots(server.id, model)?.slotContext;
		}
		const activeCtx = contextTokens && contextTokens >= 2048 ? contextTokens : slotMax;
		return {
			reasoningEffort: effort,
			effortLabel: reasoningEffortLabel(effort),
			effortChoices: reasoningEffortChoices(model ?? '').map(id => ({
				id,
				label: reasoningEffortLabel(id),
			})),
			contextTokens: activeCtx,
			contextLabel: activeCtx ? formatContextK(activeCtx) : '',
			contextChoices: contextSizeChoices(slotMax ?? activeCtx),
			modelChoices: models,
		};
	}

	private async refreshNotepadNotes(): Promise<void> {
		const root = this._bridge.getWorkspaceRoot();
		if (!root) {
			this._notepadNotes = [];
			return;
		}
		try {
			const notes = await listNotes(root);
			this._notepadNotes = notes.map(n => ({
				id: n.id,
				title: n.title,
				slug: slugify(n.title) || n.id,
			}));
		} catch {
			this._notepadNotes = [];
		}
	}

	private listOpenEditorPaths(): string[] {
		const root = this._bridge.getWorkspaceRoot();
		const out: string[] = [];
		for (const doc of vscode.workspace.textDocuments) {
			if (doc.uri.scheme !== 'file') continue;
			let rel = vscode.workspace.asRelativePath(doc.uri, false);
			if (root && path.isAbsolute(rel)) {
				rel = path.relative(root, doc.uri.fsPath).replace(/\\/g, '/');
			} else {
				rel = rel.replace(/\\/g, '/');
			}
			if (rel && !rel.startsWith('..') && !out.includes(rel)) out.push(rel);
		}
		return out.slice(0, 30);
	}

	private async handleMentionChosen(item: {
		kind: MentionKind;
		label: string;
		path: string;
		insert: string;
	}): Promise<void> {
		if (mentionIsInstructionOnly(item.kind)) {
			if (item.kind === 'codebase') {
				this._mentionInstructions.push(
					'Use retrieve (and search if needed) against the workspace index for this turn before answering.'
				);
			} else if (item.kind === 'web') {
				this._mentionInstructions.push(
					'Use web_search this turn when external facts are needed.'
				);
			} else if (item.kind === 'note') {
				const root = this._bridge.getWorkspaceRoot();
				const note = root
					? await getNote(item.path || item.insert.replace(/^note:/, ''), root)
					: undefined;
				if (note) {
					this._mentionInstructions.push(formatNoteForContext(note));
				} else {
					this._mentionInstructions.push(
						`Include workspace note "${item.path || item.insert}" in context for this turn.`
					);
				}
			}
			return;
		}
		if (item.kind === 'selection') {
			const ed = vscode.window.activeTextEditor;
			if (!ed || ed.selection.isEmpty) {
				void vscode.window.showWarningMessage('No active editor selection to attach.');
				return;
			}
			const text = ed.document.getText(ed.selection);
			const rel = vscode.workspace.asRelativePath(ed.document.uri, false).replace(/\\/g, '/');
			this.addPendingAttachments([
				{
					id: randomBytes(8).toString('hex'),
					kind: 'text',
					label: `${path.basename(rel) || 'selection'} (selection)`,
					path: rel,
					text: text.slice(0, 12_000),
				},
			]);
			this.pushConfig();
			return;
		}
		if (item.kind === 'file' && item.path) {
			const root = this._bridge.getWorkspaceRoot();
			if (!root) return;
			const uri = vscode.Uri.file(path.join(root, item.path.replace(/\//g, path.sep)));
			const attached = await attachmentsFromUris([uri], this.canAttachImages());
			this.addPendingAttachments(attached);
			this.pushConfig();
			return;
		}
		if (item.kind === 'folder' && item.path) {
			const root = this._bridge.getWorkspaceRoot();
			if (!root) return;
			const folderUri = vscode.Uri.file(path.join(root, item.path.replace(/\//g, path.sep)));
			const uris: vscode.Uri[] = [];
			const walk = async (dir: vscode.Uri, depth: number): Promise<void> => {
				if (uris.length >= folderFileCap() || depth > 3) return;
				let entries: [string, vscode.FileType][];
				try {
					entries = await vscode.workspace.fs.readDirectory(dir);
				} catch {
					return;
				}
				for (const [name, typ] of entries) {
					if (uris.length >= folderFileCap()) break;
					if (name === 'node_modules' || name === '.git' || name === 'bin' || name === 'obj') continue;
					const child = vscode.Uri.joinPath(dir, name);
					if (typ & vscode.FileType.Directory) await walk(child, depth + 1);
					else if (typ & vscode.FileType.File) uris.push(child);
				}
			};
			await walk(folderUri, 0);
			const attached = await attachmentsFromUris(uris, this.canAttachImages());
			this.addPendingAttachments(attached);
			this.pushConfig();
		}
	}

	private pushActivity(event: AgentActivityEvent) {
		// Thoughts are shown in the Reasoning accordion on the assistant message.
		if (event.kind === 'thought') {
			if (event.detail) {
				this._turnReasoning = this._turnReasoning
					? `${this._turnReasoning}\n\n${event.detail}`
					: event.detail;
			}
			const thoughtId = event.toolCallId || `thought:${this._currentTurn}:${this._timeline.length}`;
			this.upsertTimelineItem({
				id: thoughtId,
				kind: 'thought',
				label: 'Thought',
				detail: event.detail || this._turnReasoning,
				toolCallId: thoughtId,
				toolStatus: 'ok',
				durationMs: event.durationMs,
			});
			return;
		}
		if (event.kind === 'prose') {
			this.upsertTimelineItem({
				id: event.toolCallId || `prose:${this._currentTurn}:${Date.now()}`,
				kind: 'prose',
				label: event.label,
				detail: event.detail,
				toolCallId: event.toolCallId,
				toolStatus: 'ok',
			});
			return;
		}
		if (event.kind === 'protocol') return;

		const label = String(event.label || '').trim();
		if (event.kind === 'checkpoint' && !event.attention && isProtocolNoiseLabel(label)) {
			return;
		}

		if (event.kind === 'thinking' || event.kind === 'compact' || event.kind === 'context') {
			const compactLabel =
				event.kind === 'compact'
					? compactionActivityLabel(event.toolStatus, label)
					: undefined;
			if (event.kind === 'thinking') {
				const toolRunning = this._timeline.some(
					t => t.turn === this._currentTurn && t.toolStatus === 'running'
				);
				if (!toolRunning) this.setPendingLiveStatus('Thinking');
			}
			this.upsertTimelineItem({
				id: phaseActivityId(event.kind, event.toolCallId),
				kind: event.kind,
				harness: isHarnessActivity(event),
				label:
					compactLabel ||
					label ||
					(event.kind === 'context' ? 'Gathering context…' : 'Thinking…'),
				detail: event.detail,
				toolCallId: phaseActivityId(event.kind, event.toolCallId),
				toolStatus: event.toolStatus || 'ok',
				target: event.target,
				path: event.path,
			});
			return;
		}

		if (event.kind === 'checkpoint') {
			this.upsertTimelineItem({
				id: event.toolCallId || `checkpoint:${label.slice(0, 40)}:${this._currentTurn}`,
				harness: isHarnessActivity(event),
				kind: 'checkpoint',
				label,
				detail: event.detail,
				toolCallId: event.toolCallId,
				toolStatus: 'ok',
				target: event.target,
				path: event.path,
				attention: event.attention === true,
			});
			return;
		}

		if (event.kind === 'tool') {
			const toolLabel = label || `Running ${event.tool || 'tool'}…`;
			// Keep the concrete step after ok/failed — never reset to generic Thinking.
			// A running tool is the current row; clear the wait line so it does not linger.
			if (event.toolStatus === 'running') {
				this.setPendingLiveStatus('');
			}
			if (event.toolCallId) {
				this.upsertTimelineItem({
					id: event.toolCallId,
					kind: 'tool',
					label: toolLabel,
					detail: event.detail,
					tool: event.tool,
					success: event.success,
					toolCallId: event.toolCallId,
					toolStatus: event.toolStatus,
					target: event.target,
					path: event.path,
					description: event.description,
				});
				return;
			}
		}

		this.upsertTimelineItem({
			id: event.toolCallId || `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
			harness: isHarnessActivity(event),
			kind: event.kind,
			label,
			detail: event.detail,
			tool: event.tool,
			success: event.success,
			toolCallId: event.toolCallId,
			toolStatus: event.toolStatus,
			target: event.target,
			path: event.path,
			description: event.description,
		});
	}

	private upsertTimelineItem(
		item: Omit<TimelineItem, 'ts' | 'turn'> & { turn?: number; ts?: number }
	): void {
		const id = item.id;
		const existing = this._timeline.find(
			t => t.id === id || (item.toolCallId && t.toolCallId === item.toolCallId)
		);
		if (existing) {
			existing.label = item.label;
			existing.detail = item.detail;
			existing.success = item.success;
			existing.toolStatus = item.toolStatus;
			existing.tool = item.tool;
			existing.target = item.target;
			existing.path = item.path;
			existing.description = item.description;
			existing.durationMs = item.durationMs;
			existing.kind = item.kind;
			existing.harness = item.harness;
			existing.attention = item.attention;
			existing.ts = Date.now();
			existing.turn = this._currentTurn;
			this.updateView();
			return;
		}
		this._timeline.push({
			id,
			kind: item.kind,
			harness: item.harness,
			attention: item.attention,
			label: item.label,
			detail: item.detail,
			tool: item.tool,
			success: item.success,
			toolCallId: item.toolCallId || id,
			toolStatus: item.toolStatus,
			target: item.target,
			path: item.path,
			description: item.description,
			durationMs: item.durationMs,
			turn: this._currentTurn,
			ts: Date.now(),
		});
		if (this._timeline.length > 120) {
			this._timeline = this._timeline.slice(-120);
		}
		this.updateView();
	}

	/** Edits already allowed by policy need no per-file Accept/Reject; Undo All stays. */
	private editsAutoApproved(): boolean {
		if (this._permissions === 'allowAll') return true;
		try {
			return getApprovalPolicy().isAutoApproved('edit');
		} catch {
			return false;
		}
	}

	private async refreshEditSummary(): Promise<void> {
		try {
			const summary = await getEditJournal().summary(p => this._bridge.readRaw(p));
			this._editSummary = summary.files > 0 ? summary : null;
		} catch {
			this._editSummary = null;
		}
		this.pushConfig();
	}

	private async undoAllEdits(): Promise<void> {
		if (this._running) {
			void vscode.window.showWarningMessage('Stop the agent before undoing edits.');
			return;
		}
		const n = await getEditJournal().undoAllPending({
			write: (p, c) => this._bridge.writeRaw(p, c),
			delete: p => this._bridge.deleteRaw(p),
			readRaw: p => this._bridge.readRaw(p),
		});
		await this.refreshEditSummary();
		void vscode.window.showInformationMessage(
			n > 0 ? `Reverted ${n} file(s).` : 'No pending edits to undo.'
		);
	}

	private async acceptEditPath(relPath: string): Promise<void> {
		const rel = String(relPath || '').replace(/\\/g, '/').trim();
		if (!rel) return;
		getEditJournal().acceptPath(rel);
		await this.refreshEditSummary();
	}

	private async rejectEditPath(relPath: string): Promise<void> {
		const rel = String(relPath || '').replace(/\\/g, '/').trim();
		if (!rel) return;
		if (this._running) {
			void vscode.window.showWarningMessage('Stop the agent before rejecting edits.');
			return;
		}
		await getEditJournal().revertPath(rel, {
			write: (p, c) => this._bridge.writeRaw(p, c),
			delete: p => this._bridge.deleteRaw(p),
		});
		await this.refreshEditSummary();
	}

	private async reviewPendingEdits(): Promise<void> {
		const pending = getEditJournal().listPending();
		if (!pending.length) {
			void vscode.window.showInformationMessage('No pending edits to review.');
			return;
		}
		const byPath = new Map<string, (typeof pending)[0]>();
		for (const e of pending) {
			if (!byPath.has(e.path)) byPath.set(e.path, e);
		}
		const paths = [...byPath.keys()];
		const pick = await vscode.window.showQuickPick(
			[
				{ label: '$(diff) Review all diffs', id: 'all' as const },
				...paths.map(p => ({
					label: p,
					description: 'Accept or revert this file',
					id: p,
				})),
			],
			{ title: 'Pending agent edits' }
		);
		if (!pick) return;
		if (pick.id === 'all') {
			for (const e of byPath.values()) {
				const abs = absFromRel(e.path);
				const left = OriginalContentProvider.uriFor(e.path);
				const right = vscode.Uri.file(abs);
				await vscode.commands.executeCommand(
					'vscode.diff',
					left,
					right,
					`${e.path} (original ↔ current)`
				);
			}
			return;
		}
		const action = await vscode.window.showQuickPick(
			[
				{ label: '$(check) Accept this file', id: 'accept' as const },
				{ label: '$(discard) Revert this file', id: 'revert' as const },
				{ label: '$(diff) Open diff', id: 'diff' as const },
			],
			{ title: pick.id }
		);
		if (!action) return;
		if (action.id === 'accept') {
			getEditJournal().acceptPath(pick.id);
			await this.refreshEditSummary();
			void vscode.window.showInformationMessage(`Accepted ${pick.id}`);
			return;
		}
		if (action.id === 'revert') {
			await getEditJournal().revertPath(pick.id, {
				write: (p, c) => this._bridge.writeRaw(p, c),
				delete: p => this._bridge.deleteRaw(p),
			});
			await this.refreshEditSummary();
			void vscode.window.showInformationMessage(`Reverted ${pick.id}`);
			return;
		}
		const abs = absFromRel(pick.id);
		await vscode.commands.executeCommand(
			'vscode.diff',
			OriginalContentProvider.uriFor(pick.id),
			vscode.Uri.file(abs),
			`${pick.id} (original ↔ current)`
		);
	}

	private async restoreCheckpoint(messageIndex: number): Promise<void> {
		if (this._running) {
			void vscode.window.showWarningMessage('Stop the agent before restoring a checkpoint.');
			return;
		}
		if (!Number.isFinite(messageIndex) || messageIndex < 0 || messageIndex >= this._messages.length) {
			void vscode.window.showWarningMessage('Could not find that message to restore.');
			return;
		}
		const msg = this._messages[messageIndex];
		if (msg.role !== 'user') {
			void vscode.window.showWarningMessage('Restore checkpoint only works on your messages.');
			return;
		}

		let diverged: string[] = [];
		try {
			diverged = await getEditJournal().divergedPaths(p => this._bridge.readRaw(p));
		} catch {
			diverged = [];
		}
		const divergedNote = diverged.length
			? ` These files changed after the agent wrote them and will be overwritten: ${diverged.slice(0, 8).join(', ')}.`
			: '';
		const confirm = await vscode.window.showWarningMessage(
			`Restore checkpoint? File edits from this turn onward will be reverted and later chat messages removed. Your prompt will return to the input box.${divergedNote}`,
			{ modal: true },
			'Restore'
		);
		if (confirm !== 'Restore') return;

		const userTurn =
			this._messages.slice(0, messageIndex + 1).filter(m => m.role === 'user').length - 1;
		// Prefer the short user-visible prompt (strip attachment blocks).
		const promptText = msg.content.split(/\n\n(?:Attached |Images:|---)/)[0]?.trim() || msg.content;

		try {
			await getEditJournal().revertTurns(Math.max(0, userTurn), {
				write: (p, c) => this._bridge.writeRaw(p, c),
				delete: p => this._bridge.deleteRaw(p),
				readRaw: p => this._bridge.readRaw(p),
			});
		} catch (err) {
			void vscode.window.showErrorMessage(
				`Could not revert files: ${err instanceof Error ? err.message : String(err)}`
			);
		}

		if (this._currentSessionId) {
			const stored = this._sessions.get(this._currentSessionId);
			const storedIndex = stored
				? storedIndexForVisibleMessage(stored.messages, messageIndex, stored.toolTraces ?? [])
				: messageIndex;
			await this._sessions.truncateFrom(this._currentSessionId, storedIndex);
		}

		this._messages = this._messages.slice(0, messageIndex);
		this._timeline = this._timeline.filter(
			t => t.turn !== undefined && t.turn !== null && t.turn < userTurn
		);
		this._currentTurn = Math.max(0, userTurn - 1);
		this._cancelled = false;
		await this.refreshEditSummary();
		this.updateView();
		this.pushConfig();
		void this._view?.webview.postMessage({ type: 'restorePrompt', text: promptText });
		void vscode.window.showInformationMessage('Checkpoint restored — prompt is back in the input box.');
	}

	/** Bridge view for this run: its edits carry the session id and lease paths against the other tab. */
	private turnBridge(): VSCodeAIBridge {
		const run = this.activeRun();
		if (run.toolBridge) return run.toolBridge;
		const sessionId = run.sessionId;
		if (!sessionId) return this._bridge;
		const title = this._sessions.get(sessionId)?.title || sessionId;
		setLeaseOwnerTitle(sessionId, title);
		run.toolBridge = this._bridge.withJournal(
			getEditJournal().recorder(sessionId, run.currentTurn),
			sessionId
		);
		return run.toolBridge;
	}

	private async executeLocalAgent(
		task: string,
		images: Array<{ mime: string; dataUrl: string; label?: string }> = []
	): Promise<string> {
		const root = this._bridge.getWorkspaceRoot();
		let { server, model } = this._store.getActiveSelection();

		if (!root) {
			return [
				`No workspace folder is open.`,
				``,
				`Open a project folder first (File → Open Folder, or Command Palette → CodeForge AI: Open Workspace Folder).`,
				`Then: pick a model → optional Settings → Benchmark calibrate → send your first task.`,
				`Shell, list, write, and retrieve need a workspace root.`,
			].join('\n');
		}

		if (this._currentSessionId && workerOwnsSession(this._currentSessionId)) {
			return 'A local worker already owns this session. Reopen the chat after it finishes.';
		}

		if (!server) {
			return [
				`No AI server configured.`,
				`Workspace: ${root}`,
				``,
				`Add a server in Settings (⚙) or Command Palette → CodeForge AI: Settings.`,
				`Then pick a model with the chip above. Optional: Settings → Benchmark to calibrate weak vs strong.`,
			].join('\n');
		}

		// A turn with image attachments must run against an image-capable model.
		// Resolve that automatically — same server if it already has one, otherwise
		// the first other configured, enabled server that does — before anything
		// below picks provider/apiKey/baseUrl/model for this call. A local setup
		// commonly keeps only one model process up at a time, so the resolved
		// server may be configured but not actually running right now: probe it
		// and drop the image (not the whole turn) rather than fail on a server
		// that isn't there to answer.
		if (images.length > 0) {
			const state = this._store.getState();
			const route = await resolveReachableVisionRoute(state, server.id, model);
			if (!route) {
				this._pendingImages = [];
				images = [];
				void vscode.window.showWarningMessage(
					'No vision-capable model is reachable right now — sending this turn without the attached image(s).'
				);
			} else if (!route.sameAsActive) {
				const routed = state.servers.find(s => s.id === route.serverId);
				if (routed) {
					this.setPendingLiveStatus(
						routed.id === server.id
							? `Using ${route.model} for the attached image…`
							: `Routing attached image to ${routed.name} (${route.model})…`
					);
					server = routed;
					model = route.model;
				}
			}
		}

		const provider = server.kind;
		const apiKey = server.apiKey ?? '';
		const activeModel = model ?? server.models[0] ?? '';
		const baseUrl =
			server.baseUrl ||
			(provider === 'ollama' ? 'http://localhost:11434/v1' : '');

		if (!activeModel) {
			return [
				`Server "${server.name}" has no model selected.`,
				`Open Settings → add or fetch models, then pick one in the model chip.`,
			].join('\n');
		}

		const numCtx = await this.resolveNumCtx(server.id, server.numCtx, activeModel, baseUrl, apiKey);

		if (this._mode === 'ask') {
			if (!apiKey && provider !== 'ollama' && provider !== 'lmstudio' && provider !== 'vllm') {
				return [
					`Ask mode — add an API key for ${server.name} in Settings.`,
					`Workspace: ${root ?? '(none)'}`,
				].join('\n');
			}
			const weakAsk = this.detectWeakHarness(server, activeModel);
			return runAgentWithTools({
				bridge: this.turnBridge(),
				provider,
				apiKey,
				model: activeModel,
				baseUrl,
				workspaceRoot: root,
				task,
				images,
				history: this.getHistoryForLlm(),
				cancelled: () => this._cancelled,
				abortSignal: this._abort?.signal,
				numCtx,
				forceJson: server.forceJson === true,
				sampling: server.sampling,
				serverId: server.id,
				onStatus: (text, visibility) => this.acceptLoopStatus(text, visibility),
				onStreamingText: text => this.pushStreamingText(text),
				onActivity: ev => this.observeActivity(ev),
				onLoopExit: exit => {
					this._lastLoopExit = exit;
				},
				onContextBadge: badge => {
					this._contextBadge = badge;
					this.pushConfig();
				},
				onContextUsage: usage => {
					this._contextUsage = usage;
					this.pushConfig();
				},
				onTurnMetrics: metrics => this.applyTurnMetrics(metrics),
				drainSteering: () => this.takeSteering(),
				steeringPending: () => this._queue.hasSteering(),
				beginSteerRound: () => this.beginSteerRound(),
				sessionStore: this._sessions,
				sessionId: this._currentSessionId,
				sessionTitle: this._sessions.get(this._currentSessionId ?? '')?.title,
				turnIndex: this._currentTurn,
				editorContext: this.editorTurnContext(),
				maxSteps: readAiPref<number>('agentCheckpointSteps', 30),
				hardCap: 40,
				weakProfile: weakAsk,
				askMode: true,
			});
		}

		if (this._mode === 'explore') {
			if (!apiKey && provider !== 'ollama' && provider !== 'lmstudio' && provider !== 'vllm') {
				return [
					`Explore mode — add an API key for ${server.name} in Settings.`,
					`Workspace: ${root ?? '(none)'}`,
				].join('\n');
			}
			const weakExplore = this.detectWeakHarness(server, activeModel);
			return runAgentWithTools({
				bridge: this.turnBridge(),
				provider,
				apiKey,
				model: activeModel,
				baseUrl,
				workspaceRoot: root,
				task,
				images,
				history: this.getHistoryForLlm(),
				cancelled: () => this._cancelled,
				abortSignal: this._abort?.signal,
				numCtx,
				forceJson: server.forceJson === true,
				sampling: server.sampling,
				serverId: server.id,
				onStatus: (text, visibility) => this.acceptLoopStatus(text, visibility),
				onStreamingText: text => this.pushStreamingText(text),
				onActivity: ev => this.observeActivity(ev),
				onLoopExit: exit => {
					this._lastLoopExit = exit;
				},
				onContextBadge: badge => {
					this._contextBadge = badge;
					this.pushConfig();
				},
				onContextUsage: usage => {
					this._contextUsage = usage;
					this.pushConfig();
				},
				onTurnMetrics: metrics => this.applyTurnMetrics(metrics),
				drainSteering: () => this.takeSteering(),
				steeringPending: () => this._queue.hasSteering(),
				beginSteerRound: () => this.beginSteerRound(),
				sessionStore: this._sessions,
				sessionId: this._currentSessionId,
				sessionTitle: this._sessions.get(this._currentSessionId ?? '')?.title,
				turnIndex: this._currentTurn,
				editorContext: this.editorTurnContext(),
				maxSteps: readAiPref<number>('agentCheckpointSteps', 30),
				hardCap: 40,
				weakProfile: weakExplore,
				exploreOnly: true,
			});
		}

		const weakProfile = this.detectWeakHarness(server, activeModel);
		this._weakHarness = weakProfile;
		this.pushConfig();

		if (this._mode === 'plan') {
			return runAgentWithTools({
				bridge: this.turnBridge(),
				provider,
				apiKey,
				model: activeModel,
				baseUrl,
				workspaceRoot: root,
				task,
				images,
				history: this.getHistoryForLlm(),
				cancelled: () => this._cancelled,
				abortSignal: this._abort?.signal,
				numCtx,
				forceJson: server.forceJson === true,
				sampling: server.sampling,
				serverId: server.id,
				onStatus: (text, visibility) => this.acceptLoopStatus(text, visibility),
				onStreamingText: text => this.pushStreamingText(text),
				onActivity: ev => this.observeActivity(ev),
				onLoopExit: exit => {
					this._lastLoopExit = exit;
				},
				onContextBadge: badge => {
					this._contextBadge = badge;
					this.pushConfig();
				},
				onContextUsage: usage => {
					this._contextUsage = usage;
					this.pushConfig();
				},
				onTurnMetrics: metrics => this.applyTurnMetrics(metrics),
				drainSteering: () => this.takeSteering(),
				steeringPending: () => this._queue.hasSteering(),
				beginSteerRound: () => this.beginSteerRound(),
				onTaskUpdate: this._onTaskUpdate,
				sessionStore: this._sessions,
				sessionId: this._currentSessionId,
				sessionTitle: this._sessions.get(this._currentSessionId ?? '')?.title,
				turnIndex: this._currentTurn,
				editorContext: this.editorTurnContext(),
				maxSteps: readAiPref<number>('agentCheckpointSteps', 30),
				hardCap: readAiPref<number>('agentHardCap', 100),
				weakProfile,
				planMode: true,
			});
		}

		// No keyword shortcuts that bypass the agent: Portuguese "lista"/"listar" contains
		// "list", so phrases like "lista … nesta pasta" used to dump the workspace root.

		if (!apiKey && provider !== 'ollama' && provider !== 'lmstudio' && provider !== 'vllm') {
			return [
				`Server "${server.name}" needs an API key.`,
				`Open Settings (⚙) → enter the key → Save.`,
				``,
				`Without a key you can still try:`,
				`· list files`,
				`· read README.md`,
				`· search TODO`,
			].join('\n');
		}

		const runKind = this._runKind;
		this._runKind = undefined;
		const agentOpts: AgentLoopOptions = {
			bridge: this.turnBridge(),
			provider,
			apiKey,
			model: activeModel,
			baseUrl,
			workspaceRoot: root,
			task,
			images,
			visionCapable:
				images.length > 0 ||
				visionModelsForServer(server).includes(activeModel) ||
				modelLikelySupportsVision(server.kind, activeModel),
			history: this.getHistoryForLlm(),
			cancelled: () => this._cancelled,
			abortSignal: this._abort?.signal,
			numCtx,
			forceJson: server.forceJson === true,
			sampling: server.sampling,
			serverId: server.id,
			onStatus: (text, visibility) => this.acceptLoopStatus(text, visibility),
			onStreamingText: text => this.pushStreamingText(text),
			onActivity: ev => this.observeActivity(ev),
			onLoopExit: exit => {
				this._lastLoopExit = exit;
			},
			onContextBadge: badge => {
				this._contextBadge = badge;
				this.pushConfig();
			},
			onContextUsage: usage => {
				this._contextUsage = usage;
				this.pushConfig();
			},
			onTurnMetrics: metrics => this.applyTurnMetrics(metrics),
			drainSteering: () => this.takeSteering(),
			steeringPending: () => this._queue.hasSteering(),
			beginSteerRound: () => this.beginSteerRound(),
			onTaskUpdate: this._onTaskUpdate,
			sessionStore: this._sessions,
			sessionId: this._currentSessionId,
			sessionTitle: this._sessions.get(this._currentSessionId ?? '')?.title,
			turnIndex: this._currentTurn,
			editorContext: this.editorTurnContext(),
			maxSteps: readAiPref<number>('agentCheckpointSteps', 30),
			hardCap: readAiPref<number>('agentHardCap', 100),
			weakProfile,
			// A person reads each reply here and sends the next turn.
			humanInLoop: true,
		};
		if (runKind === 'review') {
			const reviewed = await runReviewPipeline(agentOpts, { forced: true });
			if (reviewed) return reviewed;
		}
		if (runKind !== 'review') {
			const orchestrated = await runOrchestrated(agentOpts, { forced: !!runKind });
			if (orchestrated) return orchestrated;
		}
		return runAgentWithTools(agentOpts);
	}

	private workspaceRelative(uri: vscode.Uri): string | undefined {
		if (uri.scheme !== 'file') return undefined;
		const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
		if (!root) return uri.fsPath;
		const rel = path.relative(root, uri.fsPath);
		if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return undefined;
		return rel.replace(/\\/g, '/');
	}

	private editorTurnContext(): AgentLoopOptions['editorContext'] {
		const open: string[] = [];
		for (const group of vscode.window.tabGroups.all) {
			for (const tab of group.tabs) {
				const input = tab.input as { uri?: vscode.Uri } | undefined;
				const uri = input && typeof input === 'object' && 'uri' in input ? input.uri : undefined;
				if (!uri) continue;
				const rel = this.workspaceRelative(uri);
				if (rel && !open.includes(rel)) open.push(rel);
			}
		}
		const editor = vscode.window.activeTextEditor;
		const active = editor ? this.workspaceRelative(editor.document.uri) : undefined;
		const selection =
			editor && !editor.selection.isEmpty ? editor.document.getText(editor.selection) : undefined;
		return {
			openFiles: open.slice(0, 20),
			recentFiles: this._recentFiles.filter(f => f !== active).slice(0, 10),
			activeFile: active,
			selection,
		};
	}

	private _onTaskUpdate?: (update: {
		id: string;
		name: string;
		status: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';
		model?: string;
		elapsed?: number;
		result?: string;
		subtasks?: Array<{
			id: string;
			name: string;
			status: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';
		}>;
	}) => void;

	setTaskUpdateHandler(handler: NonNullable<ChatViewProvider['_onTaskUpdate']>): void {
		this._onTaskUpdate = handler;
	}

	private getHistoryForLlm(): Array<{ role: 'user' | 'assistant'; content: string }> {
		const steers = this._timeline
			.filter(item => item.kind === 'steer')
			.map(item => ({
				turn: item.turn ?? 0,
				text: String(item.detail || item.label || ''),
			}));
		return llmVisibleHistory(this._messages, steers);
	}

	private async callLlm(
		task: string,
		provider: string,
		apiKey: string,
		root: string | undefined,
		_tools: boolean,
		model: string,
		baseUrl: string,
		history: Array<{ role: 'user' | 'assistant'; content: string }> = [],
		images: Array<{ mime: string; dataUrl: string; label?: string }> = []
	): Promise<string> {
		const resolvedBase =
			baseUrl ||
			(provider === 'ollama' ? 'http://localhost:11434/v1' : 'https://api.openai.com/v1');

		const systemBase = `You are CodeForge Ask mode. Answer questions about the workspace (${root ?? 'none'}) without proposing to run tools. Be concise. Use prior conversation context when the user says continue. Analyze attached images or links when present.`;
		const agents = await loadAgentsMdForPrompt();
		const system = agents ? `${systemBase}\n\n${agents}` : systemBase;

		if (provider === 'anthropic') {
			return this.callAnthropic(task, apiKey, model, system, history, images);
		}

		const userContent =
			images.length === 0
				? task
				: [
						{ type: 'text', text: task },
						...images.map(img => ({
							type: 'image_url',
							image_url: { url: img.dataUrl },
						})),
					];

		const url = `${resolvedBase.replace(/\/$/, '')}/chat/completions`;
		const response = await fetch(url, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				Accept: 'text/event-stream, application/json',
				...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
			},
			signal: this._abort?.signal,
			body: JSON.stringify({
				model: provider === 'ollama' ? model || 'llama3.2' : model,
				messages: [
					{ role: 'system', content: system.length > 6000 ? system.slice(0, 6000) + '\n…' : system },
					...history,
					{ role: 'user', content: userContent },
				],
				temperature: 0.2,
				stream: true,
				stream_options: { include_usage: true },
				max_tokens: 2048,
			}),
		});

		if (!response.ok) {
			throw new Error(`LLM error ${response.status}: ${await response.text()}`);
		}

		const ctype = (response.headers.get('content-type') || '').toLowerCase();
		const { server: askServer } = this._store.getActiveSelection();
		const configured = askServer?.numCtx && askServer.numCtx > 0 ? askServer.numCtx : undefined;
		const slots = askServer ? cachedLlamaSlots(askServer.id, model) : undefined;
		const limit = effectiveContextBudget(configured, slots) ?? 0;

		if (response.body && (ctype.includes('event-stream') || ctype.includes('octet-stream') || !ctype.includes('json'))) {
			const reader = (response.body as ReadableStream<Uint8Array>).getReader();
			const decoder = new TextDecoder();
			let buffer = '';
			let content = '';
			let lastUi = 0;
			let usage: { prompt_tokens?: number; input_tokens?: number } | undefined;
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				buffer += decoder.decode(value, { stream: true });
				const parts = buffer.split(/\r?\n/);
				buffer = parts.pop() ?? '';
				for (const line of parts) {
					const t = line.trim();
					if (!t.startsWith('data:')) continue;
					const payload = t.slice(5).trim();
					if (!payload || payload === '[DONE]') continue;
					try {
						const chunk = JSON.parse(payload) as {
							usage?: { prompt_tokens?: number; input_tokens?: number };
							choices?: Array<{ delta?: { content?: string }; message?: { content?: string } }>;
						};
						if (chunk.usage) usage = chunk.usage;
						const piece =
							chunk.choices?.[0]?.delta?.content ?? chunk.choices?.[0]?.message?.content ?? '';
						if (piece) {
							content += piece;
							const now = Date.now();
							if (now - lastUi >= 50) {
								lastUi = now;
								this.updateLastMessage('assistant', content, 'pending');
							}
						}
					} catch {
						/* skip */
					}
				}
			}
			const used = Number(usage?.prompt_tokens ?? usage?.input_tokens ?? 0) || 0;
			if (used > 0 && limit > 0) {
				this._contextUsage = { used, limit };
				this.pushConfig();
			}
			return content || '(empty response)';
		}

		const raw = await response.text();
		const trimmed = raw.trim();
		if (trimmed.startsWith('data:') || trimmed.startsWith(':')) {
			let content = '';
			for (const line of trimmed.split(/\r?\n/)) {
				const t = line.trim();
				if (!t.startsWith('data:')) continue;
				const payload = t.slice(5).trim();
				if (!payload || payload === '[DONE]') continue;
				try {
					const chunk = JSON.parse(payload) as {
						choices?: Array<{ delta?: { content?: string }; message?: { content?: string } }>;
					};
					content += chunk.choices?.[0]?.delta?.content ?? chunk.choices?.[0]?.message?.content ?? '';
				} catch {
					/* skip */
				}
			}
			return content || '(empty response)';
		}
		const data = JSON.parse(raw) as {
			choices?: Array<{ message?: { content?: string } }>;
			usage?: { prompt_tokens?: number; input_tokens?: number };
		};
		const used = Number(data.usage?.prompt_tokens ?? data.usage?.input_tokens ?? 0) || 0;
		if (used > 0 && limit > 0) {
			this._contextUsage = { used, limit };
			this.pushConfig();
		}
		return data.choices?.[0]?.message?.content ?? '(empty response)';
	}

	private async callAnthropic(
		task: string,
		apiKey: string,
		model: string,
		system: string,
		history: Array<{ role: 'user' | 'assistant'; content: string }> = [],
		images: Array<{ mime: string; dataUrl: string; label?: string }> = []
	): Promise<string> {
		const userContent =
			images.length === 0
				? task
				: [
						{ type: 'text', text: task },
						...images.map(img => {
							const m = /^data:([^;]+);base64,(.+)$/i.exec(img.dataUrl);
							if (m) {
								return {
									type: 'image',
									source: { type: 'base64', media_type: m[1], data: m[2] },
								};
							}
							return { type: 'image', source: { type: 'url', url: img.dataUrl } };
						}),
					];

		const response = await fetch('https://api.anthropic.com/v1/messages', {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				'x-api-key': apiKey,
				'anthropic-version': '2023-06-01',
			},
			signal: this._abort?.signal,
			body: JSON.stringify({
				model: model.includes('claude') ? model : 'claude-3-5-sonnet-20241022',
				max_tokens: 1024,
				system,
				messages: [...history, { role: 'user', content: userContent }],
			}),
		});

		if (!response.ok) {
			throw new Error(`Anthropic error ${response.status}: ${await response.text()}`);
		}

		const data = (await response.json()) as {
			content?: Array<{ type: string; text?: string }>;
		};
		return data.content?.find(c => c.type === 'text')?.text ?? '(empty response)';
	}

	private async handleUserMessage(text: string, mode?: AgentMode) {
		const slash = parseSlashInput(text);
		if (slash) {
			const handled = await this.dispatchSlash(slash.command, slash.args);
			if (handled) return;
		}
		await this.runTask(text, mode);
	}

	private async dispatchSlash(command: string, args: string): Promise<boolean> {
		switch (command) {
			case 'cards':
			case 'plan-run':
			case 'review': {
				if (this._running) {
					this.enqueueMessage(`/${command}${args ? ` ${args}` : ''}`);
					return true;
				}
				const fallback =
					command === 'cards'
						? 'Implement the cards in docs/ in dependency order.'
						: command === 'review'
							? 'Review the code in this workspace and find bugs.'
							: '';
				const task = args || fallback;
				if (!task) {
					this.addMessage('user', '/plan-run');
					this.addMessage('assistant', 'Usage: /plan-run <what to build>');
					return true;
				}
				this._runKind = command;
				await this.runTask(
					task,
					this._mode === 'ask' || this._mode === 'plan' || this._mode === 'explore'
						? 'agent'
						: undefined
				);
				return true;
			}
			case 'help':
				this.addMessage('user', '/help');
				this.addMessage('assistant', formatSlashHelp());
				return true;
			case 'clear':
				this.newChat();
				return true;
			case 'ask':
				await this.setMode('ask');
				this.addMessage('user', '/ask');
				this.addMessage(
					'assistant',
					'Switched to Ask mode — read/search/web tools only (no edits or shell).'
				);
				return true;
			case 'explore':
				await this.setMode('explore');
				this.addMessage('user', '/explore');
				this.addMessage(
					'assistant',
					'Switched to Explore mode — find in the repo (read/search/retrieve); no edits, shell, or oracle.'
				);
				return true;
			case 'plan':
				await this.setMode('plan');
				this.addMessage('user', '/plan');
				this.addMessage(
					'assistant',
					'Switched to Plan mode — explore the repo and save a wiki task-plan (no implementation writes).'
				);
				return true;
			case 'agent':
				await this.setMode('agent');
				await this.setPermissions('default');
				this.addMessage('user', '/agent');
				this.addMessage('assistant', 'Switched to Agent mode (Default permissions).');
				return true;
			case 'auto':
				await this.setMode('agent');
				await this.setPermissions('allowAll');
				this.addMessage('user', '/auto');
				this.addMessage('assistant', 'Allow all enabled for this session (Agent mode).');
				return true;
			case 'permissions': {
				const next = getApprovalPolicy().cyclePermissionLevel(this._permissions);
				await this.setPermissions(next);
				this.addMessage('user', '/permissions');
				this.addMessage(
					'assistant',
					`Permissions: ${next === 'allowAll' ? 'Allow all' : next === 'assisted' ? 'Assisted' : 'Default'}.`
				);
				return true;
			}
			case 'instructions':
				await this.runGenerateInstructions();
				return true;
			case 'goal': {
				this.addMessage('user', `/goal${args ? ` ${args}` : ''}`);
				const sessionId = this._currentSessionId ?? this._sessions.getActiveId();
				if (!sessionId) {
					this.addMessage('assistant', 'Open or start a chat before setting a goal.');
					return true;
				}
				if (!args) {
					const goal = this._sessions.get(sessionId)?.goal;
					this.addMessage(
						'assistant',
						goal?.status === 'open'
							? `Active goal: ${goal.text}`
							: goal?.status === 'blocked'
								? `Goal blocked: ${goal.text}`
								: 'No active goal.'
					);
					return true;
				}
				if (/^done$/i.test(args)) {
					await this._sessions.completeGoal(sessionId);
					this.addMessage('assistant', 'Goal marked done.');
					return true;
				}
				await this._sessions.setGoal(sessionId, args);
				this.addMessage('assistant', `Goal set: ${args}`);
				return true;
			}
			case 'worker': {
				this.addMessage('user', `/worker${args ? ` ${args}` : ''}`);
				const sessionId = this._currentSessionId ?? this._sessions.getActiveId();
				const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
				if (!sessionId || !root) {
					this.addMessage('assistant', 'Open a chat and a workspace folder before /worker.');
					return true;
				}
				const session = this._sessions.get(sessionId);
				const task = (args || session?.task || '').trim();
				if (!task) {
					this.addMessage('assistant', 'Usage: /worker <task>');
					return true;
				}
				const { server, model } = this._store.getActiveSelection();
				if (!server) {
					this.addMessage('assistant', 'Add a server before handing the session to the worker.');
					return true;
				}
				if (!this._context) {
					this.addMessage('assistant', 'NotRun: extension context is not ready.');
					return true;
				}
				const handed = handoffSessionToWorker({
					extensionPath: this._context.extensionPath,
					workspace: root,
					sessionId,
					task,
					serverId: server.id,
					apiKey: server.apiKey,
					model,
				});
				this.addMessage(
					'assistant',
					handed.ok
						? `Worker started (pid ${handed.pid}). Closing the IDE window does not stop it.`
						: handed.detail
				);
				return true;
			}
			case 'projects': {
				this.addMessage('user', `/projects${args ? ` ${args}` : ''}`);
				const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
				if (!root) {
					this.addMessage('assistant', 'Open a workspace folder before /projects.');
					return true;
				}
				const confirm = /^confirm\s+(\S+)$/i.exec(args);
				if (confirm) {
					const plan = readProjectPlan(root, confirm[1]);
					if (!plan) {
						this.addMessage('assistant', `No project plan ${confirm[1]}.`);
						return true;
					}
					const { server, model } = this._store.getActiveSelection();
					if (!server || !this._context) {
						this.addMessage('assistant', 'NotRun: add a server before starting coordinator threads.');
						return true;
					}
					const next = confirmPlan(plan);
					for (const thread of next.threads) {
						thread.folder = createThreadWorktree(root, `${next.id}-${thread.id}`);
					}
					writeProjectPlan(next);
					const started = await startConfirmedThreads(next, this.parallelLimit(), (thread, current) =>
						runThreadWorker({
							extensionPath: this._context!.extensionPath,
							workspace: thread.folder,
							task: `${current.objective}\n\nThread: ${thread.title}`,
							serverId: server.id,
							apiKey: server.apiKey,
							model,
						})
					);
					const finished = finishConfirmedPlan(started);
					const reports = finished.plan.threads
						.map(thread => `${thread.id} ${thread.status}: ${thread.report ?? ''}`.trim())
						.join('\n');
					const conflictText = finished.conflicts.length
						? `Unmerged: ${finished.conflicts.map(c => `${c.path} (${c.threads.join(', ')})`).join('; ')}`
						: `Merged ${finished.merged.length} path(s).`;
					this.addMessage(
						'assistant',
						[
							`Confirmed ${finished.plan.threads.length} thread(s).`,
							reports,
							conflictText,
							finished.oracle.ok ? 'Integrated oracle green.' : finished.oracle.log.trim(),
						].join('\n')
					);
					return true;
				}
				if (!args) {
					this.addMessage('assistant', 'Usage: /projects <thread title> | <thread title>');
					return true;
				}
				const titles = args.split('|').map(part => part.trim()).filter(Boolean);
				const plan: ProjectPlan = {
					id: `p${Date.now().toString(36)}`,
					objective: args,
					workspace: root,
					confirmed: false,
					threads: proposeThreads(args, titles),
				};
				writeProjectPlan(plan);
				this.addMessage(
					'assistant',
					`Proposed ${plan.threads.length} thread(s) as ${plan.id}. Confirm with /projects confirm ${plan.id}.`
				);
				return true;
			}
			case 'rename-chat': {
				this.addMessage('user', `/rename-chat${args ? ` ${args}` : ''}`);
				const sessionId = this._currentSessionId ?? this._sessions.getActiveId();
				if (!sessionId) {
					this.addMessage('assistant', 'Open or start a chat before renaming it.');
					return true;
				}
				if (!args) {
					this.addMessage('assistant', 'Usage: /rename-chat <title>');
					return true;
				}
				const session = await this._sessions.updateSessionTitle(sessionId, args);
				if (this._view && session) this._view.title = session.title.slice(0, 40);
				this.addMessage('assistant', session ? `Chat renamed to: ${session.title}` : 'Session not found.');
				return true;
			}
			case 'shell': {
				this.addMessage('user', `/shell${args ? ` ${args}` : ''}`);
				const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
				if (!root) {
					this.addMessage('assistant', 'Open a workspace folder before /shell.');
					return true;
				}
				const result = await runLiteralShell(args, root);
				this.addMessage('assistant', result.output);
				return true;
			}
			case 'loop': {
				this.addMessage('user', `/loop${args ? ` ${args}` : ''}`);
				const parsed = parseLoopArgs(args);
				if ('error' in parsed) {
					this.addMessage('assistant', parsed.error);
					return true;
				}
				if (parsed.stop) {
					if (this._loopTimer) clearInterval(this._loopTimer);
					this._loopTimer = undefined;
					this._loopPrompt = undefined;
					this.addMessage('assistant', 'Loop stopped.');
					return true;
				}
				if (this._loopTimer) clearInterval(this._loopTimer);
				this._loopPrompt = parsed.prompt;
				this._loopTimer = setInterval(() => {
					if (this._loopPrompt) void this.runTask(this._loopPrompt);
				}, parsed.intervalMs);
				this.addMessage(
					'assistant',
					`Loop started every ${Math.round((parsed.intervalMs ?? 0) / 1000)}s. /loop stop ends it.`
				);
				void this.runTask(parsed.prompt ?? '');
				return true;
			}
			case 'onboard': {
				this.addMessage('user', '/onboard');
				await this.runTask(
					'Onboard me to CodeForge. Ask which model I want, confirm the workspace folder, and ask for the first coding request. Keep it short.',
					'agent'
				);
				return true;
			}
			case 'review-bugbot': {
				this.addMessage('user', `/review-bugbot${args ? ` ${args}` : ''}`);
				await this.runTask(
					args ||
						'Review the current git diff for bugs. Call delegate_task with mode bugbot. Report findings with path and line.',
					'agent'
				);
				return true;
			}
			case 'review-security': {
				this.addMessage('user', `/review-security${args ? ` ${args}` : ''}`);
				await this.runTask(
					args ||
						'Review the current git diff for security issues. Call delegate_task with mode security-review. Report findings with path and line.',
					'agent'
				);
				return true;
			}
			default: {
				const ext = getSlashCommand(command);
				if (ext?.run) {
					this.addMessage('user', `/${command}${args ? ` ${args}` : ''}`);
					await ext.run(args);
					return true;
				}
				this.addMessage('user', `/${command}`);
				this.addMessage(
					'assistant',
					`Unknown command /${command}. Try /help for the list.`
				);
				return true;
			}
		}
	}

	private addMessage(
		role: 'user' | 'assistant',
		content: string,
		status?: string,
		extra?: { attachments?: ChatMessage['attachments']; llmContent?: string }
	) {
		const { model } = this._store.getActiveSelection();
		this._messages.push({
			role,
			content,
			status,
			timestamp: new Date(),
			model: role === 'assistant' ? model : undefined,
			...(extra?.attachments?.length ? { attachments: extra.attachments } : {}),
			...(extra?.llmContent && extra.llmContent !== content ? { llmContent: extra.llmContent } : {}),
		});
		this.updateView();
	}

	private updateLastMessage(
		role: 'user' | 'assistant',
		content: string,
		status?: string,
		extra?: { reasoning?: string; timings?: MessageTimings; continueAvailable?: boolean; checkpoint?: string }
	) {
		const lastIndex = this._messages.length - 1;
		if (lastIndex >= 0 && this._messages[lastIndex].role === role) {
			this._messages[lastIndex].content = content;
			this._messages[lastIndex].status = status;
			if (status !== 'pending') {
				delete this._messages[lastIndex].liveStatus;
			}
			if (extra?.reasoning !== undefined) {
				this._messages[lastIndex].reasoning = extra.reasoning;
			}
			if (extra?.timings !== undefined) {
				this._messages[lastIndex].timings = extra.timings;
			}
			if (extra?.continueAvailable) {
				this._messages[lastIndex].continueAvailable = true;
			} else {
				delete this._messages[lastIndex].continueAvailable;
			}
			if (extra?.checkpoint) {
				this._messages[lastIndex].checkpoint = extra.checkpoint;
			}
		}
		this.updateView();
	}

	/** Structured resume after step-budget exhaustion (Continue button — not text "continue"). */
	private async handleContinueTurn(): Promise<void> {
		if (this._running) return;
		const last = this._messages[this._messages.length - 1];
		if (last?.role === 'assistant') {
			delete last.continueAvailable;
			this.updateView();
		}
		await this.runTask(CONTINUE_TURN_PROMPT);
	}

	/**
	 * Muted live line while the agent works. Tool verbs stay short labels;
	 * streamed model prose becomes a brief narration (sense of motion on long turns).
	 * Cleared when the pending bubble leaves `pending` (see updateLastMessage).
	 */
	/**
	 * Live model prose for the in-flight assistant bubble. Throttled here so the webview
	 * re-renders at most ~20 times/s; the final reply replaces this when the turn settles.
	 */
	private pushStreamingText(text: string): void {
		const last = this._messages[this._messages.length - 1];
		if (!last || last.role !== 'assistant' || last.status !== 'pending') return;
		const next = stripCheckpointForChat(text);
		// An empty clear drops the preamble immediately, even inside the 50 ms throttle.
		if (!String(text ?? '').length) {
			if (last.content !== next) {
				last.content = next;
				this.updateView();
			}
			return;
		}
		const now = Date.now();
		if (now - this._lastStreamPaint < 50) return;
		this._lastStreamPaint = now;
		if (last.content === next) return;
		last.content = next;
		// Keep liveStatus — prosa must not hide the current step.
		this.updateView();
	}

	/**
	 * Loop status reaches the observer always. The chat wait line changes only for a
	 * model request (`chat`) and for an empty clear. Omitted visibility is `log`.
	 */
	private acceptLoopStatus(text: string, visibility?: 'chat' | 'log'): void {
		const vis = visibility ?? 'log';
		this._turnObserver?.onStatus(text, vis);
		if (vis !== 'chat' && String(text || '').trim()) return;
		this.applyLiveStatus(text);
	}

	private setPendingLiveStatus(text: string): void {
		this._turnObserver?.onStatus(text, 'chat');
		this.applyLiveStatus(text);
	}

	private applyLiveStatus(text: string): void {
		const last = this._messages[this._messages.length - 1];
		if (!last || last.role !== 'assistant' || last.status !== 'pending') return;
		// Empty string = turn finished — drop the Thinking… line (agentLoop signals this on return).
		if (!String(text || '').trim()) {
			this._liveStatusBase = '';
			delete last.liveStatus;
			this.updateView();
			return;
		}
		let cleaned = shortenLiveStatusLabel(text);
		if (!cleaned) return;
		if (
			!/^(Reading|Listing|Writing|Editing|Deleting|Renaming|Inspecting|Grepping|Searching|Running|Gathering|Lean|Repo|Web|Compacting|Checking|Thinking|Planning|Updating)\b/i.test(
				cleaned
			)
		) {
			cleaned = ChatViewProvider.liveNarrationSnippet(cleaned);
		}
		cleaned = cleaned.slice(0, 160);
		this._liveStatusBase = cleaned;
		this._lastStepAt = Date.now();
		if (last.liveStatus === cleaned) return;
		last.liveStatus = cleaned;
		this.updateView();
	}

	private startStallTimer(): void {
		this.stopStallTimer();
		this._lastStepAt = Date.now();
		const run = this.activeRun();
		this._stallTimer = setInterval(() => {
			this._runScope.run(run, () => this.tickStallSuffix());
		}, 1000);
	}

	private stopStallTimer(): void {
		if (this._stallTimer) {
			clearInterval(this._stallTimer);
			this._stallTimer = undefined;
		}
	}

	/** Stall time stays off the chat. The wait line is `Thinking`, with no `· Ns`. */
	private tickStallSuffix(): void {
		if (!this._running) return;
	}

	/** Last sentence / trailing clause of streamed model text for the live status line. */
	private static liveNarrationSnippet(text: string): string {
		const t = String(text || '')
			.replace(/\s+/g, ' ')
			.trim();
		if (!t) return 'Planning next moves';
		// Drop obvious tool-JSON / fence noise.
		if (/^[{[]/.test(t) || /^```/.test(t) || /"tool_calls"\s*:/.test(t)) {
			return 'Planning next moves';
		}
		const sentences = t.split(/(?<=[.!?…])\s+/).filter(Boolean);
		let pick = sentences.length ? sentences[sentences.length - 1] : t;
		if (pick.length < 16 && sentences.length > 1) {
			pick = sentences.slice(-2).join(' ');
		}
		// Prefer a trailing window when the model dumps a long paragraph without punctuation.
		if (pick.length > 140) {
			pick = '…' + pick.slice(-137).trimStart();
		}
		return pick || 'Planning next moves';
	}

	private applyTurnMetrics(metrics: {
		promptTokens?: number;
		completionTokens?: number;
		durationMs?: number;
		tokensPerSecond?: number;
		reasoning?: string;
	}): void {
		if (metrics.reasoning) {
			this._turnReasoning = metrics.reasoning;
		}
		if (
			metrics.promptTokens !== undefined ||
			metrics.completionTokens !== undefined ||
			metrics.durationMs !== undefined
		) {
			this._turnTimings = {
				promptTokens: metrics.promptTokens,
				completionTokens: metrics.completionTokens,
				durationMs: metrics.durationMs,
				tokensPerSecond: metrics.tokensPerSecond,
			};
		}
		const last = this._messages[this._messages.length - 1];
		if (last?.role === 'assistant') {
			if (this._turnReasoning) last.reasoning = this._turnReasoning;
			if (this._turnTimings) last.timings = this._turnTimings;
			this.updateView();
		}
	}

	private updateView() {
		if (!this.paintsHere()) return;
		if (this._view) {
			const collapseToolCards =
				readAiPref<boolean>('collapseToolCards', true) !== false;
			void this._view.webview.postMessage({
				type: 'updateMessages',
				messages: this._messages,
				timeline: this._timeline,
				collapseToolCards,
				busy: this._running,
			});
		}
	}

	private readOpenTabs(): string[] {
		const raw = this._context?.workspaceState.get<string[]>(OPEN_TABS_KEY) ?? [];
		return raw.filter(id => !!this._sessions.get(id));
	}

	private persistOpenTabs(): void {
		void this._context?.workspaceState.update(OPEN_TABS_KEY, this._openSessionIds);
	}

	private ensureOpenTab(id: string): void {
		if (!id) return;
		if (!this._openSessionIds.includes(id)) {
			this._openSessionIds.push(id);
			this.persistOpenTabs();
		}
	}

	private pushTabs(): void {
		if (!this.paintsHere() || !this._view) return;
		const open = this._openSessionIds
			.map(id => {
				const s = this._sessions.get(id);
				if (!s) return null;
				return { id: s.id, title: s.title || 'Chat' };
			})
			.filter((t): t is { id: string; title: string } => !!t);
		this._openSessionIds = open.map(t => t.id);
		this.persistOpenTabs();
		void this._view.webview.postMessage({
			type: 'tabs',
			open,
			active: this._currentSessionId,
			busy: this._running,
		});
	}

	private async switchTab(id: string): Promise<void> {
		if (!id || id === this._viewedSessionId) return;
		await this.loadSession(id);
	}

	private async closeTab(id: string): Promise<void> {
		if (!id) return;
		if (this.ensureRun(id).running) {
			void vscode.window.showWarningMessage('Stop the agent before closing this chat.');
			return;
		}
		const idx = this._openSessionIds.indexOf(id);
		if (idx < 0) return;
		this._openSessionIds.splice(idx, 1);
		this.persistOpenTabs();
		if (id === this._currentSessionId) {
			const next = this._openSessionIds[idx] ?? this._openSessionIds[idx - 1];
			if (next) {
				await this.loadSession(next);
			} else {
				this.newChat();
			}
		} else {
			this.pushTabs();
		}
	}

	private async branchAt(messageIndex: number): Promise<void> {
		if (this._running) {
			void vscode.window.showWarningMessage('Stop the agent before branching.');
			return;
		}
		if (!this._currentSessionId) {
			void vscode.window.showWarningMessage('Nothing to branch yet.');
			return;
		}
		const forked = await this._sessions.forkFrom(this._currentSessionId, messageIndex);
		if (!forked) {
			void vscode.window.showWarningMessage('Could not branch at that message.');
			return;
		}
		this.ensureOpenTab(forked.id);
		await this.loadSession(forked.id);
		void vscode.window.showInformationMessage(`Opened branch: ${forked.title}`);
	}

	private async regenerateAt(messageIndex: number): Promise<void> {
		if (this._running) {
			void vscode.window.showWarningMessage('Stop the agent before regenerating.');
			return;
		}
		if (
			!Number.isFinite(messageIndex) ||
			messageIndex < 0 ||
			messageIndex >= this._messages.length
		) {
			return;
		}
		const msg = this._messages[messageIndex];
		if (msg.role !== 'assistant') return;

		let userIndex = -1;
		for (let i = messageIndex - 1; i >= 0; i--) {
			if (this._messages[i].role === 'user') {
				userIndex = i;
				break;
			}
		}
		if (userIndex < 0) return;

		const promptText =
			this._messages[userIndex].content.split(/\n\n(?:Attached |Images:|---)/)[0]?.trim() ||
			this._messages[userIndex].content;
		const userTurn =
			this._messages.slice(0, userIndex + 1).filter(m => m.role === 'user').length - 1;

		if (this._currentSessionId) {
			const stored = this._sessions.get(this._currentSessionId);
			const storedIndex = stored
				? storedIndexForVisibleMessage(stored.messages, userIndex, stored.toolTraces ?? [])
				: userIndex;
			await this._sessions.truncateFrom(this._currentSessionId, storedIndex);
		}
		this._messages = this._messages.slice(0, userIndex);
		this._timeline = this._timeline.filter(
			t => t.turn !== undefined && t.turn !== null && t.turn < userTurn
		);
		this._currentTurn = Math.max(0, userTurn - 1);
		this.updateView();
		await this.runTask(promptText);
	}

	private async runPython(code: string): Promise<void> {
		this.stopPython();
		const trimmed = code.trim();
		const confirmRun =
			readAiPref<boolean>('confirmRunPython', false) === true;
		if (confirmRun) {
			const ok = await vscode.window.showWarningMessage(
				'Run this Python snippet from the chat?',
				{ modal: true },
				'Run'
			);
			if (ok !== 'Run') {
				void this._view?.webview.postMessage({
					type: 'pythonResult',
					ok: false,
					output: 'Run cancelled.',
				});
				return;
			}
		}
		if (!trimmed) {
			void this._view?.webview.postMessage({
				type: 'pythonResult',
				ok: false,
				output: 'No code to run.',
			});
			return;
		}
		const tmp = path.join(os.tmpdir(), `codeforge-py-${Date.now()}.py`);
		try {
			await fs.writeFile(tmp, trimmed, 'utf8');
		} catch (err) {
			void this._view?.webview.postMessage({
				type: 'pythonResult',
				ok: false,
				output: err instanceof Error ? err.message : String(err),
			});
			return;
		}

		const cmd = process.platform === 'win32' ? 'py' : 'python3';
		const args = process.platform === 'win32' ? ['-3', tmp] : [tmp];
		let proc: ChildProcessWithoutNullStreams;
		try {
			proc = spawn(cmd, args, {
				cwd: this._bridge.getWorkspaceRoot() || os.tmpdir(),
				env: process.env,
			});
		} catch {
			try {
				proc = spawn('python', [tmp], {
					cwd: this._bridge.getWorkspaceRoot() || os.tmpdir(),
					env: process.env,
				});
			} catch (err) {
				void this._view?.webview.postMessage({
					type: 'pythonResult',
					ok: false,
					output: err instanceof Error ? err.message : String(err),
				});
				void fs.unlink(tmp).catch(() => undefined);
				return;
			}
		}

		this._pythonProc = proc;
		void this._view?.webview.postMessage({ type: 'pythonStatus', running: true });
		let output = '';
		proc.stdout.on('data', (chunk: Buffer) => {
			output += chunk.toString();
			void this._view?.webview.postMessage({ type: 'pythonChunk', text: chunk.toString() });
		});
		proc.stderr.on('data', (chunk: Buffer) => {
			output += chunk.toString();
			void this._view?.webview.postMessage({ type: 'pythonChunk', text: chunk.toString() });
		});
		proc.on('close', code => {
			this._pythonProc = undefined;
			void fs.unlink(tmp).catch(() => undefined);
			void this._view?.webview.postMessage({
				type: 'pythonResult',
				ok: code === 0,
				output: output || `(exit ${code ?? '?'})`,
				exitCode: code,
			});
		});
		proc.on('error', err => {
			this._pythonProc = undefined;
			void fs.unlink(tmp).catch(() => undefined);
			void this._view?.webview.postMessage({
				type: 'pythonResult',
				ok: false,
				output: err.message,
			});
		});
	}

	private stopPython(): void {
		if (this._pythonProc) {
			try {
				this._pythonProc.kill();
			} catch {
				/* ignore */
			}
			this._pythonProc = undefined;
			void this._view?.webview.postMessage({
				type: 'pythonResult',
				ok: false,
				output: 'Stopped.',
			});
		}
	}

	private _getHtmlContent(): string {
		const webview = this._view!.webview;
		const asUri = (...parts: string[]) =>
			webview.asWebviewUri(vscode.Uri.joinPath(this._extensionUri, ...parts)).toString();
		const base = ['resources', 'webview'] as const;
		return getChatViewHtml({
			cspSource: webview.cspSource,
			cspNonce: randomBytes(16).toString('base64'),
			markedJs: asUri(...base, 'marked.umd.js'),
			hljsJs: asUri(...base, 'highlight.min.js'),
			dompurifyJs: asUri(...base, 'purify.min.js'),
			hljsCss: asUri(...base, 'github-dark.min.css'),
			katexJs: asUri(...base, 'katex.min.js'),
			katexCss: asUri(...base, 'katex.min.css'),
			katexAutoRenderJs: asUri(...base, 'katex-auto-render.min.js'),
			mermaidJs: asUri(...base, 'mermaid.min.js'),
		});
	}
}

/** Restore tool cards and the assistant messages that sat between them. */
export function timelineFromSession(session: ChatSession, lastTurn: number): TimelineItem[] {
	const traces = session.toolTraces || [];
	const byId = new Map(traces.map(trace => [trace.id, trace]));
	const used = new Set<string>();
	const items: TimelineItem[] = [];

	const toolItem = (trace: (typeof traces)[number]): TimelineItem => {
		if (trace.name === 'steer') {
			const text = String(trace.arguments?.text ?? trace.output ?? '').trim();
			return {
				id: trace.id,
				kind: 'steer',
				label: 'Steer',
				detail: text,
				tool: 'steer',
				toolCallId: trace.id,
				toolStatus: 'ok',
				turn: trace.turn ?? lastTurn,
				ts: Date.parse(trace.timestamp) || Date.now(),
			};
		}
		const args = trace.arguments || {};
		const command = String(args.command ?? '')
			.replace(/\s+/g, ' ')
			.trim();
		const primary = String(args.path ?? args.command ?? args.pattern ?? args.query ?? '')
			.replace(/\s+/g, ' ')
			.trim();
		const shell = trace.name === 'shell' || trace.name === 'dotnet';
		const sentence = String(args.description ?? '')
			.replace(/\s+/g, ' ')
			.trim();
		const label = shell
			? sentence || 'Ran command'
			: primary
				? `${trace.name} ${primary.slice(0, 72)}`
				: trace.name;
		const target = shell
			? command.slice(0, 160)
			: primary
				? primary.split(/[/\\]/).pop() || primary
				: undefined;
		return {
			id: trace.id,
			kind: 'tool',
			label,
			detail: String(trace.output || '')
				.replace(/\n*\(lesson —[\s\S]*$/i, '')
				.split(/\r?\n/)
				.filter(
					line =>
						line.trim() &&
						!/^cwd:\s/i.test(line) &&
						!/^sandbox:\s/i.test(line) &&
						!/^exit\s+\d+\s*$/i.test(line.trim())
				)
				.slice(0, 6)
				.join('\n')
				.slice(0, 400),
			tool: trace.name,
			toolCallId: trace.id,
			toolStatus: trace.success ? 'ok' : 'failed',
			success: trace.success,
			description: shell ? sentence || undefined : undefined,
			target: target || undefined,
			path: typeof args.path === 'string' ? args.path : undefined,
			turn: trace.turn ?? lastTurn,
			ts: Date.parse(trace.timestamp) || Date.now(),
		};
	};

	for (const entry of session.toolProtocol ?? []) {
		if (entry.role === 'assistant' && entry.toolCalls?.length) {
			const text = String(entry.content || '').trim();
			if (text) {
				items.push({
					id: `prose:${entry.turn}:${items.length}`,
					kind: 'prose',
					label: text.slice(0, 80),
					detail: text.slice(0, 12000),
					toolCallId: `prose:${entry.turn}:${items.length}`,
					toolStatus: 'ok',
					turn: entry.turn,
					ts: Date.now(),
				});
			}
			continue;
		}
		if (entry.role === 'tool' && entry.toolCallId) {
			const trace = byId.get(entry.toolCallId);
			if (!trace || used.has(trace.id)) continue;
			used.add(trace.id);
			items.push(toolItem(trace));
		}
	}
	for (const trace of traces) {
		if (used.has(trace.id)) continue;
		items.push(toolItem(trace));
	}
	return items.slice(-80);
}

/**
 * Sessions saved while a steer was appended as a user bubble have two user
 * messages in a row. Fold those extras into the previous turn.
 */
export function restoreSessionChat(session: ChatSession): {
	messages: ChatSession['messages'];
	timeline: TimelineItem[];
	lastTurn: number;
} {
	const folded = foldLegacySteerMessages(session.messages, session.toolTraces ?? []);
	const messages = folded.messages;
	const lastTurn = folded.lastTurn;
	const timeline = timelineFromSession(
		{
			...session,
			messages,
			toolTraces: remapLegacyTurns(session.toolTraces ?? [], folded.oldToNew),
			toolProtocol: remapLegacyTurns(session.toolProtocol ?? [], folded.oldToNew),
		},
		lastTurn
	);
	for (const steer of folded.steers) {
		const id = `steer:legacy:${steer.turn}:${timeline.length}`;
		timeline.push({
			id,
			kind: 'steer',
			label: 'Steer',
			detail: steer.text,
			toolCallId: id,
			toolStatus: 'ok',
			turn: steer.turn,
			ts: Date.parse(steer.timestamp) || Date.now(),
		});
	}
	return { messages, timeline, lastTurn };
}

/** Visible chat text for the next model turn. Tool protocol is joined later from the session. */
export function llmVisibleHistory(
	messages: Array<{
		role: 'user' | 'assistant';
		status?: string;
		content: string;
		llmContent?: string;
	}>,
	steers: Array<{ turn: number; text: string }> = []
): Array<{ role: 'user' | 'assistant'; content: string }> {
	const completed = messages.filter(m => m.status !== 'pending');
	const prior = completed.slice(0, -1);
	const byTurn = new Map<number, string[]>();
	for (const steer of steers) {
		const text = steer.text.trim();
		if (!text) continue;
		const list = byTurn.get(steer.turn) ?? [];
		list.push(text);
		byTurn.set(steer.turn, list);
	}
	let turn = -1;
	return prior.map(m => {
		if (m.role === 'user') turn += 1;
		let content = truncateForLlmHistory(m.llmContent ?? m.content);
		if (m.role === 'user') {
			const notes = byTurn.get(turn) ?? [];
			if (notes.length) content = `${content}\n\n${notes.join('\n\n')}`;
		}
		return { role: m.role, content };
	});
}

/** Strip operational footers / checkpoint dumps before sending chat history to the LLM. */
function truncateForLlmHistory(content: string): string {
	let text = stripOperationalFooter(content || '');
	// Drop leading bullet action logs if the whole message is just that
	if (/^Actions:\n/m.test(text) && text.length > 800 && !/\n\n/.test(text.slice(0, 200))) {
		text = text.split(/\n\n/)[0] ?? text;
	}
	// Checkpoint status blocks shown mid-run should not dominate
	if (/^### Checkpoint @ step/m.test(text) && text.length > 1200) {
		const first = text.split(/\n\n/)[0] ?? text;
		text = first.slice(0, 600);
	}
	return text;
}

function looksLikeContinue(text: string): boolean {
	return /^(poderia\s+)?(continuar|continua|prosseguir|seguir|continue)(\s+por\s+favor)?\??\.?$/i.test(
		text.trim()
	);
}

function normalizeMode(mode: unknown): AgentMode {
	if (mode === 'ask' || mode === 'plan' || mode === 'explore') return mode;
	// Legacy "auto" → agent (permissions handled separately).
	return 'agent';
}

function normalizePermissions(level: unknown): Permissions {
	if (level === 'assisted' || level === 'allowAll') return level;
	return 'default';
}

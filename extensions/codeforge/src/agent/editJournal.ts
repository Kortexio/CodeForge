/**
 * Tracks agent file edits per session/turn so the chat can Undo All, Review, and Restore checkpoint.
 * Shell-side edits are not recorded.
 */

import { createHash } from 'crypto';
import { EventEmitter } from 'events';
import * as path from 'path';
import type * as vscode from 'vscode';
import {
	deleteFileCheckpointsFromTurn,
	listFileCheckpoints,
	markFileCheckpointsAccepted,
	putBlob,
	readBlob,
	upsertFileCheckpoint,
} from '../storage/stateDb';
import { recordAddedLines } from './attribution';

export interface JournalFileEntry {
	/** Workspace-relative path (forward slashes). */
	path: string;
	/** Capture order across every journal in the process. A revert uses the earliest capture of a path. */
	seq: number;
	/** Content before first write in this turn; null when the file was created. */
	originalContent: string | null;
	turn: number;
	sessionId: string;
	kind: 'create' | 'modify' | 'delete';
}

export interface JournalSummary {
	files: number;
	added: number;
	removed: number;
	paths: string[];
}

let entrySeq = 0;

type ReadRaw = (filePath: string) => Promise<string | undefined>;
type WriteRaw = (filePath: string, content: string) => Promise<void>;
type DeleteRaw = (filePath: string) => Promise<void>;

/**
 * Where a run writes its captures. A run records with its own session and turn, so two runs
 * can write into one journal without sharing the view's context.
 */
export interface EditRecorder {
	recordBeforeWrite(filePath: string, readRaw: ReadRaw, opts?: { deleting?: boolean }): Promise<void>;
	rememberWritten(filePath: string, content: string): void;
}

export class EditJournal {
	private entries: JournalFileEntry[] = [];
	/** The session the panel is showing: listPending, accept, revertPath and summary read it. */
	private sessionId: string | null = null;
	private model: string | undefined;
	private turn = 0;
	/** Per session: turns whose pending bar has been accepted (implicit accept on next send). */
	private acceptedTurns = new Map<string, Set<number>>();
	/** Per session: paths accepted individually (other files in the same turn stay pending). */
	private acceptedPaths = new Map<string, Set<string>>();
	private readonly _emitter = new EventEmitter();
	/** Same call shape as vscode.Event: (listener) => Disposable. */
	readonly onDidChange = (listener: () => void): { dispose: () => void } => {
		this._emitter.on('change', listener);
		return { dispose: () => this._emitter.off('change', listener) };
	};
	private fireChange(): void {
		this._emitter.emit('change');
	}

	setContext(sessionId: string, turn: number): void {
		this.sessionId = sessionId;
		this.turn = turn;
	}

	setAttributionModel(model: string | undefined): void {
		this.model = model;
	}

	getTurn(): number {
		return this.turn;
	}

	getSessionId(): string | null {
		return this.sessionId;
	}

	/**
	 * Drops one session's captures (or the viewed session's when no id is given, or all of them
	 * when no session is viewed). Other sessions in the journal are left alone.
	 */
	clearSession(sessionId?: string): void {
		const sid = sessionId ?? this.sessionId;
		if (!sid) {
			this.entries = [];
			this.acceptedTurns.clear();
			this.acceptedPaths.clear();
			this.turn = 0;
			this.fireChange();
			return;
		}
		this.entries = this.entries.filter(e => e.sessionId !== sid);
		this.acceptedTurns.delete(sid);
		this.acceptedPaths.delete(sid);
		if (this.sessionId === sid) {
			this.sessionId = null;
			this.turn = 0;
		}
		this.fireChange();
	}

	/**
	 * Recorder for one run: its captures are stored under `sessionId` and `turn`, whatever the
	 * panel is showing. Used by the run's bridge so parallel runs do not share context.
	 */
	recorder(sessionId: string, turn: number): EditRecorder {
		return {
			recordBeforeWrite: (filePath, readRaw, opts) =>
				this.recordFor(sessionId, turn, filePath, readRaw, opts),
			rememberWritten: (filePath, content) => this.rememberFor(sessionId, turn, filePath, content),
		};
	}

	/**
	 * Capture original content once per path per turn, before the write/edit/delete. Records under
	 * the panel's session and turn; runs use `recorder()` instead.
	 */
	async recordBeforeWrite(
		filePath: string,
		readRaw: ReadRaw,
		opts?: { deleting?: boolean }
	): Promise<void> {
		if (!this.sessionId) return;
		await this.recordFor(this.sessionId, this.turn, filePath, readRaw, opts);
	}

	private async recordFor(
		sid: string,
		turn: number,
		filePath: string,
		readRaw: ReadRaw,
		opts?: { deleting?: boolean }
	): Promise<void> {
		const rel = normalizeRel(filePath);
		if (this.entries.some(e => e.sessionId === sid && e.turn === turn && e.path === rel)) {
			return;
		}
		const existing = await readRaw(filePath);
		const deleting = opts?.deleting === true;
		const kind: JournalFileEntry['kind'] = deleting
			? 'delete'
			: existing === undefined
				? 'create'
				: 'modify';
		this.entries.push({
			path: rel,
			seq: ++entrySeq,
			originalContent: existing === undefined ? null : existing,
			turn,
			sessionId: sid,
			kind,
		});
		this.persistEntry(this.entries[this.entries.length - 1]);
		this.fireChange();
	}

	/** Hash of the bytes the agent wrote, so a later restore can see user edits. */
	rememberWritten(filePath: string, content: string): void {
		if (!this.sessionId) return;
		this.rememberFor(this.sessionId, this.turn, filePath, content);
	}

	private rememberFor(sid: string, turn: number, filePath: string, content: string): void {
		const rel = normalizeRel(filePath);
		const entry = [...this.entries].reverse().find(e => e.sessionId === sid && e.path === rel && e.turn === turn);
		if (!entry) return;
		const afterHash = createHash('sha256').update(content).digest('hex');
		this.persistEntry(entry, afterHash);
		if (!diskCheckpointsEnabled()) return;
		try {
			recordAddedLines(entry.originalContent ?? '', content, rel, sid, this.model);
		} catch {
			/* attribution is a metric; the write already landed */
		}
	}

	private turnAccepted(sid: string, turn: number): boolean {
		return this.acceptedTurns.get(sid)?.has(turn) === true;
	}

	private pathAccepted(sid: string, rel: string): boolean {
		return this.acceptedPaths.get(sid)?.has(rel) === true;
	}

	private markTurnAccepted(sid: string, turn: number): void {
		let set = this.acceptedTurns.get(sid);
		if (!set) {
			set = new Set<number>();
			this.acceptedTurns.set(sid, set);
		}
		set.add(turn);
	}

	private markPathAccepted(sid: string, rel: string): void {
		let set = this.acceptedPaths.get(sid);
		if (!set) {
			set = new Set<string>();
			this.acceptedPaths.set(sid, set);
		}
		set.add(rel);
	}

	/**
	 * Reload captures after the IDE restarts. In-memory entries for this session are replaced.
	 */
	hydrate(sessionId: string): void {
		if (!diskCheckpointsEnabled()) return;
		let rows: ReturnType<typeof listFileCheckpoints> = [];
		try {
			rows = listFileCheckpoints(sessionId);
		} catch {
			return;
		}
		this.sessionId = sessionId;
		this.entries = this.entries.filter(e => e.sessionId !== sessionId);
		const acceptedTurns = new Set<number>();
		for (const row of rows) {
			const original = readBlob(row.blobHash);
			this.entries.push({
				path: row.path,
				seq: row.seq,
				originalContent: row.kind === 'create' ? null : original ?? '',
				turn: row.turn,
				sessionId,
				kind: row.kind,
			});
			if (row.accepted) acceptedTurns.add(row.turn);
			if (row.seq > entrySeq) entrySeq = row.seq;
		}
		this.acceptedTurns.set(sessionId, acceptedTurns);
		this.fireChange();
	}

	/** Paths whose current bytes are not the bytes the agent wrote. */
	async divergedPaths(readRaw: ReadRaw): Promise<string[]> {
		if (!this.sessionId || !diskCheckpointsEnabled()) return [];
		const rows = listFileCheckpoints(this.sessionId).filter(r => r.afterHash && !r.accepted);
		const diverged: string[] = [];
		for (const row of rows) {
			const current = await readRaw(row.path);
			const hash = createHash('sha256').update(current ?? '').digest('hex');
			if (current === undefined ? row.kind !== 'delete' : hash !== row.afterHash) diverged.push(row.path);
		}
		return diverged;
	}

	private persistEntry(entry: JournalFileEntry, afterHash?: string): void {
		if (!diskCheckpointsEnabled() || !entry.sessionId) return;
		try {
			const blobHash = putBlob(entry.originalContent ?? '');
			upsertFileCheckpoint({
				sessionId: entry.sessionId,
				turn: entry.turn,
				seq: entry.seq,
				path: entry.path,
				kind: entry.kind,
				blobHash,
				afterHash,
				accepted: this.turnAccepted(entry.sessionId, entry.turn) || this.pathAccepted(entry.sessionId, entry.path),
			});
		} catch {
			/* the in-memory journal still reverts this process */
		}
	}

	/** Paths this journal recorded (any state), in first-capture order. */
	recordedPaths(): string[] {
		return [...new Set(this.entries.map(e => e.path))];
	}

	/**
	 * Take the entries of a finished sub-run into the journal of `sessionId`, the parent run's
	 * session. It is passed explicitly: the panel may be showing another session by now. A path
	 * this journal already holds for the same turn keeps its earlier original: that capture is
	 * older than the sub-run's.
	 */
	absorb(child: EditJournal, sessionId: string | null | undefined): void {
		if (!sessionId || child === this) return;
		for (const e of child.entries) {
			const known = this.entries.some(
				x => x.sessionId === sessionId && x.turn === e.turn && x.path === e.path
			);
			if (known) continue;
			this.entries.push({ ...e, sessionId });
		}
		child.entries = [];
		this.fireChange();
	}

	/**
	 * Undo sub-runs that conflict or failed. Each path goes back to the original of the earliest
	 * capture among the given journals: a capture made before any of them wrote the path. Those
	 * journals are emptied; nothing merges from them.
	 */
	static async revertSubRuns(
		journals: EditJournal[],
		ops: { write: WriteRaw; delete: DeleteRaw }
	): Promise<number> {
		const earliest = new Map<string, JournalFileEntry>();
		for (const j of journals) {
			for (const e of j.entries) {
				const cur = earliest.get(e.path);
				if (!cur || e.seq < cur.seq) earliest.set(e.path, e);
			}
		}
		for (const e of earliest.values()) {
			if (e.originalContent === null) {
				try {
					await ops.delete(e.path);
				} catch {
					/* may already be gone */
				}
			} else {
				await ops.write(e.path, e.originalContent);
			}
		}
		for (const j of journals) {
			j.entries = [];
		}
		for (const j of journals) j.fireChange();
		return earliest.size;
	}

	/** Pending = turns not yet accepted, for the current session. */
	listPending(): JournalFileEntry[] {
		const sid = this.sessionId;
		if (!sid) return [];
		return this.entries.filter(
			e => e.sessionId === sid && !this.turnAccepted(sid, e.turn) && !this.pathAccepted(sid, e.path)
		);
	}

	listFromTurn(fromTurn: number): JournalFileEntry[] {
		if (!this.sessionId) return [];
		return this.entries.filter(e => e.sessionId === this.sessionId && e.turn >= fromTurn);
	}

	getOriginal(relPath: string, turn?: number): string | null | undefined {
		const rel = normalizeRel(relPath);
		const candidates = this.entries
			.filter(
				e =>
					e.path === rel &&
					(turn === undefined || e.turn === turn) &&
					(!this.sessionId || e.sessionId === this.sessionId)
			)
			.sort((a, b) => a.turn - b.turn);
		return candidates[0]?.originalContent;
	}

	async summary(readRaw: ReadRaw): Promise<JournalSummary> {
		const pending = this.listPending();
		const byPath = new Map<string, JournalFileEntry>();
		for (const e of pending) {
			if (!byPath.has(e.path)) byPath.set(e.path, e);
		}
		let added = 0;
		let removed = 0;
		for (const e of byPath.values()) {
			const current = await readRaw(e.path);
			const before = e.originalContent ?? '';
			const after = current ?? '';
			const diff = lineDiffCounts(before, after);
			added += diff.added;
			removed += diff.removed;
		}
		return {
			files: byPath.size,
			added,
			removed,
			paths: [...byPath.keys()],
		};
	}

	/** Mark all current pending turns as accepted (hides the bar). */
	accept(): void {
		const sid = this.sessionId;
		if (!sid) return;
		const turns = new Set(this.listPending().map(e => e.turn));
		for (const turn of turns) this.markTurnAccepted(sid, turn);
		if (diskCheckpointsEnabled()) {
			try {
				for (const turn of turns) markFileCheckpointsAccepted(sid, turn);
			} catch {
				/* in-memory accept still hides the bar */
			}
		}
		this.fireChange();
	}

	/** Accept pending edits for one path (other pending files stay reviewable). */
	acceptPath(relPath: string): void {
		const rel = normalizeRel(relPath);
		if (!this.sessionId) return;
		this.markPathAccepted(this.sessionId, rel);
		this.fireChange();
	}

	/** Revert a single pending path to its first captured original this session. */
	async revertPath(
		relPath: string,
		ops: { write: WriteRaw; delete: DeleteRaw }
	): Promise<boolean> {
		const rel = normalizeRel(relPath);
		if (!this.sessionId) return false;
		const sid = this.sessionId;
		const forPath = this.entries
			.filter(e => e.sessionId === sid && e.path === rel && !this.turnAccepted(sid, e.turn))
			.sort((a, b) => a.turn - b.turn);
		const first = forPath[0];
		if (!first) return false;
		if (first.originalContent === null) {
			try {
				await ops.delete(first.path);
			} catch {
				/* may already be gone */
			}
		} else {
			await ops.write(first.path, first.originalContent);
		}
		this.entries = this.entries.filter(e => !(e.sessionId === sid && e.path === rel));
		this.fireChange();
		return true;
	}

	/**
	 * Revert all edits from `fromTurn` onward (inclusive), newest first.
	 * Removes those journal entries afterward.
	 */
	async revertTurns(
		fromTurn: number,
		ops: { write: WriteRaw; delete: DeleteRaw; readRaw: ReadRaw }
	): Promise<number> {
		if (!this.sessionId) return 0;
		const sid = this.sessionId;
		const toRevert = this.entries
			.filter(e => e.sessionId === sid && e.turn >= fromTurn)
			.sort((a, b) => b.turn - a.turn || b.path.localeCompare(a.path));

		// First original per path in ascending turn order (for restore)
		const firstByPath = new Map<string, JournalFileEntry>();
		for (const e of [...toRevert].sort((a, b) => a.turn - b.turn)) {
			if (!firstByPath.has(e.path)) firstByPath.set(e.path, e);
		}

		for (const e of firstByPath.values()) {
			if (e.originalContent === null) {
				try {
					await ops.delete(e.path);
				} catch {
					/* may already be gone */
				}
			} else {
				await ops.write(e.path, e.originalContent);
			}
		}

		this.entries = this.entries.filter(e => !(e.sessionId === sid && e.turn >= fromTurn));
		if (diskCheckpointsEnabled()) {
			try { deleteFileCheckpointsFromTurn(sid, fromTurn); } catch { /* in-memory revert already happened */ }
		}
		const accepted = this.acceptedTurns.get(sid);
		if (accepted) {
			for (const t of [...accepted]) {
				if (t >= fromTurn) accepted.delete(t);
			}
		}
		this.fireChange();
		return firstByPath.size;
	}

	async undoAllPending(ops: { write: WriteRaw; delete: DeleteRaw; readRaw: ReadRaw }): Promise<number> {
		const pending = this.listPending();
		if (!pending.length) return 0;
		const minTurn = Math.min(...pending.map(e => e.turn));
		return this.revertTurns(minTurn, ops);
	}
}

function diskCheckpointsEnabled(): boolean {
	return !process.env.JEST_WORKER_ID || Boolean(process.env.CODEFORGE_HOME);
}

function workspaceRootFsPath(): string | undefined {
	try {
		// Lazy require so unit selftests can load EditJournal without vscode installed.
		// eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-var-requires
		const vs = require('vscode') as typeof import('vscode');
		return vs.workspace.workspaceFolders?.[0]?.uri.fsPath;
	} catch {
		return undefined;
	}
}

function normalizeRel(filePath: string): string {
	const root = workspaceRootFsPath();
	let p = filePath.replace(/\\/g, '/');
	if (root) {
		const rootNorm = root.replace(/\\/g, '/');
		if (p.toLowerCase().startsWith(rootNorm.toLowerCase() + '/') || p.toLowerCase() === rootNorm.toLowerCase()) {
			p = p.slice(rootNorm.length).replace(/^\//, '');
		}
	}
	return p.replace(/^\.\//, '');
}

function lineDiffCounts(before: string, after: string): { added: number; removed: number } {
	const a = before.split(/\r?\n/);
	const b = after.split(/\r?\n/);
	// Simple LCS-free heuristic: count line-length delta when one side empty, else abs diff of lengths.
	if (!before && after) return { added: b.length, removed: 0 };
	if (before && !after) return { added: 0, removed: a.length };
	const max = Math.max(a.length, b.length);
	let added = 0;
	let removed = 0;
	for (let i = 0; i < max; i++) {
		const left = a[i];
		const right = b[i];
		if (left === undefined) added++;
		else if (right === undefined) removed++;
		else if (left !== right) {
			added++;
			removed++;
		}
	}
	return { added, removed };
}

const ORIGINAL_SCHEME = 'codeforge-original';

export class OriginalContentProvider implements vscode.TextDocumentContentProvider {
	private readonly _onDidChange: vscode.EventEmitter<vscode.Uri>;
	readonly onDidChange: vscode.Event<vscode.Uri>;

	constructor(private readonly journal: EditJournal) {
		// eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-var-requires
		const vs = require('vscode') as typeof import('vscode');
		this._onDidChange = new vs.EventEmitter<vscode.Uri>();
		this.onDidChange = this._onDidChange.event;
	}

	provideTextDocumentContent(uri: vscode.Uri): string {
		const rel = decodeURIComponent(uri.path.replace(/^\//, ''));
		const original = this.journal.getOriginal(rel);
		if (original === undefined) return '';
		if (original === null) return '';
		return original;
	}

	static uriFor(relPath: string): vscode.Uri {
		// eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-var-requires
		const vs = require('vscode') as typeof import('vscode');
		return vs.Uri.from({
			scheme: ORIGINAL_SCHEME,
			path: '/' + relPath.replace(/\\/g, '/'),
		});
	}

	static get scheme(): string {
		return ORIGINAL_SCHEME;
	}
}

/** Shared journal used by the chat view and the workspace bridge. */
let sharedJournal: EditJournal | undefined;

export function getEditJournal(): EditJournal {
	if (!sharedJournal) {
		sharedJournal = new EditJournal();
	}
	return sharedJournal;
}

/** A journal for one sub-run. It records under its own session key until the parent absorbs it. */
export function createSubRunJournal(key: string, turn: number): EditJournal {
	const journal = new EditJournal();
	journal.setContext(key, turn);
	return journal;
}

export function initEditJournal(): EditJournal {
	sharedJournal = new EditJournal();
	return sharedJournal;
}

/** Absolute or relative path → workspace-relative for diffs. */
export function toWorkspaceRel(filePath: string): string {
	return normalizeRel(filePath);
}

export function absFromRel(relPath: string): string {
	const root = workspaceRootFsPath();
	if (!root) return relPath;
	if (path.isAbsolute(relPath)) return relPath;
	return path.join(root, relPath);
}

/**
 * Terminal snapshots under ~/.CodeForge/projects/<hash>/terminals/.
 * The model reads them with search/read. Output is capped and files expire.
 */

import * as fs from 'fs';
import * as path from 'path';
import { terminalsDir } from './environmentContext';

const MAX_BYTES = 200_000;
const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

export interface TerminalSnap {
	workspaceRoot: string;
	id: string;
	pid?: number;
	cwd: string;
	command: string;
	started: string;
	exitCode: number | null;
	running: boolean;
	output: string;
}

const latest = new Map<string, TerminalSnap>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const pruned = new Set<string>();

export function terminalSnapshotPath(workspaceRoot: string, id: string): string {
	const safe = id.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80) || 'terminal';
	return path.join(terminalsDir(workspaceRoot), `${safe}.txt`);
}

export function writeTerminalSnapshot(snap: TerminalSnap): void {
	const key = `${snap.workspaceRoot}|${snap.id}`;
	latest.set(key, snap);
	const pending = timers.get(key);
	if (pending) clearTimeout(pending);
	timers.delete(key);
	flush(key);
}

/** Coalesce writes while the process is still running. */
export function scheduleTerminalSnapshot(snap: TerminalSnap): void {
	const key = `${snap.workspaceRoot}|${snap.id}`;
	latest.set(key, snap);
	if (timers.has(key)) return;
	const timer = setTimeout(() => {
		timers.delete(key);
		flush(key);
	}, 1000);
	if (typeof timer.unref === 'function') timer.unref();
	timers.set(key, timer);
}

function flush(key: string): void {
	const snap = latest.get(key);
	if (!snap) return;
	try {
		const dir = terminalsDir(snap.workspaceRoot);
		fs.mkdirSync(dir, { recursive: true });
		pruneDir(dir);
		const body = snap.output.length > MAX_BYTES ? snap.output.slice(snap.output.length - MAX_BYTES) : snap.output;
		const text = [
			`pid: ${snap.pid ?? ''}`,
			`cwd: ${snap.cwd}`,
			`command: ${snap.command}`,
			`started: ${snap.started}`,
			`exit_code: ${snap.exitCode ?? ''}`,
			`running: ${snap.running ? 'true' : 'false'}`,
			'---',
			body,
		].join('\n');
		fs.writeFileSync(terminalSnapshotPath(snap.workspaceRoot, snap.id), text, 'utf8');
	} catch {
		/* a missing snapshot does not change the shell result */
	}
}

function pruneDir(dir: string): void {
	if (pruned.has(dir)) return;
	pruned.add(dir);
	let names: string[] = [];
	try {
		names = fs.readdirSync(dir);
	} catch {
		return;
	}
	const cutoff = Date.now() - RETENTION_MS;
	for (const name of names) {
		if (!name.endsWith('.txt')) continue;
		const file = path.join(dir, name);
		try {
			if (fs.statSync(file).mtimeMs < cutoff) fs.unlinkSync(file);
		} catch {
			/* ignore */
		}
	}
}

/**
 * Append-only transcript of a chat, one JSON line per event.
 * Lives under ~/.CodeForge/projects/<workspaceHash>/transcripts/ so the model
 * can read it after compaction without putting the file in the workspace.
 */

import * as fs from 'fs/promises';
import * as path from 'path';
import { ensureDir, homeRoot, workspaceHash } from '../storage/paths';

const RESULT_CAP = 4000;
const queues = new Map<string, Promise<void>>();

export type TranscriptEntry =
	| { type: 'user'; text: string; at: string }
	| { type: 'assistant'; text: string; at: string }
	| { type: 'tool_call'; name: string; arguments: Record<string, unknown>; at: string }
	| { type: 'tool_result'; name: string; output: string; spill?: string; at: string }
	| { type: 'rewind'; toMessageIndex: number; at: string }
	| { type: 'forked_from'; path: string; at: string };

export function projectStoreDir(workspaceRoot: string): string {
	return path.join(homeRoot(), 'projects', workspaceHash(workspaceRoot));
}

export function transcriptsDir(workspaceRoot: string): string {
	return path.join(projectStoreDir(workspaceRoot), 'transcripts');
}

export function safeTranscriptId(sessionId: string): string {
	const safe = sessionId.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 180);
	return safe || 'session';
}

export function transcriptPath(workspaceRoot: string, sessionId: string): string {
	return path.join(transcriptsDir(workspaceRoot), `${safeTranscriptId(sessionId)}.jsonl`);
}

function spillPath(output: string): string | undefined {
	const m = output.match(/\.CodeForge[/\\]tool-output[/\\][^\s"'`]+/);
	return m?.[0];
}

function clipArgs(args: Record<string, unknown>): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(args)) {
		if (typeof value === 'string') out[key] = value.length > 500 ? `${value.slice(0, 500)}…` : value;
		else if (typeof value === 'number' || typeof value === 'boolean' || value == null) out[key] = value;
		else out[key] = '[omitted]';
	}
	return out;
}

export function prepareTranscriptEntry(entry: TranscriptEntry): TranscriptEntry {
	if (entry.type === 'tool_result') {
		const spill = entry.spill || spillPath(entry.output);
		const output = entry.output.length > RESULT_CAP ? `${entry.output.slice(0, RESULT_CAP)}…` : entry.output;
		return spill ? { ...entry, output, spill } : { ...entry, output };
	}
	if (entry.type === 'tool_call') {
		return { ...entry, arguments: clipArgs(entry.arguments) };
	}
	return entry;
}

/** Append one event. Writes for the same file are serialized. */
export function appendTranscript(
	workspaceRoot: string | undefined,
	sessionId: string | undefined | null,
	entry: TranscriptEntry
): Promise<void> {
	if (!workspaceRoot || !sessionId) return Promise.resolve();
	const file = transcriptPath(workspaceRoot, sessionId);
	const line = `${JSON.stringify(prepareTranscriptEntry(entry))}\n`;
	const prev = queues.get(file) ?? Promise.resolve();
	const next = prev
		.then(async () => {
			await ensureDir(path.dirname(file));
			await fs.appendFile(file, line, 'utf8');
		})
		.catch(() => undefined);
	queues.set(file, next);
	return next;
}

export async function removeTranscript(
	workspaceRoot: string | undefined,
	sessionId: string | undefined | null
): Promise<void> {
	if (!workspaceRoot || !sessionId) return;
	const dir = transcriptsDir(workspaceRoot);
	const id = safeTranscriptId(sessionId);
	try {
		const names = await fs.readdir(dir);
		await Promise.all(
			names
				.filter(name => name === `${id}.jsonl` || name.startsWith(`${id}.sub-`))
				.map(name => fs.unlink(path.join(dir, name)).catch(() => undefined))
		);
	} catch {
		/* no transcripts yet */
	}
}

/** Instruction block appended to a compaction summary. */
export function transcriptUsageBlock(filePath: string | undefined): string {
	if (!filePath) return '';
	return [
		'',
		'### Transcript',
		`Full transcript: ${filePath}`,
		'Search it when compaction dropped a detail: the exact user wording, file paths, errors, and decisions.',
		'Use search on that file with a keyword first, then read a small window around the hit. Do not read the whole file.',
		'A line with "type":"rewind" means every event before it, from that message index onward, was undone.',
	].join('\n');
}

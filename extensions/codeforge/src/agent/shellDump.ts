/**
 * Shell commands that only print file text (type / cat / Get-Content).
 * dir, git, npm, and tsc are not dumps. A chain that mixes those stays a normal shell.
 */

import { coveredReadRefusal } from './nudges';
import { canonicalizePathKey } from './readMemory';
import type { ReadLoop } from './readLoop';

export type FileDump = {
	path: string;
	/** 1-based source line of the first output line. */
	startLine: number;
	/** Set when the command stops before EOF (Select-Object -First / -TotalCount). */
	limit?: number;
};

const ECHO_RE = /^(?:echo|write-output)\b/i;
const GETTER_RE =
	/^(?:type|cat|gc|get-content)\s+(?:-path\s+)?(?:"([^"]+)"|'([^']+)'|(\S+))/i;
const MORE_RE = /^more(?:\s+\+(\d+))?(?:\s+(?:"([^"]+)"|'([^']+)'|(\S+)))?\s*$/i;

type DumpPiece = { kind: 'dump'; dump: FileDump } | { kind: 'echo'; text: string };

/** Pure file dumps in this command, or null when the command does anything else. */
export function parseFileDumps(command: string): FileDump[] | null {
	const chain = parseDumpChain(command);
	if (!chain) return null;
	const dumps = chain.filter((piece): piece is { kind: 'dump'; dump: FileDump } => piece.kind === 'dump');
	return dumps.length ? dumps.map(piece => piece.dump) : null;
}

function parseDumpChain(command: string): DumpPiece[] | null {
	const inner = unwrapPowershell(String(command || '').trim());
	if (!inner) return null;
	const parts = inner.split(/\s*(?:&&|;)\s*/).map(s => s.trim()).filter(Boolean);
	if (!parts.length) return null;
	const chain: DumpPiece[] = [];
	for (const part of parts) {
		const echoed = echoText(part);
		if (echoed !== null) {
			chain.push({ kind: 'echo', text: echoed });
			continue;
		}
		const dump = parseDumpSegment(stripCmd(part));
		if (!dump) return null;
		chain.push({ kind: 'dump', dump });
	}
	return chain.some(piece => piece.kind === 'dump') ? chain : null;
}

/** Split `exit / cwd / sandbox` shell output. Body is empty when there was no output. */
export function splitShellOutput(output: string): { header: string; body: string } | null {
	const match = /^(exit \d+\r?\ncwd: [^\r\n]*\r?\nsandbox: [^\r\n]*\r?\n\r?\n)/.exec(output);
	if (!match) return null;
	const rest = output.slice(match[1].length);
	if (rest === '(no output)' || rest.startsWith('(no output)')) return { header: match[1], body: '' };
	return { header: match[1], body: rest.replace(/\s+$/, '') };
}

const TO_END_LIMIT = 1_000_000;

/** Short note when every dumped range is already in the conversation. Empty otherwise. */
export function coveredDumpNote(loop: ReadLoop, command: string): string {
	const dumps = parseFileDumps(command);
	if (!dumps) return '';
	const spans = dumps.map(dumpSpan);
	if (!dumps.every((dump, i) => loop.rangeCovered(canonicalizePathKey(dump.path), dump.startLine, spans[i] ?? 1))) {
		return '';
	}
	for (let i = 0; i < dumps.length; i++) {
		const dump = dumps[i];
		if (!dump) continue;
		loop.decideRead(canonicalizePathKey(dump.path), dump.startLine, spans[i] ?? 1);
	}
	return dumps
		.map(dump => {
			const total = loop.knownTotal(canonicalizePathKey(dump.path));
			const end = dump.limit ? dump.startLine + dump.limit - 1 : (total ?? dump.startLine);
			return coveredReadRefusal(dump.path, dump.startLine, end);
		})
		.join('\n');
}

/**
 * Omit dump lines already in the conversation and record the lines this command returned.
 * A chain of dumps separated by echo keeps each new span and drops the spans already in the conversation.
 */
export function applyDumpTrim(loop: ReadLoop, command: string, output: string): string {
	const chain = parseDumpChain(command);
	if (!chain) return output;
	const split = splitShellOutput(output);
	if (!split?.body) return output;
	const sections = splitDumpSections(split.body, chain);
	if (!sections) return output;
	let changed = false;
	const chunks: string[] = [];
	for (const section of sections) {
		if (section.kind === 'echo') {
			chunks.push(section.text);
			continue;
		}
		const lines = dumpBodyLines(section.body);
		if (!lines.length) continue;
		const key = canonicalizePathKey(section.dump.path);
		const shown = loop.trimDump(key, section.dump.startLine, lines);
		loop.noteDump(key, section.dump.startLine, lines.length, section.dump.limit === undefined);
		if (shown !== lines.join('\n')) changed = true;
		chunks.push(shown);
	}
	if (!changed) return output;
	return split.header + chunks.join('\n');
}

function splitDumpSections(
	body: string,
	chain: DumpPiece[]
): Array<{ kind: 'dump'; dump: FileDump; body: string } | { kind: 'echo'; text: string }> | null {
	const dumps = chain.filter((piece): piece is { kind: 'dump'; dump: FileDump } => piece.kind === 'dump');
	if (!dumps.length) return null;
	if (dumps.length === 1 && !chain.some(piece => piece.kind === 'echo')) {
		const dump = dumps[0];
		if (!dump) return null;
		return [{ kind: 'dump', dump: dump.dump, body }];
	}
	const lines = body.split(/\r?\n/);
	const sections: Array<{ kind: 'dump'; dump: FileDump; body: string } | { kind: 'echo'; text: string }> = [];
	let cursor = 0;
	let dumpIndex = 0;
	for (const piece of chain) {
		if (piece.kind === 'echo') {
			const at = lines.findIndex((line, index) => index >= cursor && line.trim() === piece.text);
			if (at < 0) return null;
			const dump = dumps[dumpIndex];
			if (!dump) return null;
			sections.push({ kind: 'dump', dump: dump.dump, body: lines.slice(cursor, at).join('\n') });
			sections.push({ kind: 'echo', text: piece.text });
			dumpIndex += 1;
			cursor = at + 1;
			continue;
		}
	}
	const last = dumps[dumpIndex];
	if (!last || dumpIndex !== dumps.length - 1) return null;
	sections.push({ kind: 'dump', dump: last.dump, body: lines.slice(cursor).join('\n') });
	return sections;
}

function dumpSpan(dump: FileDump): number {
	if (dump.limit) return dump.limit;
	return TO_END_LIMIT;
}

export function dumpBodyLines(body: string): string[] {
	if (!body) return [];
	const lines = body.split(/\r?\n/);
	if (lines.length && lines[lines.length - 1] === '') lines.pop();
	return lines;
}

function unwrapPowershell(command: string): string {
	const match = /^powershell(?:\.exe)?\b[\s\S]*?-command\s+(?:"([\s\S]*)"|'([\s\S]*)')\s*$/i.exec(command);
	if (match) return (match[1] ?? match[2] ?? '').trim();
	return command;
}

function stripCmd(segment: string): string {
	return segment.replace(/^cmd(?:\.exe)?\s+\/c\s+/i, '').trim();
}

function echoText(segment: string): string | null {
	const match = /^(?:echo|write-output)\s+([\s\S]*)$/i.exec(segment.trim());
	if (!match) return null;
	return match[1].replace(/^["']|["']$/g, '').trim();
}

function parseMore(stage: string): { start?: number; path?: string } | null {
	const match = MORE_RE.exec(stage.trim());
	if (!match) return null;
	const start = match[1] !== undefined ? Number(match[1]) : undefined;
	const path = match[2] || match[3] || match[4] || '';
	if (path && (path.startsWith('+') || path.startsWith('-') || path.includes('*') || path.includes('?'))) {
		return null;
	}
	return { ...(start && start > 0 ? { start } : {}), ...(path ? { path } : {}) };
}

function parseDumpSegment(segment: string): FileDump | null {
	const stages = segment.split(/\s*\|\s*/).map(s => s.trim()).filter(Boolean);
	if (!stages.length) return null;
	let path = '';
	let startLine = 1;
	let limit: number | undefined;
	const leadingMore = parseMore(stages[0] ?? '');
	if (leadingMore) {
		if (!leadingMore.path) return null;
		path = leadingMore.path;
		if (leadingMore.start) startLine = leadingMore.start;
	} else {
		const getter = GETTER_RE.exec(stages[0] ?? '');
		if (!getter) return null;
		path = getter[1] || getter[2] || getter[3] || '';
		if (!path || path.startsWith('-') || path.includes('*') || path.includes('?')) return null;
		const totalCount = /-totalcount\s+(\d+)/i.exec(stages[0] ?? '');
		if (totalCount) limit = Number(totalCount[1]);
	}
	for (const stage of stages.slice(1)) {
		if (/^out-string\b/i.test(stage)) continue;
		if (/^select(?:-object)?\b/i.test(stage) && /-(?:skip|first)\s+\d+/i.test(stage)) {
			const skip = /-skip\s+(\d+)/i.exec(stage);
			if (skip) startLine += Number(skip[1]);
			const first = /-first\s+(\d+)/i.exec(stage);
			if (first) limit = Number(first[1]);
			continue;
		}
		const more = parseMore(stage);
		if (more?.path) return null;
		if (more) {
			if (more.start) startLine = more.start;
			continue;
		}
		return null;
	}
	if (startLine < 1 || !path) return null;
	return { path, startLine, ...(limit ? { limit } : {}) };
}

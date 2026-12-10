/**
 * Data clipping with explicit markers. Instructions are never clipped (see governance);
 * data (tool output, file bodies, history) may be, but always says what was left out.
 * Pure — no vscode.
 */

import { isErrorLine, isSignalLine, isSummaryLine, looksLikeBuildTestOutput } from './buildSignals';

export { isSignalLine };

/** Exit code from a bridge shell body (`exit N` on its own line), if present. */
export function exitCodeFromToolOutput(text: string): number | undefined {
	const m = /^exit\s+(\d+)\b/m.exec(String(text ?? ''));
	if (!m) return undefined;
	return Number(m[1]);
}

/** Head of `text` up to `max` chars, cut on a line boundary, with a marker saying what was omitted. */
export function clipData(text: string, max: number): string {
	const t = String(text ?? '');
	if (t.length <= max) return t;
	const lines = t.split('\n');
	let used = 0;
	let n = 0;
	while (n < lines.length && used + lines[n].length + 1 <= max) {
		used += lines[n].length + 1;
		n++;
	}
	if (n === 0) {
		return `${t.slice(0, max)}\n…[clipped: showing ${max} of ${t.length} chars]`;
	}
	return `${lines.slice(0, n).join('\n')}\n…[clipped: showing lines 1-${n} of ${lines.length}; ${t.length - used} chars omitted]`;
}

/**
 * Passed build/test: keep the command head and summary counts only.
 * Stacks and AssertionError / TypeError lines stay out — exit 0 already said the run passed.
 */
export function clipGreenBuildOutput(text: string, max: number): string {
	const t = String(text ?? '').replace(/\r\n/g, '\n');
	const lines = t.split('\n');
	const keep = new Set<number>();
	let used = 0;
	const add = (i: number) => {
		if (keep.has(i) || i < 0 || i >= lines.length) return true;
		const cost = lines[i].length + 1;
		if (used + cost > max) return false;
		keep.add(i);
		used += cost;
		return true;
	};
	for (let i = 0; i < Math.min(8, lines.length); i++) {
		const line = lines[i];
		if (isErrorLine(line)) continue;
		if (/^\s+at\s+/.test(line)) continue;
		add(i);
	}
	const seen = new Set<string>();
	for (let i = 0; i < lines.length; i++) {
		if (!isSummaryLine(lines[i])) continue;
		const key = lines[i].trim();
		if (seen.has(key)) continue;
		seen.add(key);
		add(i);
	}
	const ordered = [...keep].sort((a, b) => a - b);
	const out: string[] = [];
	let prev = -1;
	for (const i of ordered) {
		if (i > prev + 1) out.push(`…[${i - prev - 1} lines omitted]`);
		out.push(lines[i]);
		prev = i;
	}
	if (prev < lines.length - 1) out.push(`…[${lines.length - 1 - prev} lines omitted]`);
	return `[summarized output: ${lines.length} lines → passed summary kept]\n${out.join('\n')}`;
}

/**
 * Build/test output within `max` chars: every signal line (errors, failed tests, summary) is kept,
 * then as much head/tail context as fits. Marker reports the omitted line count.
 * When `exitCode` is 0, only the summary is kept (stacks from passing tests stay out).
 */
export function clipBuildOutput(
	text: string,
	max: number,
	opts?: { exitCode?: number }
): string {
	const exit =
		opts?.exitCode !== undefined ? opts.exitCode : exitCodeFromToolOutput(text);
	if (exit === 0) return clipGreenBuildOutput(text, max);
	const t = String(text ?? '').replace(/\r\n/g, '\n');
	if (t.length <= max) return t;
	const lines = t.split('\n');
	const keep = new Set<number>();
	let used = 0;
	const add = (i: number) => {
		if (keep.has(i) || i < 0 || i >= lines.length) return true;
		const cost = lines[i].length + 1;
		if (used + cost > max) return false;
		keep.add(i);
		used += cost;
		return true;
	};
	const seen = new Set<string>();
	for (let i = 0; i < lines.length; i++) {
		if (!isSignalLine(lines[i])) continue;
		const key = lines[i].trim();
		if (seen.has(key)) continue;
		seen.add(key);
		add(i);
	}
	for (let i = 0; i < Math.min(6, lines.length); i++) add(i);
	for (let i = lines.length - 1; i >= Math.max(0, lines.length - 12); i--) add(i);
	const ordered = [...keep].sort((a, b) => a - b);
	const out: string[] = [];
	let prev = -1;
	for (const i of ordered) {
		if (i > prev + 1) out.push(`…[${i - prev - 1} lines omitted]`);
		out.push(lines[i]);
		prev = i;
	}
	if (prev < lines.length - 1) out.push(`…[${lines.length - 1 - prev} lines omitted]`);
	return `[summarized output: ${lines.length} lines → errors, failed tests and summary kept]\n${out.join('\n')}`;
}

export { looksLikeBuildTestOutput };

/** Tool output clip: build/test keeps signal lines; other shell/data keeps a head clip. */
export function clipToolOutput(
	toolName: string,
	text: string,
	max: number,
	opts?: { exitCode?: number }
): string {
	if (toolName === 'dotnet' || toolName === 'oracle') {
		return clipBuildOutput(text, max, opts);
	}
	if (toolName === 'shell' && looksLikeBuildTestOutput(text)) {
		return clipBuildOutput(text, max, opts);
	}
	return clipData(text, max);
}

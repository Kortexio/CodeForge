/**
 * A line range already returned is not sent again. First reads and unread tails
 * stay on disk. Nothing here orders a write or ends the turn.
 * Ask, Plan, and Explore leave it off.
 */

import { parseNumberedLines, parseReadCoverage, readAliasesFor } from './readMemory';

type Interval = { start: number; end: number };

export type ReadLoopDecision = 'run' | 'refuse';

export type ReadLoop = {
	decideRead(pathKey: string, start: number, limit: number): ReadLoopDecision;
	/** Covered check without counting a refusal. */
	rangeCovered(pathKey: string, start: number, limit: number): boolean;
	knownTotal(pathKey: string): number | undefined;
	decideList(pathKey: string): ReadLoopDecision;
	/**
	 * Drop numbered lines already returned for this path.
	 * A partial overlap keeps only the new tail, so a long re-read does not re-send the file.
	 */
	trimRead(pathKey: string, output: string): string;
	/** Drop raw shell-dump lines already returned. `lines[0]` is source line `startLine`. */
	trimDump(pathKey: string, startLine: number, lines: readonly string[]): string;
	noteRead(pathKey: string, start: number, end: number, total?: number): void;
	/** Record a shell dump. `toEnd` means the command read through EOF. */
	noteDump(pathKey: string, startLine: number, lineCount: number, toEnd: boolean): void;
	noteList(pathKey: string): void;
	noteEffectful(pathKey?: string): void;
	coveredCount(): number;
};

export function createReadLoop(opts?: { enabled?: boolean }): ReadLoop {
	const enabled = opts?.enabled !== false;
	const windows = new Map<string, Interval[]>();
	const totals = new Map<string, number>();
	const lists = new Set<string>();
	let coveredCount = 0;

	const keysFor = (pathKey: string): string[] => {
		const k = pathKey.trim();
		if (!k) return [];
		return readAliasesFor(k);
	};

	const requestEnd = (pathKey: string, start: number, limit: number): number => {
		const asked = start + Math.max(1, limit) - 1;
		let known = 0;
		for (const k of keysFor(pathKey)) known = Math.max(known, totals.get(k) ?? 0);
		if (known > 0) return Math.min(asked, known);
		return asked;
	};

	const isCovered = (pathKey: string, start: number, limit: number): boolean => {
		const keys = keysFor(pathKey);
		if (!keys.length) return false;
		let known = 0;
		for (const k of keys) known = Math.max(known, totals.get(k) ?? 0);
		if (known > 0 && start > known) return true;
		const end = requestEnd(pathKey, start, limit);
		if (end < start) return true;
		return keys.some(k => covers(windows.get(k) ?? [], start, end));
	};

	const countCovered = (): ReadLoopDecision => {
		coveredCount += 1;
		return 'refuse';
	};

	const coveredLine = (pathKey: string, line: number): boolean =>
		keysFor(pathKey).some(k => covers(windows.get(k) ?? [], line, line));

	return {
		decideRead(pathKey: string, start: number, limit: number): ReadLoopDecision {
			if (!enabled || !pathKey.trim()) return 'run';
			if (!isCovered(pathKey, start, limit)) return 'run';
			return countCovered();
		},
		rangeCovered(pathKey: string, start: number, limit: number): boolean {
			if (!enabled || !pathKey.trim()) return false;
			return isCovered(pathKey, start, limit);
		},
		knownTotal(pathKey: string): number | undefined {
			let known = 0;
			for (const k of keysFor(pathKey)) known = Math.max(known, totals.get(k) ?? 0);
			return known > 0 ? known : undefined;
		},
		decideList(pathKey: string): ReadLoopDecision {
			if (!enabled || !pathKey.trim()) return 'run';
			if (!keysFor(pathKey).some(k => lists.has(k))) return 'run';
			return countCovered();
		},
		trimRead(pathKey: string, output: string): string {
			if (!enabled || !pathKey.trim()) return output;
			const numbered = parseNumberedLines(output);
			if (!numbered.size) return output;
			const kept: number[] = [];
			const omitted: number[] = [];
			for (const n of [...numbered.keys()].sort((a, b) => a - b)) {
				if (coveredLine(pathKey, n)) omitted.push(n);
				else kept.push(n);
			}
			if (!omitted.length) return output;
			const cov = parseReadCoverage(output);
			const label = /^FILE (.+) lines /m.exec(output)?.[1] ?? pathKey;
			const omittedText = formatRanges(omitted);
			if (!kept.length) {
				return [
					`Lines ${omittedText} of ${label} are already in this conversation.`,
					'The body was not sent again.',
				].join('\n');
			}
			const total = cov?.total ?? kept[kept.length - 1];
			const body = kept
				.map(n => `${String(n).padStart(4, ' ')}|${numbered.get(n) ?? ''}`)
				.join('\n');
			return [
				`FILE ${label} lines ${formatRanges(kept)}/${total}`,
				`Omitted lines already in this conversation: ${omittedText}.`,
				body,
			].join('\n');
		},
		trimDump(pathKey: string, startLine: number, lines: readonly string[]): string {
			if (!enabled || !pathKey.trim() || startLine < 1 || !lines.length) return lines.join('\n');
			const kept: string[] = [];
			const omitted: number[] = [];
			for (let i = 0; i < lines.length; i++) {
				const n = startLine + i;
				if (coveredLine(pathKey, n)) omitted.push(n);
				else kept.push(lines[i] ?? '');
			}
			if (!omitted.length) return lines.join('\n');
			const omittedText = formatRanges(omitted);
			if (!kept.length) {
				return [
					`Lines ${omittedText} of ${pathKey} are already in this conversation.`,
					'The body was not sent again.',
				].join('\n');
			}
			return [`Omitted lines already in this conversation: ${omittedText}.`, kept.join('\n')].join('\n');
		},
		noteRead(pathKey: string, start: number, end: number, total?: number): void {
			if (!enabled || !pathKey.trim() || end < start) return;
			for (const k of keysFor(pathKey)) {
				if (total && total > 0) totals.set(k, Math.max(totals.get(k) ?? 0, total));
				windows.set(k, mergeIn(windows.get(k) ?? [], start, end));
			}
		},
		noteDump(pathKey: string, startLine: number, lineCount: number, toEnd: boolean): void {
			if (!enabled || lineCount < 1 || startLine < 1) return;
			const end = startLine + lineCount - 1;
			const prefixKnown = startLine === 1 || isCovered(pathKey, 1, startLine - 1);
			const total = toEnd && prefixKnown ? end : undefined;
			this.noteRead(pathKey, startLine, end, total);
		},
		noteList(pathKey: string): void {
			if (!enabled || !pathKey.trim()) return;
			for (const k of keysFor(pathKey)) lists.add(k);
		},
		noteEffectful(pathKey?: string): void {
			if (!enabled) return;
			coveredCount = 0;
			if (!pathKey?.trim()) return;
			for (const k of keysFor(pathKey)) {
				windows.delete(k);
				totals.delete(k);
				lists.delete(k);
			}
		},
		coveredCount(): number {
			return coveredCount;
		},
	};
}

function covers(windows: readonly Interval[], start: number, end: number): boolean {
	if (end < start) return true;
	let cursor = start;
	for (const w of windows) {
		if (w.end < cursor) continue;
		if (w.start > cursor) return false;
		cursor = w.end + 1;
		if (cursor > end) return true;
	}
	return cursor > end;
}

function formatRanges(nums: readonly number[]): string {
	const ranges: Interval[] = [];
	for (const n of nums) {
		const last = ranges[ranges.length - 1];
		if (last && n === last.end + 1) last.end = n;
		else ranges.push({ start: n, end: n });
	}
	return ranges.map(r => (r.start === r.end ? String(r.start) : `${r.start}-${r.end}`)).join(', ');
}

function mergeIn(windows: readonly Interval[], start: number, end: number): Interval[] {
	const next = [...windows, { start, end }].sort((a, b) => a.start - b.start || a.end - b.end);
	const out: Interval[] = [];
	for (const r of next) {
		const last = out[out.length - 1];
		if (last && r.start <= last.end + 1) last.end = Math.max(last.end, r.end);
		else out.push({ start: r.start, end: r.end });
	}
	return out;
}

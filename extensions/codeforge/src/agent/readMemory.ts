/**
 * Read path helpers: canonicalize keys, parse coverage, rebuild remembered windows for
 * unchanged comparison / ledger, and invalidate after writes. Pure — no vscode.
 * The agent loop always reads from disk; it may prefix `(unchanged since earlier read)`.
 */

/** Whole-file read cap. Above this the body is not returned. */
export const READ_WHOLE_FILE_MAX_CHARS = 100_000;

/**
 * A `limit` below this is paging, not a range. The window is dropped so a file
 * under the character cap comes back in full (or the cap refusal, with no body).
 */
export const READ_MIN_RANGE_LINES = 80;

export const ALREADY_READ_REFUSAL =
	'(already in context — this file was already read in full this turn)\nThe next tool call must be edit or write. Do not read or search this path again.';

/** The requested lines are still numbered in the prompt. A different range is still allowed. */
export function rangeAlreadyReadRefusal(path: string, start: number, end: number): string {
	return `(already in context — lines ${start}-${end} of ${path} are still in this prompt)\nRead a different range, or edit. Do not read this same range again.`;
}

/** True when startLine/offset/limit/endLine name a real range (not a 1-line walk). */
export function normalizeReadRange(args: {
	startLine?: unknown;
	offset?: unknown;
	limit?: unknown;
	endLine?: unknown;
}): { startLine?: number; limit?: number; droppedWindow: boolean } {
	const startRaw = args.startLine ?? args.offset;
	const hasStart = startRaw !== undefined && startRaw !== null && startRaw !== '';
	const start = hasStart ? Math.max(1, Math.floor(Number(startRaw))) : undefined;
	if (hasStart && (start === undefined || !Number.isFinite(start))) {
		return { droppedWindow: true };
	}
	let limit: number | undefined;
	if (args.limit !== undefined && args.limit !== null && args.limit !== '') {
		limit = Math.max(1, Math.floor(Number(args.limit)));
	} else if (args.endLine !== undefined && start !== undefined) {
		limit = Math.max(1, Math.floor(Number(args.endLine)) - start + 1);
	}
	if (limit !== undefined && (!Number.isFinite(limit) || limit < READ_MIN_RANGE_LINES)) {
		return { droppedWindow: true };
	}
	return {
		droppedWindow: false,
		...(start !== undefined ? { startLine: start } : {}),
		...(limit !== undefined ? { limit } : {}),
	};
}

/**
 * One read of a file.
 * No range, or a limit below {@link READ_MIN_RANGE_LINES}: the whole file when it fits.
 * A real range (limit ≥ that floor) is returned as asked, even when the file fits,
 * unless `wholeWhenFits` (strong contract): a file under the cap comes back whole
 * and the window is ignored.
 * A file over the cap returns no body unless startLine/limit name one range.
 * The range never includes a next-page hint.
 */
export function formatFileRead(input: {
	path: string;
	text: string;
	startLine?: number;
	limit?: number;
	/** Strong contract: ignore a paging window when the file fits the character cap. */
	wholeWhenFits?: boolean;
}): string {
	const text = String(input.text ?? '');
	const lines = text.split(/\r?\n/);
	const totalLines = lines.length;
	const path = input.path;
	const explicit =
		(input.startLine !== undefined && Number.isFinite(input.startLine)) ||
		(input.limit !== undefined && Number.isFinite(input.limit));
	const realWindow =
		input.limit !== undefined &&
		Number.isFinite(input.limit) &&
		input.limit >= READ_MIN_RANGE_LINES;
	const expand = input.wholeWhenFits === true && text.length <= READ_WHOLE_FILE_MAX_CHARS;

	if (expand || (text.length <= READ_WHOLE_FILE_MAX_CHARS && !(explicit && realWindow))) {
		const body = lines.map((l, i) => `${String(i + 1).padStart(4, ' ')}|${l}`).join('\n');
		return `FILE ${path} lines 1-${totalLines}/${totalLines}\n${body}\n\n(end of file — ${totalLines} lines)`;
	}

	if (!explicit) {
		return [
			`FILE ${path} exceeds the read cap (${text.length} characters, ${totalLines} lines; cap ${READ_WHOLE_FILE_MAX_CHARS}).`,
			'The body was not returned.',
			'Call retrieve or search for a symbol, or call read again with startLine and limit for one range.',
		].join('\n');
	}

	const start = Math.max(1, Math.floor(input.startLine ?? 1));
	const limit = Math.max(1, Math.floor(input.limit ?? totalLines));
	const from = Math.min(lines.length, start - 1);
	const slice = lines.slice(from, from + limit);
	const body = slice.map((l, i) => `${String(from + i + 1).padStart(4, ' ')}|${l}`).join('\n');
	if (body.length > READ_WHOLE_FILE_MAX_CHARS) {
		return [
			`FILE ${path} range exceeds the read cap (${body.length} characters; cap ${READ_WHOLE_FILE_MAX_CHARS}).`,
			`File is ${totalLines} lines, ${text.length} characters.`,
			'Narrow startLine and limit, or call retrieve or search.',
		].join('\n');
	}
	const shownEnd = from + slice.length;
	const shownStart = slice.length ? from + 1 : start;
	const tail =
		shownEnd < totalLines
			? `\n\n(lines ${shownStart}-${shownEnd} of ${totalLines})`
			: `\n\n(end of file — ${totalLines} lines)`;
	return `FILE ${path} lines ${shownStart}-${shownEnd}/${totalLines}\n${body}${tail}`;
}

/** True when the read result is the entire file, not a range and not a cap refusal. */
export function readCoversWholeFile(output: string): boolean {
	const cov = parseReadCoverage(output);
	return !!cov && cov.start === 1 && cov.end >= cov.total && !/exceeds the read cap/.test(output);
}

/**
 * The numbered body is still the whole file. A compact clip keeps the `FILE … 1-N/N`
 * header and is not intact.
 */
export function readBodyIntact(output: string): boolean {
	if (!readCoversWholeFile(output)) return false;
	if (/\[clipped|lines omitted/.test(output)) return false;
	const cov = parseReadCoverage(output);
	if (!cov) return false;
	let numbered = 0;
	for (const line of output.split('\n')) {
		if (/^\s*\d+\|/.test(line)) numbered++;
	}
	return numbered >= cov.total;
}

export interface ReadContextMessage {
	role: string;
	name?: string;
	content?: unknown;
	tool_calls?: Array<{ function: { name: string; arguments: string } }>;
}

const READ_RESET_TOOLS = new Set(['write', 'edit', 'apply_patch', 'delete', 'rename']);

function messageText(content: unknown): string {
	if (typeof content === 'string') return content;
	if (!Array.isArray(content)) return '';
	return content
		.map(part => {
			if (part && typeof part === 'object' && 'text' in part) return String((part as { text: unknown }).text ?? '');
			return '';
		})
		.join('\n');
}

function callTouchesPath(
	call: { function: { name: string; arguments: string } },
	keys: Set<string>
): boolean {
	if (!READ_RESET_TOOLS.has(call.function.name)) return false;
	let args: Record<string, unknown> = {};
	try {
		args = JSON.parse(call.function.arguments) as Record<string, unknown>;
	} catch {
		return false;
	}
	const paths = [args.path, args.oldPath, args.newPath].filter((p): p is string => typeof p === 'string');
	return paths.some(p => keys.has(canonicalizePathKey(p)));
}

/**
 * True when the prompt still holds an unclipped whole-file read of one of `pathKeys`.
 * A later write/edit/delete/rename of that path clears it. A clipped compact body does not count.
 */
export function wholeReadIntactFor(messages: ReadContextMessage[], pathKeys: string[]): boolean {
	const keys = new Set(pathKeys.flatMap(k => readAliasesFor(canonicalizePathKey(k))));
	let intact = false;
	for (const m of messages) {
		if (m.role === 'assistant' && m.tool_calls?.some(c => callTouchesPath(c, keys))) {
			intact = false;
		}
		if (m.role !== 'tool' || (m.name && m.name !== 'read')) continue;
		const text = messageText(m.content);
		if (!readBodyIntact(text)) continue;
		const header = /^FILE (.+) lines /m.exec(text);
		if (!header) continue;
		if (keys.has(canonicalizePathKey(header[1]))) intact = true;
	}
	return intact;
}

function intactReadSpan(output: string): { path: string; start: number; end: number; total: number } | undefined {
	if (/\[clipped|lines omitted|exceeds the read cap/.test(output)) return undefined;
	const cov = parseReadCoverage(output);
	const header = /^FILE (.+) lines /m.exec(output);
	if (!cov || !header) return undefined;
	let numbered = 0;
	for (const line of output.split('\n')) {
		if (/^\s*\d+\|/.test(line)) numbered++;
	}
	if (numbered < cov.end - cov.start + 1) return undefined;
	return {
		path: canonicalizePathKey(header[1]),
		start: cov.start,
		end: cov.end,
		total: cov.total,
	};
}

/**
 * True when every requested line is still present, unclipped, in a read result for `pathKeys`.
 * The end is capped at the file total carried by those results. A later write/edit clears the spans.
 */
export function rangeStillInContext(
	messages: ReadContextMessage[],
	pathKeys: string[],
	start: number,
	end: number
): boolean {
	const keys = new Set(pathKeys.flatMap(k => readAliasesFor(canonicalizePathKey(k))));
	const spans: Array<{ start: number; end: number; total: number }> = [];
	for (const m of messages) {
		if (m.role === 'assistant' && m.tool_calls?.some(c => callTouchesPath(c, keys))) {
			spans.length = 0;
			continue;
		}
		if (m.role !== 'tool' || (m.name && m.name !== 'read')) continue;
		const span = intactReadSpan(messageText(m.content));
		if (!span || !keys.has(span.path)) continue;
		spans.push(span);
	}
	if (!spans.length || end < start) return false;
	const total = spans.reduce((n, s) => Math.max(n, s.total), 0);
	const cappedEnd = Math.min(end, total);
	if (cappedEnd < start) return false;
	for (let n = start; n <= cappedEnd; n++) {
		if (!spans.some(s => n >= s.start && n <= s.end)) return false;
	}
	return true;
}

/** Canonical relative path key (slash-normalized, lowercased). */
export function canonicalizePathKey(raw: string): string {
	return String(raw || '')
		.replace(/\\/g, '/')
		.replace(/\/+/g, '/')
		.replace(/^\.\//, '')
		.toLowerCase();
}

/** Parse `FILE path lines a-b/total` from read tool output. */
export function parseReadCoverage(output: string): { start: number; end: number; total: number } | undefined {
	const m = /^FILE .+ lines (\d+)-(\d+)\/(\d+)/m.exec(output);
	if (!m) return undefined;
	return { start: Number(m[1]), end: Number(m[2]), total: Number(m[3]) };
}

/** Numbered lines (`  12|text`) from a read output. */
export function parseNumberedLines(output: string): Map<number, string> {
	const lines = new Map<number, string>();
	for (const raw of String(output || '').split('\n')) {
		const m = /^\s*(\d+)\|(.*)$/.exec(raw);
		if (m) lines.set(Number(m[1]), m[2]);
	}
	return lines;
}

/**
 * Rebuild the requested window from cached read outputs (keys `readwin:<path>@<start>@<limit>`).
 * Returns undefined when any requested line is missing — the caller then reads from disk.
 */
export function rememberedReadWindow(
	cache: Map<string, string>,
	pathKeys: string[],
	start: number,
	limit: number
): string | undefined {
	for (const k of pathKeys) {
		const exact = cache.get(`readwin:${k}@${start}@${limit}`);
		if (exact) return exact;
	}
	const known = new Map<number, string>();
	let total = 0;
	let label = '';
	for (const [key, value] of cache) {
		if (!pathKeys.some(k => key.startsWith(`readwin:${k}@`))) continue;
		const cov = parseReadCoverage(value);
		if (cov) {
			total = Math.max(total, cov.total);
			label ||= /^FILE (.+) lines /m.exec(value)?.[1] ?? '';
		}
		for (const [n, text] of parseNumberedLines(value)) known.set(n, text);
	}
	if (!total || !known.size) return undefined;
	const end = Math.min(total, start + limit - 1);
	if (start > end) return undefined;
	const body: string[] = [];
	for (let n = start; n <= end; n++) {
		const text = known.get(n);
		if (text === undefined) return undefined;
		body.push(`${String(n).padStart(4, ' ')}|${text}`);
	}
	const tail =
		end < total ? `\n(lines ${start}-${end} of ${total})` : `\n(end of file — ${total} lines)`;
	return `FILE ${label || pathKeys[0]} lines ${start}-${end}/${total}\n${body.join('\n')}${tail}`;
}

/** Drop remembered reads/lists for paths that changed on disk. */
export function invalidatePaths(
	cache: Map<string, string>,
	readPathsSeen: Set<string>,
	readMaxEnd: Map<string, number>,
	keys: Iterable<string>
): void {
	for (const k of keys) {
		readPathsSeen.delete(k);
		readMaxEnd.delete(k);
		for (const cacheKey of [...cache.keys()]) {
			if (cacheKey.startsWith(`readwin:${k}@`) || cacheKey === `list:${k}`) {
				cache.delete(cacheKey);
			}
		}
	}
}

/** Path aliases for card-driven repos where `C01.md` and `docs/C01.md` are the same file. */
export function readAliasesFor(pathKey: string): string[] {
	if (!pathKey) return [];
	const alt = pathKey.startsWith('docs/') ? pathKey.slice(5) : `docs/${pathKey}`;
	return [pathKey, alt].filter((v, i, a) => a.indexOf(v) === i);
}

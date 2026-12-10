/**
 * Same-path search cap. Exact-string query reuse lives in the loop; this catches
 * a growing `a|b|c` walk on one file after compact dropped the body.
 */

export const SEARCH_SAME_PATH_MAX = 3;

export const SEARCH_PATH_REPEAT_REFUSAL = [
	'Not run: this path was already searched this turn.',
	'Earlier hits are in the conversation. Do not grow the pattern with extra | terms.',
	'Call edit or write on this file, or search a different path.',
].join('\n');

export function searchPatternTokens(pattern: string): string[] {
	return String(pattern ?? '')
		.toLowerCase()
		.split('|')
		.map(t => t.trim())
		.filter(Boolean);
}

/** True when `next` is the same query, a token superset, or a string extension of `previous`. */
export function isRedundantSearchPattern(previous: string, next: string): boolean {
	const prev = String(previous ?? '')
		.trim()
		.toLowerCase();
	const nxt = String(next ?? '')
		.trim()
		.toLowerCase();
	if (!prev || !nxt) return false;
	if (prev === nxt) return true;
	if (nxt.startsWith(`${prev}|`)) return true;
	const a = searchPatternTokens(prev);
	const b = searchPatternTokens(nxt);
	if (!a.length || !b.length) return false;
	const setB = new Set(b);
	return a.every(t => setB.has(t)) && b.length >= a.length;
}

export type SearchRepeatState = {
	decide(pathKey: string, pattern: string): 'ok' | 'refuse';
	record(pathKey: string, pattern: string): void;
	resetPath(pathKey: string): void;
};

export function createSearchRepeatState(maxPerPath = SEARCH_SAME_PATH_MAX): SearchRepeatState {
	const cap = Math.max(1, Math.floor(maxPerPath));
	const byPath = new Map<string, { count: number; patterns: string[] }>();
	const keyOf = (pathKey: string) => pathKey || '.';
	return {
		decide(pathKey, pattern) {
			const rec = byPath.get(keyOf(pathKey));
			if (!rec) return 'ok';
			if (rec.count >= cap) return 'refuse';
			if (rec.patterns.some(p => isRedundantSearchPattern(p, pattern))) return 'refuse';
			return 'ok';
		},
		record(pathKey, pattern) {
			const key = keyOf(pathKey);
			const rec = byPath.get(key) ?? { count: 0, patterns: [] };
			rec.count += 1;
			rec.patterns.push(pattern);
			byPath.set(key, rec);
		},
		resetPath(pathKey) {
			byPath.delete(keyOf(pathKey));
		},
	};
}

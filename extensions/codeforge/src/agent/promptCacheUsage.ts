/**
 * Prompt-cache counters from a model response. Missing fields stay unknown:
 * the harness never invents a cache hit.
 */

export interface PromptCacheUsage {
	known: boolean;
	cachedTokens?: number;
	cacheWriteTokens?: number;
}

function finiteNumber(value: unknown): number | undefined {
	const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
	return Number.isFinite(n) && n >= 0 ? n : undefined;
}

function nested(obj: unknown, key: string): unknown {
	if (!obj || typeof obj !== 'object') return undefined;
	return (obj as Record<string, unknown>)[key];
}

/** Read cache read/write tokens from OpenAI-compat, Anthropic, or engine timings. */
export function readPromptCacheUsage(usage: unknown, timings?: unknown): PromptCacheUsage {
	const details = nested(usage, 'prompt_tokens_details');
	const cached =
		finiteNumber(nested(details, 'cached_tokens')) ??
		finiteNumber(nested(usage, 'cache_read_input_tokens')) ??
		finiteNumber(nested(usage, 'cached_tokens')) ??
		finiteNumber(nested(usage, 'prompt_cache_hit_tokens')) ??
		finiteNumber(nested(timings, 'cache_n')) ??
		finiteNumber(nested(timings, 'prompt_n_cached'));
	const written =
		finiteNumber(nested(usage, 'cache_creation_input_tokens')) ??
		finiteNumber(nested(usage, 'cache_write_tokens')) ??
		finiteNumber(nested(details, 'cache_write_tokens'));
	if (cached === undefined && written === undefined) {
		return { known: false };
	}
	return {
		known: true,
		...(cached !== undefined ? { cachedTokens: cached } : {}),
		...(written !== undefined ? { cacheWriteTokens: written } : {}),
	};
}

export function formatPromptCacheTrace(cache: PromptCacheUsage): string {
	if (!cache.known) return 'cache=unknown';
	const parts = ['cache=known'];
	if (cache.cachedTokens !== undefined) parts.push(`cached=${cache.cachedTokens}`);
	if (cache.cacheWriteTokens !== undefined) parts.push(`written=${cache.cacheWriteTokens}`);
	return parts.join(' ');
}

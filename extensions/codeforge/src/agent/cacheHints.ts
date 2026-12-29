/**
 * Optional prompt-cache request fields. The stable prefix is the common contract;
 * extra hints go out only when the configured engine accepts them.
 */

export interface CacheHintInput {
	provider: string;
	baseUrl?: string;
	sessionId?: string;
	model?: string;
	/** True only after a successful llama.cpp /slots (or equivalent) probe. */
	llamaSlotsKnown?: boolean;
	llamaParallel?: number;
}

function slotId(sessionId: string, model: string, parallel: number): number {
	const text = `${sessionId}\0${model}`;
	let hash = 0;
	for (let i = 0; i < text.length; i++) {
		hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
	}
	const slots = Math.max(1, Math.floor(parallel) || 1);
	return hash % slots;
}

/** Extra JSON fields for an OpenAI-compat body. Empty when the engine has no known hint. */
export function openAiCompatCacheHints(input: CacheHintInput): Record<string, unknown> {
	const provider = (input.provider || '').toLowerCase();
	if (provider === 'ollama' || provider === 'anthropic') return {};
	if (!input.llamaSlotsKnown) return {};
	const hints: Record<string, unknown> = { cache_prompt: true };
	if (input.sessionId && input.model) {
		hints.id_slot = slotId(input.sessionId, input.model, input.llamaParallel ?? 1);
	}
	return hints;
}

export function anthropicCacheControl(): { type: 'ephemeral' } {
	return { type: 'ephemeral' };
}

/** Anthropic system blocks with a cache breakpoint on the frozen system text. */
export function anthropicSystemBlocks(system: string): Array<Record<string, unknown>> | undefined {
	if (!system) return undefined;
	return [{ type: 'text', text: system, cache_control: anthropicCacheControl() }];
}

/** Mark the last tool schema so the tools prefix can be cached. */
export function anthropicToolsWithCache<T extends Record<string, unknown>>(tools: T[]): T[] {
	if (!tools.length) return tools;
	return tools.map((tool, index) =>
		index === tools.length - 1 ? { ...tool, cache_control: anthropicCacheControl() } : tool
	);
}

/**
 * Format-aware translation of the enable/disable-thinking decision into provider-specific
 * request fields. `llmThinking.ts`'s `shouldEnableThinking`/`shouldDisableThinking` (unchanged)
 * still decide *whether* to think for this round; this module only decides *how to say so* on
 * the wire, per `ModelFamilyProfile.thinkingFormat`.
 *
 * When `format` is `undefined` (model matched no `ModelFamilyProfile`), this falls back to the
 * original Qwen-shaped `llmThinkingRequestFields` so unprofiled models keep today's behavior —
 * `THINKING_MODEL_RE` stays alive purely as that fallback's name heuristic, per the plan.
 */

import { llmThinkingRequestFields, shouldDisableThinking, shouldEnableThinking, type ThinkingRoundInput } from '../llmThinking';
import type { ReasoningEffort } from '../modelProfile';
import type { ThinkingFormat } from './modelFamily';

/**
 * Composer pick replaces the on/off switch for this round.
 * Top-level `reasoning_effort` is the OpenAI / gateway field.
 * `chat_template_kwargs.reasoning_effort` is what Qwen4's Jinja reads (llama.cpp).
 * `off` + `enable_thinking: false` is the only Qwen4 pair that disables thinking.
 */
function effortBody(
	format: ThinkingFormat | undefined,
	effort: ReasoningEffort
): Record<string, unknown> {
	const enable = effort !== 'off';
	const wire = format === 'openai' && effort === 'off' ? 'none' : effort;
	const out: Record<string, unknown> = { reasoning_effort: wire };
	if (format === 'deepseek') {
		out.thinking = { type: enable ? 'enabled' : 'disabled' };
	} else if (format === 'openai') {
		return out;
	} else if (format === 'none') {
		out.chat_template_kwargs = { reasoning_effort: effort };
	} else {
		out.enable_thinking = enable;
		out.chat_template_kwargs = { enable_thinking: enable, reasoning_effort: effort };
	}
	return out;
}

export function thinkingFields(format: ThinkingFormat | undefined, input: ThinkingRoundInput): Record<string, unknown> {
	if (input.reasoningEffort) return effortBody(format, input.reasoningEffort);
	if (!format) return llmThinkingRequestFields(input);

	const enable = shouldEnableThinking(input);
	const disable = shouldDisableThinking(input);
	if (!enable && !disable) return {};

	switch (format) {
		case 'qwen':
			return { enable_thinking: enable, chat_template_kwargs: { enable_thinking: enable } };
		case 'chat-template':
			return { chat_template_kwargs: { enable_thinking: enable } };
		case 'deepseek':
			return { thinking: { type: enable ? 'enabled' : 'disabled' } };
		case 'openai':
			// No broadly-supported explicit "off" value for reasoning_effort — omit the field
			// rather than send a guess that some gateways reject.
			return enable ? { reasoning_effort: 'medium' } : {};
		case 'none':
		default:
			return {};
	}
}

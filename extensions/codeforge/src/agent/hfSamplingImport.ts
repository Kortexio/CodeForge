/**
 * Pull sampling defaults from Hugging Face `generation_config.json` (and known
 * family non-thinking presets from model cards) into a ModelProfile.
 */

import type { ModelProfile } from './modelProfile';
import type { ProfileSamplingFields } from './llmThinking';

export type ProfileSamplingSlice = ProfileSamplingFields;

export type HfGenerationConfig = {
	temperature?: number;
	top_p?: number;
	top_k?: number;
	min_p?: number;
	presence_penalty?: number;
	repetition_penalty?: number;
	do_sample?: boolean;
};

/** Official non-thinking presets from model cards (generation_config is usually thinking-only). */
const NON_THINKING_BY_FAMILY: Array<{ match: RegExp; slice: ProfileSamplingSlice }> = [
	{
		match: /\bqwen4\b/i,
		slice: {
			temperature: 0.7,
			top_p: 0.8,
			top_k: 20,
			min_p: 0,
			presence_penalty: 1.5,
			repeat_penalty: 1.0,
		},
	},
	{
		match: /\bqwen3\b/i,
		slice: {
			temperature: 0.7,
			top_p: 0.8,
			top_k: 20,
			min_p: 0,
			presence_penalty: 0,
			repeat_penalty: 1.0,
		},
	},
];

export function guessHfRepoId(model: string): string | undefined {
	const id = String(model ?? '').trim();
	if (!id) return undefined;
	if (id.includes('/')) return id;
	if (/\bqwen4-35b-a3b\b/i.test(id)) return 'unsloth/Qwen4-35B-A3B';
	if (/\bqwen3-?235b/i.test(id)) return 'Qwen/Qwen3-235B-A22B';
	if (/\bqwen3-?32b/i.test(id)) return 'Qwen/Qwen3-32B';
	if (/\bqwen3-?8b/i.test(id)) return 'Qwen/Qwen3-8B';
	if (/\bqwen3\b/i.test(id)) return 'Qwen/Qwen3-8B';
	return undefined;
}

export function generationConfigToSlice(cfg: HfGenerationConfig): ProfileSamplingSlice {
	const out: ProfileSamplingSlice = {
		temperature: typeof cfg.temperature === 'number' ? cfg.temperature : 0.7,
		top_p: typeof cfg.top_p === 'number' ? cfg.top_p : 0.95,
	};
	if (typeof cfg.top_k === 'number') out.top_k = cfg.top_k;
	if (typeof cfg.min_p === 'number') out.min_p = cfg.min_p;
	if (typeof cfg.presence_penalty === 'number') out.presence_penalty = cfg.presence_penalty;
	if (typeof cfg.repetition_penalty === 'number') out.repeat_penalty = cfg.repetition_penalty;
	return out;
}

export function knownNonThinkingPreset(modelOrRepo: string): ProfileSamplingSlice | undefined {
	const id = String(modelOrRepo ?? '');
	for (const row of NON_THINKING_BY_FAMILY) {
		if (row.match.test(id)) return { ...row.slice };
	}
	return undefined;
}

export async function fetchHfGenerationConfig(
	repoId: string,
	fetchImpl: typeof fetch = fetch
): Promise<HfGenerationConfig> {
	const repo = String(repoId ?? '')
		.trim()
		.replace(/^https?:\/\/huggingface\.co\//i, '')
		.replace(/\/tree\/.*$/i, '')
		.replace(/\/$/, '');
	if (!repo || !repo.includes('/')) {
		throw new Error('Hugging Face repo id must look like org/model');
	}
	const url = `https://huggingface.co/${repo}/raw/main/generation_config.json`;
	const res = await fetchImpl(url, { headers: { Accept: 'application/json' } });
	if (!res.ok) {
		throw new Error(`Hugging Face ${res.status} for ${repo}/generation_config.json`);
	}
	const raw = (await res.json()) as HfGenerationConfig;
	return raw && typeof raw === 'object' ? raw : {};
}

/**
 * Apply HF thinking defaults (from generation_config) and, when known, the
 * family non-thinking card values onto plan / toolReasoning / toolThinking / plain.
 */
export function applyHfSamplingToProfile(
	profile: ModelProfile,
	opts: {
		thinking: ProfileSamplingSlice;
		nonThinking?: ProfileSamplingSlice;
	}
): ModelProfile {
	const next = structuredClone(profile);
	const think = { ...opts.thinking };
	if (think.presence_penalty === undefined) think.presence_penalty = 0;
	if (think.repeat_penalty === undefined) think.repeat_penalty = 1;
	next.sampling.plan = {
		temperature: think.temperature,
		top_p: think.top_p,
		...(typeof think.top_k === 'number' ? { top_k: think.top_k } : {}),
		...(typeof think.min_p === 'number' ? { min_p: think.min_p } : {}),
		...(typeof think.presence_penalty === 'number'
			? { presence_penalty: think.presence_penalty }
			: {}),
		...(typeof think.repeat_penalty === 'number' ? { repeat_penalty: think.repeat_penalty } : {}),
		...(typeof think.dry_multiplier === 'number' ? { dry_multiplier: think.dry_multiplier } : {}),
	};
	next.sampling.toolReasoning = {
		temperature: think.temperature,
		top_p: think.top_p,
		presence_penalty: think.presence_penalty ?? 0,
		...(typeof think.top_k === 'number' ? { top_k: think.top_k } : {}),
		...(typeof think.min_p === 'number' ? { min_p: think.min_p } : {}),
		...(typeof think.repeat_penalty === 'number' ? { repeat_penalty: think.repeat_penalty } : {}),
		...(typeof think.dry_multiplier === 'number' ? { dry_multiplier: think.dry_multiplier } : {}),
	};
	const non =
		opts.nonThinking ??
		knownNonThinkingPreset(profile.model) ??
		({
			temperature: 0.7,
			top_p: 0.8,
			top_k: think.top_k,
			presence_penalty: 0,
			repeat_penalty: 1,
		} satisfies ProfileSamplingSlice);
	next.sampling.toolThinking = {
		temperature: non.temperature,
		top_p: non.top_p,
		presence_penalty: non.presence_penalty ?? 0,
		...(typeof non.top_k === 'number' ? { top_k: non.top_k } : {}),
		...(typeof non.min_p === 'number' ? { min_p: non.min_p } : {}),
		...(typeof non.repeat_penalty === 'number' ? { repeat_penalty: non.repeat_penalty } : {}),
		...(typeof non.dry_multiplier === 'number' ? { dry_multiplier: non.dry_multiplier } : {}),
	};
	next.sampling.plain = {
		temperature: non.temperature,
		top_p: non.top_p,
		...(typeof non.top_k === 'number' ? { top_k: non.top_k } : {}),
		...(typeof non.min_p === 'number' ? { min_p: non.min_p } : {}),
		...(typeof non.presence_penalty === 'number'
			? { presence_penalty: non.presence_penalty }
			: {}),
		...(typeof non.repeat_penalty === 'number' ? { repeat_penalty: non.repeat_penalty } : {}),
		...(typeof non.dry_multiplier === 'number' ? { dry_multiplier: non.dry_multiplier } : {}),
	};
	return next;
}

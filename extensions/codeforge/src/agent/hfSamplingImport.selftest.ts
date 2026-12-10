/**
 * Hugging Face sampling import → profile slices.
 */
import {
	applyHfSamplingToProfile,
	generationConfigToSlice,
	guessHfRepoId,
	knownNonThinkingPreset,
} from './hfSamplingImport';
import { defaultModelProfile } from './modelProfile';

function assert(cond: boolean, msg: string): void {
	if (!cond) throw new Error(msg);
}

assert(guessHfRepoId('qwen4-35b-a3b-ud-q4_k_xl') === 'unsloth/Qwen4-35B-A3B', 'guess qwen4 repo');
assert(guessHfRepoId('unsloth/Qwen4-35B-A3B') === 'unsloth/Qwen4-35B-A3B', 'passthrough repo id');

const think = generationConfigToSlice({
	temperature: 1.0,
	top_p: 0.95,
	top_k: 20,
	min_p: 0,
});
assert(think.temperature === 1.0 && think.top_k === 20, 'generation_config → thinking slice');

const non = knownNonThinkingPreset('qwen4-35b-a3b');
assert(!!non && non.temperature === 0.7 && non.presence_penalty === 1.5, 'qwen4 non-thinking card');
assert(!!non && non.top_k === 20, 'qwen4 non-thinking top_k');

const base = defaultModelProfile('srv', 'qwen4-35b-a3b-ud-q4_k_xl');
const next = applyHfSamplingToProfile(base, { thinking: think, nonThinking: non });
assert(next.sampling.toolReasoning.temperature === 1.0, 'toolReasoning temp from HF thinking');
assert(next.sampling.toolReasoning.top_k === 20, 'toolReasoning top_k');
assert(next.sampling.plan.top_p === 0.95, 'plan top_p');
assert(next.sampling.toolThinking.temperature === 0.7, 'toolThinking non-thinking temp');
assert(next.sampling.toolThinking.presence_penalty === 1.5, 'toolThinking presence');
assert(next.sampling.plain.top_k === 20, 'plain top_k');

console.log('hfSamplingImport.selftest: ok');

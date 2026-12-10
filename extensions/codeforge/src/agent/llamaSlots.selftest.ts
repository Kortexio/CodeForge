/**
 * Unit checks for llama.cpp slot parsing (no test runner wired — run via node).
 */
import {
	capsFromArgs,
	contextWindowFromModelsList,
	effectiveContextBudget,
	parseLlamaSlots,
	parseModelStatusArgs,
	serverRoot,
	shouldProbeLlamaSlots,
} from './llamaSlots';

function assert(cond: boolean, msg: string): void {
	if (!cond) throw new Error(msg);
}

assert(serverRoot('https://server.example/v1') === 'https://server.example', 'strip /v1');
assert(serverRoot('https://server.example/v1/') === 'https://server.example', 'strip /v1 slash');
assert(!shouldProbeLlamaSlots('https://api.openai.com/v1'), 'skip OpenAI cloud');
assert(shouldProbeLlamaSlots('https://server.kortexio.io/v1'), 'probe custom host');

const slots = parseLlamaSlots([
	{ id: 0, n_ctx: 65536 },
	{ id: 1, n_ctx: 65536 },
]);
assert(slots?.parallel === 2, 'two slots');
assert(slots?.slotContext === 65536, 'slot keeps full n_ctx');
assert(slots?.kvUnified === false, 'slots payload does not prove kv-unified');

const split = parseLlamaSlots([
	{ id: 0, n_ctx: 32768 },
	{ id: 1, n_ctx: 32768 },
]);
assert(split?.parallel === 2 && split.slotContext === 32768, 'split windows');

const unified = capsFromArgs([
	'--ctx-size',
	'65536',
	'--parallel',
	'2',
	'--kv-unified',
]);
assert(unified?.parallel === 2 && unified.slotContext === 65536 && unified.kvUnified, 'args unified');

const divided = capsFromArgs(['--ctx-size', '65536', '--parallel', '2']);
assert(divided?.slotContext === 32768 && divided.kvUnified === false, 'args divide ctx');

const fromModels = parseModelStatusArgs(
	{
		data: [
			{
				id: 'bonsai',
				status: { args: ['--ctx-size', '65536', '--parallel', '2', '--kv-unified'] },
			},
		],
	},
	'bonsai'
);
assert(fromModels?.parallel === 2 && fromModels.slotContext === 65536, 'model status args');

assert(effectiveContextBudget(65536, { parallel: 2, slotContext: 32768, kvUnified: false }) === 32768, 'server wins over a larger stored value');
assert(effectiveContextBudget(8192, { parallel: 2, slotContext: 32768, kvUnified: false }) === 32768, 'server wins over a smaller stored value');
assert(effectiveContextBudget(65536, undefined) === 65536, 'no caps');
assert(
	effectiveContextBudget(undefined, { parallel: 1, slotContext: 80000, kvUnified: false }) === 80000,
	'empty config uses the live slot'
);

assert(
	contextWindowFromModelsList({
		data: [{ id: 'qwen', meta: { n_ctx: 92160 } }],
	}) === 92160,
	'llama.cpp meta.n_ctx'
);
assert(
	contextWindowFromModelsList({
		data: [
			{ id: 'a', meta: { n_ctx: 32768 } },
			{ id: 'b', max_model_len: 65536 },
		],
	}) === 65536,
	'max across models'
);
assert(contextWindowFromModelsList({ data: [{ id: 'gpt' }] }) === undefined, 'no ctx fields');
assert(contextWindowFromModelsList({ data: [{ id: 'tiny', meta: { n_ctx: 512 } }] }) === undefined, 'below floor');

console.log('llamaSlots.selftest ok');

/**
 * ModelProfile defaults, merge, load, strong calibration.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
	applyCalibrationFromStats,
	applyProfileEditorPatch,
	applyStrongCalibration,
	candidateArmWins,
	candidateToolTransport,
	classifyCalibration,
	collectModelProfileChoices,
	contextSizeChoices,
	defaultModelProfile,
	formatContextK,
	listModelProfileRefs,
	loadModelProfile,
	mergeModelProfile,
	resolveProfileForRun,
	markThinkingSupported,
	parseReasoningEffort,
	reasoningEffortChoices,
	reasoningEffortLabel,
	resolveContractClass,
	saveModelProfile,
} from './modelProfile';

function assert(cond: boolean, msg: string): void {
	if (!cond) throw new Error(msg);
}

const d = defaultModelProfile('s', 'm');
assert(d.sampling.toolThinking.presence_penalty === 0, 'pp 0');
assert(d.mutations.writeMaxContentLines === 180, 'write cap 180');
assert(d.mutations.similarEditMatch === true, 'similar edit match on');
assert(d.loop.exploreCap === false, 'explore cap off until calibrate keeps it');
assert(d.loop.stallThreshold === 3, 'default stall 3');
assert(d.loop.consecutiveMistakeLimit === 6, 'default mistake limit 6');
assert(d.finish.specSelfCheckEnabled === true, 'spec check on');
assert(d.orchestrator.itemMaxSteps === 25, 'orch steps');

const merged = mergeModelProfile(d, {
	mutations: {
		writeMaxContentLines: 0,
		largeFileExistingLines: 60,
		enforceMassRewriteGate: false,
		similarEditMatch: true,
	},
});
assert(merged.mutations.writeMaxContentLines === 0, 'merge override');
assert(merged.sampling.toolThinking.temperature === 0.7, 'merge keeps rest');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-prof-'));
const fp = path.join(tmp, 'profile.json');
saveModelProfile(merged, fp);
const loaded = loadModelProfile('s', 'm', {
	filePath: fp,
	createIfMissing: false,
	applyHysteresis: false,
});
assert(loaded.mutations.writeMaxContentLines === 0, 'load disk');
assert(d.thinking.toolRounds === false, 'tool-round thinking off by default');

const legacyFp = path.join(tmp, 'legacy.json');
const legacy = structuredClone(d) as Partial<typeof d>;
delete legacy.thinking;
fs.writeFileSync(legacyFp, JSON.stringify(legacy), 'utf8');
const legacyLoaded = loadModelProfile('s', 'm', {
	filePath: legacyFp,
	createIfMissing: false,
	applyHysteresis: false,
});
assert(legacyLoaded.thinking.toolRounds === false, 'profile written before the knob gets the default');

const thinkFp = path.join(tmp, 'think.json');
saveModelProfile(mergeModelProfile(d, { thinking: { ...d.thinking, toolRounds: true } }), thinkFp);
const thinkLoaded = loadModelProfile('s', 'm', {
	filePath: thinkFp,
	createIfMissing: false,
	applyHysteresis: false,
});
assert(thinkLoaded.thinking.toolRounds === true, 'toolRounds knob loads from disk');
assert(
	applyCalibrationFromStats(thinkLoaded, { passRate: 0.4, badArgsRate: 0.2, lengthExits: 0, totalRuns: 4 })
		.profile.thinking.toolRounds === true,
	'weak calibration keeps the thinking knob'
);

const strong = applyStrongCalibration(defaultModelProfile('s', 'strong'), {
	passRate: 1,
	badArgsRate: 0.01,
	lengthExits: 0,
	totalRuns: 12,
});
assert(strong.mutations.writeMaxContentLines === 0, 'strong no write cap');
assert(strong.finish.specSelfCheckEnabled === false, 'strong no spec check');
assert(strong.prompt.forcedWeakSkill === false, 'strong no weak skill');

const strongBorder = applyStrongCalibration(defaultModelProfile('s', 'strong2'), {
	passRate: 0.5,
	badArgsRate: 0.03,
	lengthExits: 0,
	totalRuns: 12,
});
assert(strongBorder.mutations.writeMaxContentLines === 0, '0.03 clears write cap');
assert(strongBorder.prompt.forcedWeakSkill === false, '0.03 clears weak skill');
assert(strongBorder.finish.specSelfCheckEnabled === true, 'spec check needs 11/12');

assert(classifyCalibration({ passRate: 0.5, badArgsRate: 0.03, lengthExits: 0, totalRuns: 12 }) === 'strong', 'class strong');
assert(classifyCalibration({ passRate: 0.5, badArgsRate: 0.2, lengthExits: 0, totalRuns: 12 }) === 'weak', 'class weak');
assert(
	classifyCalibration({
		passRate: 0.9,
		badArgsRate: 0.01,
		lengthExits: 0,
		totalRuns: 12,
		nativeToolCalls: 0,
	}) === 'weak',
	'no native → weak'
);
assert(
	classifyCalibration({
		passRate: 0.4,
		badArgsRate: 0.01,
		lengthExits: 0,
		totalRuns: 12,
		nativeToolCalls: 10,
	}) === 'weak',
	'low passRate → weak'
);

const autoWeak = applyCalibrationFromStats(defaultModelProfile('s', 'auto'), {
	passRate: 0.4,
	badArgsRate: 0.2,
	lengthExits: 0,
	totalRuns: 12,
});
assert(autoWeak.classification === 'weak', 'auto weak');
assert(autoWeak.profile.mutations.writeMaxContentLines === 180, 'auto weak cap');

const autoStrong = applyCalibrationFromStats(defaultModelProfile('s', 'auto2'), {
	passRate: 0.5,
	badArgsRate: 0.03,
	lengthExits: 0,
	totalRuns: 12,
});
assert(autoStrong.classification === 'strong', 'auto strong');
assert(autoStrong.profile.mutations.writeMaxContentLines === 0, 'auto strong no cap');

assert(d.thinking.maxTokens > d.completion.mutatingMaxTokens, 'thinking cap leaves room above the write cap');
assert(d.thinking.supported === undefined, 'support is unmeasured until calibrate');

assert(
	d.sampling.toolReasoning.temperature === d.sampling.toolThinking.temperature &&
		d.sampling.toolReasoning.top_p === d.sampling.toolThinking.top_p,
	'thinking tool rounds default to the tool sampling (one variable at a time)'
);
const withServer = resolveProfileForRun('s', 'srv-samp', { temperature: 0.4 }, {
	filePath: path.join(tmp, 'srv-samp.json'),
	createIfMissing: false,
	applyHysteresis: false,
});
assert(withServer.sampling.toolReasoning.temperature === 0.4, 'server sampling override reaches toolReasoning');

const arm = (passes: number, runs: number, meanScore: number) => ({ passes, runs, meanScore });
assert(candidateArmWins(arm(8, 12, 85), arm(10, 12, 80)), 'more passes wins');
assert(!candidateArmWins(arm(10, 12, 80), arm(8, 12, 95)), 'fewer passes loses despite a higher mean');
assert(
	!candidateArmWins(arm(9, 12, 82), arm(9, 12, 88)),
	'same pass rate never wins on mean alone — aggregate-only path requires a clear pass-rate gain'
);
assert(!candidateArmWins(arm(9, 12, 88), arm(9, 12, 88)), 'tie keeps the baseline');
assert(!candidateArmWins(arm(9, 12, 88), arm(0, 0, 0)), 'empty candidate arm never wins');
// 2026-10-25 calibrate: thinking off 10/12 · 98.5 vs on 9/12 · 88.8
assert(!candidateArmWins(arm(10, 12, 98.5), arm(9, 12, 88.8)), 'measured thinking-on arm loses');

const transport = (over: Partial<Parameters<typeof candidateToolTransport>[0]>) =>
	candidateToolTransport({
		reps: 3,
		current: 'native',
		classification: 'weak',
		badArgsRate: 0,
		refusalRate: 0,
		...over,
	});
assert(transport({ reps: 1, badArgsRate: 0.356 }) === undefined, 'one rep never proposes (the 2026-10-25 CS3 cell)');
assert(transport({ badArgsRate: 0.2 }) === 'text', 'leaky args propose text');
assert(transport({ badArgsRate: 0.01, refusalRate: 0.15 }) === 'text', 'many refusals propose text');
assert(transport({ badArgsRate: 0.2, current: 'text' }) === undefined, 'no proposal when already on text');
assert(
	transport({ classification: 'strong', badArgsRate: 0.01, current: 'text' }) === 'native',
	'clean strong on text proposes native'
);
assert(transport({ classification: 'strong', badArgsRate: 0.01 }) === undefined, 'clean strong on native: nothing to try');
assert(transport({ badArgsRate: 0.06 }) === undefined, 'in-between proposes nothing');

const edited = applyProfileEditorPatch(defaultModelProfile('srv', 'local-model'), {
	thinking: { escalate: false, maxEscalationsPerTurn: 1, maxTokens: 2048, toolRounds: false },
	sampling: {
		toolThinking: { temperature: 0.3, top_p: 0.8, top_k: 20, min_p: 0, repeat_penalty: 1 },
		toolReasoning: { temperature: 0.25, top_k: 40 },
		plain: { temperature: 0.2 },
		plan: { top_k: 20 },
	},
	completion: { mutatingMaxTokens: 4096 },
	toolTransport: 'native',
});
assert(edited.thinking.escalate === false, 'editor clears escalate');
assert(edited.thinking.maxEscalationsPerTurn === 1, 'editor escalations');
assert(edited.thinking.maxTokens === 2048, 'editor thinking tokens');
assert(edited.sampling.toolThinking.temperature === 0.3, 'editor toolThinking temp');
assert(edited.sampling.toolThinking.top_k === 20, 'editor toolThinking top_k');
assert(edited.sampling.toolThinking.min_p === 0, 'editor toolThinking min_p');
assert(edited.sampling.toolReasoning.temperature === 0.25, 'editor toolReasoning temp');
assert(edited.sampling.toolReasoning.top_k === 40, 'editor toolReasoning top_k');
assert(edited.sampling.plan.top_k === 20, 'editor plan top_k');
assert(edited.sampling.plain.temperature === 0.2, 'editor keeps plain');
assert(edited.completion.mutatingMaxTokens === 4096, 'editor completion');
assert(edited.toolTransport === 'native', 'editor transport');
assert(edited.mutations.writeMaxContentLines === 180, 'editor leaves unrelated knobs');

const clearedTransport = applyProfileEditorPatch(edited, { toolTransport: '' });
assert(clearedTransport.toolTransport === undefined, 'empty transport clears override');

const clamped = applyProfileEditorPatch(d, {
	thinking: { maxTokens: 10, maxEscalationsPerTurn: 99 },
	sampling: { toolThinking: { temperature: 9 } },
});
assert(clamped.thinking.maxTokens === 256, 'thinking tokens floor');
assert(clamped.thinking.maxEscalationsPerTurn === 32, 'escalations ceiling');
assert(clamped.sampling.toolThinking.temperature === 2, 'temp ceiling');

assert(Array.isArray(listModelProfileRefs()), 'list refs returns array');
const choices = collectModelProfileChoices([{ id: 'srv-ui', models: ['model-a', 'model-b'] }]);
assert(
	choices.some(c => c.serverId === 'srv-ui' && c.model === 'model-a' && c.exists === false),
	'collect includes configured models without a file'
);

const unmarked = defaultModelProfile('s2', 'm2');
const thinkPath = path.join(tmp, 'think.json');
assert(markThinkingSupported(unmarked, thinkPath), 'unmeasured reasoning marks supported');
assert(unmarked.thinking.supported === true, 'supported true');
assert(markThinkingSupported(unmarked, thinkPath) === false, 'already measured is a no-op');
const persisted = JSON.parse(fs.readFileSync(thinkPath, 'utf8')) as { thinking: { supported?: boolean } };
assert(persisted.thinking.supported === true, 'supported persisted');

// resolveContractClass precedence
{
	const base = defaultModelProfile('s', 'cls');
	base.calibration = {
		at: '2026-01-01',
		suite: 'T2',
		passRate: 1,
		meanScore: 100,
		classification: 'weak',
	};
	base.contractClass = 'strong';
	assert(resolveContractClass(base) === 'strong', 'user strong ignores bench weak');

	base.contractClass = 'weak';
	base.calibration.classification = 'strong';
	base.prompt.forcedWeakSkill = false;
	assert(resolveContractClass(base) === 'weak', 'user weak ignores bench strong');

	base.contractClass = 'auto';
	delete base.calibration;
	assert(resolveContractClass(base) === 'weak', 'auto without classification is weak');

	base.calibration = {
		at: '2026-01-01',
		suite: 'T2',
		passRate: 1,
		meanScore: 100,
		classification: 'strong',
		stale: true,
	};
	base.prompt.forcedWeakSkill = false;
	assert(resolveContractClass(base) === 'weak', 'auto stale is weak');

	base.calibration.stale = false;
	base.prompt.forcedWeakSkill = true;
	assert(resolveContractClass(base) === 'weak', 'auto strong + forcedWeakSkill is weak');

	base.prompt.forcedWeakSkill = false;
	assert(resolveContractClass(base) === 'strong', 'auto strong fresh is strong');
}

assert(reasoningEffortChoices('Qwen4-35B-A3B').join() === 'off,low,high,xhigh', 'qwen4 efforts');
assert(reasoningEffortChoices('llama-3.1-8b').join() === 'low,medium,high,xhigh', 'cursor efforts');
assert(reasoningEffortLabel('xhigh') === 'Extra High', 'extra high label');
assert(reasoningEffortLabel(undefined) === 'High', 'unset effort shows High');
assert(parseReasoningEffort('medium') === 'medium', 'parse medium');
assert(parseReasoningEffort('max') === undefined, 'reject unknown effort');
assert(formatContextK(262144) === '256K', '256K');
assert(formatContextK(512000) === '500K', '500K');
assert(contextSizeChoices(32768).some(c => c.tokens === 32768), 'cap is a choice');
assert(!contextSizeChoices(32768).some(c => c.tokens === 262144), 'above the window is hidden');
{
	const saved = defaultModelProfile('s', 'qwen4');
	saved.thinking.reasoningEffort = 'low';
	saved.contextTokens = 32768;
	const fp = path.join(tmp, 'pick.json');
	saveModelProfile(saved, fp);
	const loaded = loadModelProfile('s', 'qwen4', { createIfMissing: false, applyHysteresis: false, filePath: fp });
	assert(loaded.thinking.reasoningEffort === 'low', 'effort persisted');
	assert(loaded.contextTokens === 32768, 'context persisted');
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log('modelProfile.selftest: ok');

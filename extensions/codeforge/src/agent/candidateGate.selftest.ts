import { assertLedger, decideCandidate, decideCostCandidate } from './candidateGate';

function assert(cond: boolean, msg: string): void {
	if (!cond) throw new Error(msg);
}

const ceilingPlusGain = decideCandidate({
	byTask: {
		T2: { baseline: [100, 100, 100], candidate: [100, 100, 100] },
		T4: { baseline: [60, 62, 61], candidate: [90, 88, 92] },
	},
});
assert(ceilingPlusGain.decision === 'keep', 'ceiling task + clear gain keeps');

const noisyOnePass = decideCandidate({
	byTask: {
		T2: { baseline: [100, 91, 91], candidate: [100, 40, 100] },
		T4: { baseline: [100, 100, 100], candidate: [100, 100, 100] },
		CS2: { baseline: [100, 100, 100], candidate: [100, 100, 100] },
		CS3: { baseline: [100, 100, 90], candidate: [100, 100, 100] },
	},
});
assert(noisyOnePass.decision === 'revert', 'noisy one-pass style arm reverts');

const regress = decideCandidate({
	byTask: {
		T2: { baseline: [100, 100, 100], candidate: [40, 40, 100] },
		T4: { baseline: [80, 80, 80], candidate: [95, 95, 95] },
	},
});
assert(regress.decision === 'revert', 'task regression reverts even if other task gains');

const thin = decideCandidate({
	byTask: { T2: { baseline: [40], candidate: [90] } },
});
assert(thin.decision === 'revert', 'one rep reverts');

const okLedger = assertLedger({
	expected: ['T2-r1', 'T2-r2'],
	recorded: ['T2-r2', 'T2-r1'],
});
assert(okLedger.ok, 'ledger accepts same labels unsorted');

const badLedger = assertLedger({
	expected: ['T2-r1', 'T2-r2'],
	recorded: ['T2-r1'],
	unscored: ['T2-r2'],
});
assert(!badLedger.ok && /unscored/.test(badLedger.reason), 'unscored blocks decision');

const tieScores = {
	T2: { baseline: [100, 100, 100], candidate: [100, 100, 100] },
	T4: { baseline: [100, 100, 100], candidate: [100, 100, 100] },
};
const cheaper = decideCostCandidate({
	byTask: tieScores,
	cost: { baseline: [40, 44, 42, 38, 41, 43], candidate: [30, 31, 29, 33, 30, 28] },
});
assert(cheaper.decision === 'keep', 'tied scores with ≥10% fewer tool calls keeps');
assert(decideCandidate({ byTask: tieScores }).decision === 'revert', 'score gate alone reverts the tie');

const barelyCheaper = decideCostCandidate({
	byTask: tieScores,
	cost: { baseline: [40, 40, 40, 40, 40, 40], candidate: [38, 38, 38, 38, 38, 38] },
});
assert(barelyCheaper.decision === 'revert', '5% cheaper is not enough');

const noCost = decideCostCandidate({ byTask: tieScores, cost: { baseline: [], candidate: [] } });
assert(noCost.decision === 'revert' && /no cost samples/.test(noCost.reason), 'no cost samples reverts');

const cheapButRegressed = decideCostCandidate({
	byTask: {
		T2: { baseline: [100, 100, 100], candidate: [40, 40, 100] },
		T4: { baseline: [100, 100, 100], candidate: [100, 100, 100] },
	},
	cost: { baseline: [40, 40, 40, 40, 40, 40], candidate: [10, 10, 10, 10, 10, 10] },
});
assert(cheapButRegressed.decision === 'revert', 'task regression reverts even when cheaper');

const cheapButThin = decideCostCandidate({
	byTask: { T2: { baseline: [100], candidate: [100] } },
	cost: { baseline: [40], candidate: [10] },
});
assert(cheapButThin.decision === 'revert', 'missing reps revert even when cheaper');

console.log('candidateGate.selftest: ok');

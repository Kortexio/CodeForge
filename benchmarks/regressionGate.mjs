/**
 * Offline regression gate between two bench result sets (no model, no network).
 *
 * Both sides are bench result JSON (`results/<run>.json`): one object or an array of them.
 * Results are matched by `task`. A field is compared only when BOTH sides carry a value of the
 * expected type; a missing field, `null`, or a field from an older result is never a regression
 * and never counts as zero.
 *
 * Regressions (candidate worse than baseline, same task):
 * - score: candidate < baseline
 * - falseDone: baseline false, candidate true (booleans per task, not report totals)
 * - steps: candidate > baseline + stepsTolerance
 * - editFirstStep: candidate later than baseline (both numbers)
 * - toolCallCount: candidate > baseline (one count per emitted tool call, toolCallId)
 * - firstCallMs: candidate > baseline + firstCallToleranceMs (turn start → first token of call 1)
 * - thrash counters in `protocol`: exploreCalls, exploreQueryRepeats, exploreCapHits increased
 *
 * Read, not gated: elapsedMs, cachedCallMs, modelCallCount, toolCallCounts (per tool),
 * prefixPairs, prefixStablePairs, prefixBreaks, cacheKnownCalls, cacheUnknownCalls,
 * promptTokensCall2, cachedTokensCall2. They are in the JSON and the A/B report.
 * A tool going up while the total goes down is not a regression. Cache tokens depend
 * on the server; a silent server leaves them absent.
 *
 * A task is skipped when either side is notRun or infrastructureError. A gate that compared no
 * task is not a pass: it returns `notRun` with the reason.
 *
 * This module is not used by revise, calibrate, or the score. It decides nothing about the harness.
 */

export const THRASH_COUNTERS = Object.freeze(['exploreCalls', 'exploreQueryRepeats', 'exploreCapHits']);

const isNum = v => typeof v === 'number' && Number.isFinite(v);

function index(side, label) {
	const list = Array.isArray(side) ? side : [side];
	const byTask = new Map();
	for (const r of list) {
		if (!r || typeof r !== 'object') continue;
		const id = typeof r.task === 'string' ? r.task : '';
		if (!id) continue;
		if (byTask.has(id)) {
			throw new Error(`${label} has more than one result for task ${id}; compare one result per task`);
		}
		byTask.set(id, r);
	}
	return byTask;
}

function unusable(r) {
	return !!(r.notRun || r.infrastructureError);
}

/**
 * @param {object | object[]} baseline
 * @param {object | object[]} candidate
 * @param {{ stepsTolerance: number, firstCallToleranceMs: number }} opts both are required (>= 0);
 *   the gate has no default for either.
 * @returns {{
 *   ok: boolean,
 *   notRun?: boolean,
 *   reason?: string,
 *   compared: number,
 *   regressions: Array<{ task: string, field: string, baseline: unknown, candidate: unknown }>,
 *   skipped: Array<{ task: string, reason: string }>
 * }}
 */
export function compareBenchResults(baseline, candidate, opts) {
	const tol = opts?.stepsTolerance;
	if (!isNum(tol) || tol < 0) {
		throw new Error('compareBenchResults needs opts.stepsTolerance (a number >= 0)');
	}
	const timeTol = opts?.firstCallToleranceMs;
	if (!isNum(timeTol) || timeTol < 0) {
		throw new Error('compareBenchResults needs opts.firstCallToleranceMs (a number >= 0)');
	}
	const base = index(baseline, 'baseline');
	const cand = index(candidate, 'candidate');
	const regressions = [];
	const skipped = [];
	let compared = 0;

	for (const [task, b] of base) {
		const c = cand.get(task);
		if (!c) {
			skipped.push({ task, reason: 'missing in candidate' });
			continue;
		}
		if (unusable(b) || unusable(c)) {
			skipped.push({ task, reason: 'notRun or infrastructureError' });
			continue;
		}
		compared += 1;
		const add = (field, from, to) => regressions.push({ task, field, baseline: from, candidate: to });

		if (isNum(b.score) && isNum(c.score) && c.score < b.score) add('score', b.score, c.score);
		if (b.falseDone === false && c.falseDone === true) add('falseDone', false, true);
		if (isNum(b.steps) && isNum(c.steps) && c.steps > b.steps + tol) add('steps', b.steps, c.steps);
		if (isNum(b.editFirstStep) && isNum(c.editFirstStep) && c.editFirstStep > b.editFirstStep) {
			add('editFirstStep', b.editFirstStep, c.editFirstStep);
		}
		if (isNum(b.toolCallCount) && isNum(c.toolCallCount) && c.toolCallCount > b.toolCallCount) {
			add('toolCallCount', b.toolCallCount, c.toolCallCount);
		}
		if (isNum(b.firstCallMs) && isNum(c.firstCallMs) && c.firstCallMs > b.firstCallMs + timeTol) {
			add('firstCallMs', b.firstCallMs, c.firstCallMs);
		}
		for (const key of THRASH_COUNTERS) {
			const from = b.protocol?.[key];
			const to = c.protocol?.[key];
			if (isNum(from) && isNum(to) && to > from) add(`protocol.${key}`, from, to);
		}
	}
	for (const task of cand.keys()) {
		if (!base.has(task)) skipped.push({ task, reason: 'missing in baseline' });
	}

	if (compared === 0) {
		return {
			ok: false,
			notRun: true,
			reason: 'no task was present and runnable on both sides',
			compared,
			regressions,
			skipped,
		};
	}
	return { ok: regressions.length === 0, compared, regressions, skipped };
}

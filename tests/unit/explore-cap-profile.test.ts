/**
 * Explore cap outside the weak harness (profile `loop.exploreCap`) and the calibrate cost gate.
 */
import { decideCostCandidate } from '../../extensions/codeforge/src/agent/candidateGate';
import { createExploreCap, exploreCapEnabled } from '../../extensions/codeforge/src/agent/exploreCap';
import { defaultModelProfile } from '../../extensions/codeforge/src/agent/modelProfile';

function streakUntilRefuse(enabled: boolean): boolean {
	const cap = createExploreCap({ enabled, limit: 8, refuseAfter: 4 });
	for (let i = 0; i < 12; i++) cap.onTool('read', false);
	return cap.shouldRefuse();
}

describe('loop.exploreCap', () => {
	it('defaults off', () => {
		expect(defaultModelProfile('s', 'm').loop.exploreCap).toBe(false);
	});

	it('refuses on the strong harness only when the profile sets it', () => {
		const profile = defaultModelProfile('s', 'm');
		expect(streakUntilRefuse(exploreCapEnabled(false, profile))).toBe(false);
		profile.loop.exploreCap = true;
		expect(streakUntilRefuse(exploreCapEnabled(false, profile))).toBe(true);
	});

	it('always caps on the weak harness', () => {
		expect(streakUntilRefuse(exploreCapEnabled(true, defaultModelProfile('s', 'm')))).toBe(true);
	});
});

describe('decideCostCandidate', () => {
	const tie = {
		T2: { baseline: [100, 100, 100], candidate: [100, 100, 100] },
		T4: { baseline: [100, 100, 100], candidate: [100, 100, 100] },
	};

	it('keeps a score tie only with ≥10% fewer tool calls', () => {
		expect(
			decideCostCandidate({ byTask: tie, cost: { baseline: [40, 40, 40], candidate: [30, 30, 30] } }).decision
		).toBe('keep');
		expect(
			decideCostCandidate({ byTask: tie, cost: { baseline: [40, 40, 40], candidate: [38, 38, 38] } }).decision
		).toBe('revert');
	});

	it('reverts without cost samples, on regression, and on missing reps', () => {
		expect(decideCostCandidate({ byTask: tie, cost: { baseline: [], candidate: [] } }).decision).toBe('revert');
		expect(
			decideCostCandidate({
				byTask: { ...tie, T2: { baseline: [100, 100, 100], candidate: [40, 40, 100] } },
				cost: { baseline: [40, 40, 40], candidate: [5, 5, 5] },
			}).decision
		).toBe('revert');
		expect(
			decideCostCandidate({
				byTask: { T2: { baseline: [100], candidate: [100] } },
				cost: { baseline: [40], candidate: [5] },
			}).decision
		).toBe('revert');
	});
});

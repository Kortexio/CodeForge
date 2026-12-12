/**
 * Two rounds without progress close the turn — no extra blocked: note.
 */
import {
	dropExploreTools,
	isNoEffectRound,
	shouldRecoverNoEffect,
	shouldStopNoEffect,
	shouldStopNoEffectAfterRecovery,
} from '../../extensions/codeforge/src/agent/loopDetector';

describe('no-effect rounds', () => {
	it('treats think-only and refused explore as no effect', () => {
		expect(
			isNoEffectRound({
				toolNames: ['think'],
				closedExploreOnly: false,
				hadUiChange: false,
				hadUiUnchanged: false,
			})
		).toBe(true);
		expect(
			isNoEffectRound({
				toolNames: ['read', 'read'],
				closedExploreOnly: true,
				hadUiChange: false,
				hadUiUnchanged: false,
			})
		).toBe(true);
		expect(
			isNoEffectRound({
				toolNames: ['think', 'read'],
				closedExploreOnly: false,
				hadUiChange: false,
				hadUiUnchanged: false,
				actionLabels: ['think', 'read advised (already-in-context)'],
			})
		).toBe(true);
	});

	it('treats unchanged browser-only rounds as no effect', () => {
		expect(
			isNoEffectRound({
				toolNames: ['browser_navigate', 'browser_screenshot'],
				closedExploreOnly: false,
				hadUiChange: false,
				hadUiUnchanged: true,
			})
		).toBe(true);
		expect(
			isNoEffectRound({
				toolNames: ['browser_click'],
				closedExploreOnly: false,
				hadUiChange: true,
				hadUiUnchanged: true,
			})
		).toBe(false);
	});

	it('stops after two no-effect rounds and not after one', () => {
		expect(shouldStopNoEffect(0)).toBe(false);
		expect(shouldStopNoEffect(1)).toBe(false);
		expect(shouldStopNoEffect(2)).toBe(true);
	});

	it('treats explore blocked (phase) as no effect', () => {
		expect(
			isNoEffectRound({
				toolNames: ['read'],
				closedExploreOnly: false,
				hadUiChange: false,
				hadUiUnchanged: false,
				actionLabels: ['read blocked (phase)'],
			})
		).toBe(true);
		expect(
			isNoEffectRound({
				toolNames: ['read'],
				closedExploreOnly: false,
				hadUiChange: false,
				hadUiUnchanged: false,
				actionLabels: ['read blocked (unknown tool)'],
			})
		).toBe(true);
	});

	it('recovers once at two no-effect rounds, then stops on the next', () => {
		expect(shouldRecoverNoEffect({ noEffectRounds: 2, recovered: false })).toBe(true);
		expect(shouldRecoverNoEffect({ noEffectRounds: 2, recovered: true })).toBe(false);
		expect(shouldStopNoEffectAfterRecovery({ noEffectRounds: 1, recovered: true })).toBe(true);
		expect(shouldStopNoEffectAfterRecovery({ noEffectRounds: 1, recovered: false })).toBe(false);
		expect([...dropExploreTools(['read', 'edit', 'shell'])].sort()).toEqual(['edit', 'shell']);
	});
});

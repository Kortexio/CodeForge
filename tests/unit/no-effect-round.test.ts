/**
 * Two rounds without progress close the turn — no extra blocked: note.
 */
import {
	isNoEffectRound,
	shouldStopNoEffect,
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
});

/**
 * Weak-profile only: consecutive explore-only tools without an effectful step.
 * Strong models keep unlimited reads (HEURISTICS removed global exploreBudget).
 */
import { isExploreToolName } from './loopDetector';

export type ExploreCapDecision = 'ok' | 'escalate' | 'refuse';

export type ExploreCap = {
	/** Record one completed tool; returns what the loop should do next. */
	onTool(name: string, effectful: boolean): ExploreCapDecision;
	streak(): number;
	reset(): void;
};

export function createExploreCap(opts: {
	enabled: boolean;
	/** Consecutive explore tools before escalate (default 8). */
	limit?: number;
	/** Extra explore tools after escalate before refuse (default 4). */
	refuseAfter?: number;
}): ExploreCap {
	const limit = Math.max(2, Math.floor(opts.limit ?? 8));
	const refuseAfter = Math.max(1, Math.floor(opts.refuseAfter ?? 4));
	let streak = 0;
	let escalated = false;

	return {
		onTool(name: string, effectful: boolean): ExploreCapDecision {
			if (!opts.enabled) return 'ok';
			if (effectful) {
				streak = 0;
				return 'ok';
			}
			// Non-explore tools (think, skill, …) neither count nor reset the streak.
			if (!isExploreToolName(name)) return 'ok';
			streak += 1;
			if (streak < limit) return 'ok';
			if (!escalated) {
				escalated = true;
				return 'escalate';
			}
			if (streak >= limit + refuseAfter) return 'refuse';
			return 'ok';
		},
		streak(): number {
			return streak;
		},
		reset(): void {
			streak = 0;
			escalated = false;
		},
	};
}

export const EXPLORE_CAP_REFUSAL = [
	'Not run: too many consecutive explore-only tools without a change or verify step.',
	'Call edit/write/shell (or another effectful tool), or reply blocked: <reason>.',
].join('\n');

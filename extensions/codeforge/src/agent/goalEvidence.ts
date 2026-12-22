/**
 * Goal close is decided by oracle evidence. The author model and the transcript judge
 * cannot mark a goal done.
 */

export const GOAL_REOPEN_CAP = 3;

export type GoalCloseDecision =
	| { status: 'done'; reason: string }
	| { status: 'open'; reason: string; reopen: true }
	| { status: 'blocked'; reason: string };

export function decideGoalClose(input: {
	wroteFiles: boolean;
	oracleGreen: boolean;
	hasVerifyCommands: boolean;
	oracleNone: boolean;
	reopenCount: number;
	judgeSaysComplete?: boolean;
}): GoalCloseDecision {
	const evidenceGreen =
		input.oracleNone || (!input.wroteFiles && !input.hasVerifyCommands) || input.oracleGreen;
	if (input.judgeSaysComplete && !evidenceGreen) {
		return refuseOrBlock(input, 'judge said complete while the oracle is red or missing');
	}
	if (!input.wroteFiles && !input.hasVerifyCommands) {
		return { status: 'done', reason: 'no writes to verify' };
	}
	if (input.oracleNone) {
		return { status: 'done', reason: 'oracle recorded none' };
	}
	if (!input.hasVerifyCommands) {
		return refuseOrBlock(input, 'files changed and no verification command is recorded');
	}
	if (!input.oracleGreen) {
		return refuseOrBlock(input, 'oracle is red');
	}
	return { status: 'done', reason: 'oracle green' };
}

function refuseOrBlock(
	input: { reopenCount: number },
	reason: string
): GoalCloseDecision {
	if (input.reopenCount >= GOAL_REOPEN_CAP) {
		return { status: 'blocked', reason: `${reason}; reopen cap reached` };
	}
	return { status: 'open', reason, reopen: true };
}

/** Judge text may reopen a turn. It never authorizes done. */
export function judgeRequestsReopen(judgeText: string): boolean {
	const text = String(judgeText || '').trim();
	if (!text) return false;
	return /\bstill missing\b/i.test(text) || /\bnot complete\b/i.test(text);
}

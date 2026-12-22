/**
 * Session goal persisted until oracle evidence marks it done, or the reopen cap marks it blocked.
 */

export type GoalStatus = 'open' | 'done' | 'blocked';

export interface SessionGoal {
	text: string;
	status: GoalStatus;
}

export function normalizeGoal(raw: unknown): SessionGoal | undefined {
	if (!raw || typeof raw !== 'object') return undefined;
	const rec = raw as { text?: unknown; status?: unknown };
	const text = String(rec.text ?? '').trim();
	if (!text) return undefined;
	const status: GoalStatus =
		rec.status === 'done' ? 'done' : rec.status === 'blocked' ? 'blocked' : 'open';
	return { text, status };
}

export function formatGoalPrompt(goal: SessionGoal | undefined): string {
	if (!goal || goal.status !== 'open' || !goal.text.trim()) return '';
	return `Active goal (keep working until the harness closes it on a green oracle):\n${goal.text.trim()}`;
}

export function applyGoalToTask(task: string, goal: SessionGoal | undefined): string {
	const block = formatGoalPrompt(goal);
	if (!block) return task;
	return `${block}\n\n${task}`;
}

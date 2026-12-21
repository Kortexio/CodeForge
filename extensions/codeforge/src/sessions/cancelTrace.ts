/**
 * Factual tool list recorded when a turn is cancelled.
 * The next turn reads this from the session history.
 */

import type { ChatSession, ToolTraceEntry } from './sessionStore';

export function formatCancelledTurn(traces: ToolTraceEntry[], turn: number): string {
	const ran = traces.filter(t => t.turn === turn || (t.turn === undefined && turn === 0));
	if (!ran.length) return 'Cancelled.';
	const lines = ran.map(t => `- ${t.name}: ${t.success ? 'ran' : 'failed'}`);
	return ['Cancelled.', 'Tools this turn:', ...lines].join('\n');
}

export function cancelledMessageForSession(session: ChatSession | undefined, turn: number): string {
	if (!session) return 'Cancelled.';
	return formatCancelledTurn(session.toolTraces ?? [], turn);
}

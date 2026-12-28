/**
 * What Enter does while the agent is already working.
 * queue: wait until this turn ends.
 * steer: inject the note before the next model request in this turn.
 * interrupt: stop this turn, then send the message.
 */

import { readAiPref } from '../settings/agentPrefs';

export type BusySend = 'queue' | 'steer' | 'interrupt';

export function normalizeBusySend(value: unknown): BusySend {
	return value === 'steer' || value === 'interrupt' ? value : 'queue';
}

export function readBusySend(): BusySend {
	return normalizeBusySend(readAiPref<string>('busySend', 'queue'));
}

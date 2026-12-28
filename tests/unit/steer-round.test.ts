/**
 * A steer typed while the model is generating must enter the same turn.
 * Aborting that request is not a user cancel, and the next round carries the note.
 */
import {
	combineAbortSignals,
	prepareAgentRound,
	steerInterruptedRound,
} from '../../extensions/codeforge/src/agent/agentLoopHooks';
import { SteeringQueue } from '../../extensions/codeforge/src/agent/steeringQueue';

describe('steer enters the current round', () => {
	it('injects the queued note into the next model request', () => {
		const queue = new SteeringQueue();
		queue.push('steer', 'não vejo a aplicação no painel da hostinger', 's1');
		const prepared = prepareAgentRound({
			messages: [{ role: 'user', content: 'resolve os conflitos' }],
			keepReasoning: false,
			drainSteering: () => queue.drainSteering(),
			sanitize: messages => messages,
		});
		expect(prepared.messages.map(m => m.content)).toEqual([
			'resolve os conflitos',
			'não vejo a aplicação no painel da hostinger',
		]);
		expect(queue.hasSteering()).toBe(false);
	});

	it('treats a steer abort as a round restart, not a cancelled turn', () => {
		expect(
			steerInterruptedRound({ steerAborted: true, userCancelled: false, userAborted: false })
		).toBe(true);
		expect(
			steerInterruptedRound({ steerAborted: true, userCancelled: true, userAborted: false })
		).toBe(false);
		expect(
			steerInterruptedRound({ steerAborted: true, userCancelled: false, userAborted: true })
		).toBe(false);
	});

	it('aborting the steer signal leaves the turn signal running', () => {
		const turn = new AbortController();
		const steer = new AbortController();
		const combined = combineAbortSignals(turn.signal, steer.signal);
		steer.abort();
		expect(combined?.aborted).toBe(true);
		expect(turn.signal.aborted).toBe(false);
		expect(steer.signal.aborted).toBe(true);
	});
});

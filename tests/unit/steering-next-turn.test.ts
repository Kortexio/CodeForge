/**
 * A message typed during a turn is answered in the same chat.
 * Steer that missed the last model round becomes the next turn, ahead of follow-ups.
 */
import { SteeringQueue } from '../../extensions/codeforge/src/agent/steeringQueue';

describe('steering next turn', () => {
	it('does not drop a steer when the turn ends', () => {
		const q = new SteeringQueue();
		q.push('steer', 'olha o browser', 's1');
		const next = q.takeNextAfterTurn();
		expect(next?.text).toBe('olha o browser');
		expect(next?.kind).toBe('followup');
		expect(q.takeNextAfterTurn()).toBeUndefined();
	});

	it('reports a waiting steer until the round drains it', () => {
		const q = new SteeringQueue();
		expect(q.hasSteering()).toBe(false);
		q.push('steer', 'olha o painel', 's1');
		expect(q.hasSteering()).toBe(true);
		expect(q.drainSteering()).toEqual(['olha o painel']);
		expect(q.hasSteering()).toBe(false);
	});

	it('runs the missed steer before a queued follow-up', () => {
		const q = new SteeringQueue();
		q.push('followup', 'depois os testes', 'f1');
		q.push('steer', 'primeiro isto', 's1');
		expect(q.takeNextAfterTurn()?.text).toBe('primeiro isto');
		expect(q.takeNextAfterTurn()?.text).toBe('depois os testes');
	});
});

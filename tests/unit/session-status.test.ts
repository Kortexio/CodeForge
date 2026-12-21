import {
	formatStatusForPrompt,
	normalizeStatusFile,
} from '../../extensions/codeforge/src/agent/projectStatus';

describe('project status session isolation', () => {
	const file = normalizeStatusFile({
		version: 2,
		current: {
			updatedAt: '2026-09-25T00:00:00.000Z',
			source: 'model',
			objective: 'Ship the cart',
			stoppedAt: 'Cart total is implemented',
			next: 'Run the cart tests',
			blockers: '',
			files: ['src/Cart.cs'],
			outcome: 'done',
			sessionId: 'session-a',
		},
		history: [],
		digest: '',
	});

	it('does not treat another session objective as the current request', () => {
		expect(file).not.toBeNull();
		const block = formatStatusForPrompt(file!, { sessionId: 'session-b' });
		expect(block).toContain('handoff from a previous session');
		expect(block).toContain('current request is only the new user message');
		expect(block).not.toContain('Objective: Ship the cart');
	});

	it('keeps the same-session objective and treats a missing sessionId as a previous handoff', () => {
		const same = formatStatusForPrompt(file!, { sessionId: 'session-a' });
		expect(same).toContain('Objective: Ship the cart');

		const legacy = normalizeStatusFile({
			version: 2,
			current: {
				updatedAt: '2026-09-25T00:00:00.000Z',
				source: 'harness',
				objective: 'Old workspace goal',
				stoppedAt: 'Stopped before session ids',
				next: '',
				blockers: '',
				files: [],
				outcome: 'done',
			},
			history: [],
			digest: '',
		});
		const block = formatStatusForPrompt(legacy!, { sessionId: 'session-b' });
		expect(block).toContain('handoff from a previous session');
		expect(block).not.toContain('Objective: Old workspace goal');
	});

	it('still answers a status question from the saved file', () => {
		const block = formatStatusForPrompt(file!, { sessionId: 'session-b', statusQuestion: true });
		expect(block).toContain('Objective: Ship the cart');
		expect(block).toContain('Stopped at: Cart total is implemented');
	});
});

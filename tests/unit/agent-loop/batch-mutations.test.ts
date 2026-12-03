/**
 * Independent mutations may be issued together: the contract says so, and the loop runs the batch
 * in order inside one model round (one round trip instead of one per file).
 */
jest.mock('vscode', () => require('../../support/vscodeFsMock'));

import { buildToolSystemContract } from '../../../extensions/codeforge/src/agent/toolContracts';
import { reply } from './support/scriptedModel';
import { runLoop } from './support/runLoop';

describe('tool contract: batched mutations', () => {
	it('tells the model to issue independent edit/write calls in one response', () => {
		const contract = buildToolSystemContract(['read', 'edit', 'write', 'shell']);
		expect(contract).toMatch(/several independent changes/i);
		expect(contract).toMatch(/same response/i);
		expect(contract).toMatch(/in the order given/i);
	});

	it('keeps the sentence out when no mutating tool is active', () => {
		const contract = buildToolSystemContract(['read', 'search', 'list']);
		expect(contract).not.toMatch(/several independent changes/i);
	});
});

describe('agent loop: batched mutations', () => {
	it('runs write + write + edit from one assistant message in order, in one round', async () => {
		const result = await runLoop({
			files: { 'README.md': '# fixture\n' },
			task: 'Create src/a.txt and src/b.txt, then change beta to gamma in a.txt.',
			weakProfile: true,
			script: [
				reply({
					tool_calls: [
						{ name: 'write', arguments: { path: 'src/a.txt', content: 'alpha\nbeta\n' } },
						{ name: 'write', arguments: { path: 'src/b.txt', content: 'one\n' } },
						{ name: 'edit', arguments: { path: 'src/a.txt', old_string: 'beta', new_string: 'gamma' } },
					],
				}),
				reply({ content: 'Created both files and changed a.txt.' }),
			],
			maxSteps: 8,
		});
		expect(result.files.get('src/a.txt')).toBe('alpha\ngamma\n');
		expect(result.files.get('src/b.txt')).toBe('one\n');
		// Each call emits a "running" row (detail is its JSON args) and a completion row; keep the first.
		const order = result.activities
			.filter(a => a.kind === 'tool' && a.tool && ['write', 'edit'].includes(a.tool) && String(a.detail).startsWith('{'))
			.map(a => a.tool);
		expect(order.slice(0, 3)).toEqual(['write', 'write', 'edit']);
		// The second model request already carries all three tool results: one round for the batch.
		const second = JSON.stringify(result.requests[1]?.body.messages ?? []);
		expect((second.match(/"role":"tool"/g) ?? []).length).toBe(3);
	}, 60_000);
});

/**
 * One keep-going when the checklist (or a saved plan) still has open work.
 */
jest.mock('vscode', () => require('../../support/vscodeFsMock'));
jest.setTimeout(60_000);

import { writeTodos } from '../../../extensions/codeforge/src/agent/todoStore';
import { callTool, reply, type ScriptedRequestBody } from './support/scriptedModel';
import { runLoop } from './support/runLoop';

const CHECKLIST = /The checklist still has \d+ open item/;
const PLAN = /The saved plan still has \d+ open item/;

function blob(requests: { body: ScriptedRequestBody }[]): string {
	return requests.map(r => JSON.stringify(r.body.messages ?? [])).join('\n');
}

const SESSION = 'todo-keep-going';

describe('todo keep-going', () => {
	beforeEach(() => {
		writeTodos(SESSION, [], { merge: false });
	});

	it('refuses once after a write when a todo is still pending', async () => {
		const result = await runLoop({
			task: 'Ship the feature.',
			humanInLoop: true,
			weakProfile: false,
			sessionId: SESSION,
			script: [
				callTool('write', { path: 'a.js', content: 'module.exports = 1;\n' }),
				callTool('todo_write', {
					merge: false,
					todos: [
						{ id: 'h2', content: 'wire the loop', status: 'completed' },
						{ id: 'h3', content: 'character models', status: 'pending' },
					],
				}),
				reply({ content: 'Build ready. Next is H3.' }),
				reply({ content: 'blocked: stopping after the nudge' }),
			],
		});
		const text = blob(result.requests);
		expect(text).toMatch(CHECKLIST);
		expect(text).toContain('Next: [h3] character models');
		expect(text.match(new RegExp(CHECKLIST.source, 'g'))).toHaveLength(1);
	});

	it('accepts blocked: with open todos', async () => {
		const result = await runLoop({
			task: 'Ship the feature.',
			humanInLoop: true,
			weakProfile: false,
			sessionId: SESSION,
			script: [
				callTool('write', { path: 'a.js', content: 'module.exports = 1;\n' }),
				callTool('todo_write', {
					merge: false,
					todos: [{ id: 'h3', content: 'character models', status: 'pending' }],
				}),
				reply({ content: 'blocked: character models need the art pack' }),
			],
		});
		expect(blob(result.requests)).not.toMatch(CHECKLIST);
	});

	it('one refusal when a plan item and a todo are both open', async () => {
		const seed = await runLoop({
			task: 'seed',
			humanInLoop: true,
			weakProfile: false,
			script: [reply({ content: 'blocked: seed only' })],
		});
		const { createInternalPlan } = await import(
			'../../../extensions/codeforge/src/agent/internalPlans'
		);
		await createInternalPlan(seed.workspaceRoot, {
			task: 'Build the feature',
			sessionId: SESSION,
			items: [
				{ title: 'create a', paths: ['a.txt'] },
				{ title: 'create b', paths: ['b.txt'] },
			],
		});
		const result = await runLoop({
			workspaceRoot: seed.workspaceRoot,
			task: 'Go.',
			isolated: false,
			humanInLoop: true,
			weakProfile: false,
			sessionId: SESSION,
			script: [
				callTool('write', { path: 'a.txt', content: 'a\n' }),
				callTool('todo_write', {
					merge: false,
					todos: [{ id: 'h3', content: 'character models', status: 'pending' }],
				}),
				reply({ content: 'Step 1 is done.' }),
				reply({ content: 'blocked: stopping after the one nudge' }),
			],
		});
		const text = blob(result.requests);
		expect(text.match(new RegExp(PLAN.source, 'g'))).toHaveLength(1);
		expect(text).not.toMatch(CHECKLIST);
	});
});

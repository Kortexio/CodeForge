/**
 * Model call records (AgentLoopOptions.onModelCall): the benchmark reads these for firstCallMs,
 * the total of tool calls and the per-tool counts. They must describe what the model emitted,
 * not what the loop executed, and a time that was not measured must stay absent, not zero.
 */
jest.mock('vscode', () => require('../../support/vscodeFsMock'));

import type { ModelCallRecord } from '../../../extensions/codeforge/src/agent/agentLoop';
import { callTool, reply } from './support/scriptedModel';
import { runLoop } from './support/runLoop';

describe('model call records for the benchmark', () => {
	it('records a streamed text reply with a first-token time measured from the turn start', async () => {
		const calls: ModelCallRecord[] = [];
		await runLoop({
			files: { 'a.ts': 'const x = 1;\n' },
			task: 'Summarize a.ts.',
			script: [
				reply({
					content: 'The file declares one constant.',
					streamPieces: ['The file ', 'declares ', 'one constant.'],
				}),
			],
			maxSteps: 4,
			onModelCall: c => calls.push(c),
		});
		expect(calls).toHaveLength(1);
		const first = calls[0];
		expect(first.index).toBe(1);
		expect(first.toolCalls).toEqual([]);
		expect(typeof first.firstTokenMs).toBe('number');
		expect(typeof first.requestToFirstTokenMs).toBe('number');
		// The turn started before this request, so turn-relative time is never the smaller one.
		expect(first.firstTokenMs as number).toBeGreaterThanOrEqual(first.requestToFirstTokenMs as number);
	}, 60_000);

	it('lists every tool call the model emitted, with its id and name, one record per reply', async () => {
		const calls: ModelCallRecord[] = [];
		await runLoop({
			files: { 'a.ts': 'const x = 1;\n' },
			task: 'Read a.ts and summarize it.',
			script: [
				callTool('read', { path: 'a.ts' }),
				reply({ content: 'The file declares one constant.' }),
			],
			maxSteps: 6,
			onModelCall: c => calls.push(c),
		});
		expect(calls.length).toBeGreaterThanOrEqual(2);
		const firstReply = calls[0];
		expect(firstReply.toolCalls).toHaveLength(1);
		expect(firstReply.toolCalls[0].name).toBe('read');
		expect(firstReply.toolCalls[0].id).toEqual(expect.any(String));
		expect(firstReply.toolCalls[0].id.length).toBeGreaterThan(0);
	}, 60_000);

	it('counts a tool call the model emitted even when the loop refuses to run it', async () => {
		const calls: ModelCallRecord[] = [];
		await runLoop({
			files: { 'a.ts': 'const x = 1;\n' },
			task: 'Summarize a.ts.',
			script: [
				callTool('no_such_tool_for_this_turn', {}),
				reply({ content: 'Done.' }),
			],
			maxSteps: 6,
			onModelCall: c => calls.push(c),
		});
		const emitted = calls.flatMap(c => c.toolCalls.map(t => t.name));
		expect(emitted).toContain('no_such_tool_for_this_turn');
	}, 60_000);

	it('leaves firstTokenMs absent when the reply was not streamed, instead of zero', async () => {
		const calls: ModelCallRecord[] = [];
		await runLoop({
			files: { 'a.ts': 'const x = 1;\n' },
			task: 'Read a.ts and summarize it.',
			script: [
				callTool('read', { path: 'a.ts' }),
				reply({ content: 'Done.' }),
			],
			maxSteps: 6,
			onModelCall: c => calls.push(c),
		});
		// Tool-call replies are not streamed by the scripted model, so no first-token time exists.
		expect(calls[0].firstTokenMs).toBeUndefined();
		expect(calls[0].requestToFirstTokenMs).toBeUndefined();
	}, 60_000);
});

/**
 * Model call records (AgentLoopOptions.onModelCall): the benchmark reads these for firstCallMs,
 * the total of tool calls and the per-tool counts, and the prefix/cache fields of each request.
 * They must describe what the model emitted, not what the loop executed, and a time or a cache
 * count that was not measured must stay absent, not zero.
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

	it('marks the second call as a continuation of the first outbound prefix', async () => {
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
		expect(calls[0].prefixEqualsPrevious).toBeUndefined();
		expect(calls[0].prefixDigest).toEqual(expect.any(String));
		expect(calls[0].prefixDigest?.length).toBe(64);
		expect(calls[1].prefixRun).toBe(calls[0].prefixRun);
		expect(calls[1].prefixEqualsPrevious).toBe(true);
		expect(calls[1].prefixMessageCount as number).toBeGreaterThan(calls[0].prefixMessageCount as number);
		expect(calls[1].prefixDigest).not.toBe(calls[0].prefixDigest);
	}, 60_000);

	it('records cached tokens from the server and leaves them absent when the server is silent', async () => {
		const hit: ModelCallRecord[] = [];
		await runLoop({
			files: { 'a.ts': 'const x = 1;\n' },
			task: 'Read a.ts and summarize it.',
			script: [
				() => ({
					content: '',
					tool_calls: [{ name: 'read', arguments: { path: 'a.ts' } }],
					prompt_tokens: 120,
					cached_tokens: 0,
				}),
				() => ({
					content: 'The file declares one constant.',
					prompt_tokens: 180,
					cached_tokens: 110,
				}),
			],
			maxSteps: 6,
			onModelCall: c => hit.push(c),
		});
		expect(hit.length).toBeGreaterThanOrEqual(2);
		expect(hit[0].cacheKnown).toBe(true);
		expect(hit[0].cachedTokens).toBe(0);
		expect(hit[0].promptTokens).toBe(120);
		expect(hit[1].cacheKnown).toBe(true);
		expect(hit[1].cachedTokens).toBe(110);
		expect(hit[1].promptTokens).toBe(180);

		const silent: ModelCallRecord[] = [];
		await runLoop({
			files: { 'a.ts': 'const x = 1;\n' },
			task: 'Read a.ts and summarize it.',
			script: [
				callTool('read', { path: 'a.ts' }),
				reply({ content: 'The file declares one constant.' }),
			],
			maxSteps: 6,
			onModelCall: c => silent.push(c),
		});
		expect(silent.length).toBeGreaterThanOrEqual(2);
		expect(silent[1].cacheKnown).toBe(false);
		expect(silent[1].cachedTokens).toBeUndefined();
	}, 60_000);
});

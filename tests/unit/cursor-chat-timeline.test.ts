/**
 * Cursor chat restore: a tool-round assistant message stays between the tool cards.
 */
jest.mock('vscode', () => require('../support/vscodeFsMock'));

import { visibleToolRoundText } from '../../extensions/codeforge/src/agent/llmThinking';
import { timelineFromSession } from '../../extensions/codeforge/src/views/chatView';
import type { ChatSession } from '../../extensions/codeforge/src/sessions/sessionStore';

describe('Cursor chat timeline', () => {
	it('keeps tool-round content as a user message and leaves thought separate', () => {
		const round = visibleToolRoundText({
			content: 'Baseline is green. Next I will run the tests.',
			thought: 'Need the test counts.',
			hasToolCalls: true,
		});
		expect(round.content).toContain('Baseline is green');
		expect(round.thought).toBe('Need the test counts.');
	});

	it('restores the tool-round message between the command cards', () => {
		const session = {
			toolTraces: [
				{
					id: 'c1',
					name: 'shell',
					arguments: { command: 'npm test' },
					output: 'ok\n',
					success: true,
					durationMs: 10,
					timestamp: '2026-12-21T00:00:00.000Z',
					turn: 0,
				},
				{
					id: 'c2',
					name: 'read',
					arguments: { path: 'src/a.ts' },
					output: 'export {}',
					success: true,
					durationMs: 4,
					timestamp: '2026-12-21T00:00:01.000Z',
					turn: 0,
				},
			],
			toolProtocol: [
				{
					turn: 0,
					role: 'assistant',
					content: 'I will run the tests.',
					toolCalls: [{ id: 'c1', type: 'function', function: { name: 'shell', arguments: '{}' } }],
				},
				{ turn: 0, role: 'tool', content: 'ok', toolCallId: 'c1', name: 'shell' },
				{
					turn: 0,
					role: 'assistant',
					content: 'Tests passed. Reading the file.',
					toolCalls: [{ id: 'c2', type: 'function', function: { name: 'read', arguments: '{}' } }],
				},
				{ turn: 0, role: 'tool', content: 'export {}', toolCallId: 'c2', name: 'read' },
			],
		} as unknown as ChatSession;

		const timeline = timelineFromSession(session, 0);
		expect(timeline.map(item => item.kind)).toEqual(['prose', 'tool', 'prose', 'tool']);
		expect(timeline[0].detail).toContain('I will run the tests.');
		expect(timeline[1].label).toBe('Ran command');
		expect(timeline[1].description).toBeUndefined();
		expect(timeline[1].target).toBe('npm test');
		expect(timeline[2].detail).toContain('Tests passed');
		expect(timeline[3].tool).toBe('read');
	});
});

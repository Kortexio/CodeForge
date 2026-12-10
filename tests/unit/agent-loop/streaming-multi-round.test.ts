/**
 * Cursor / Claude Focus: tool-round planning is not concatenated into the next stream.
 * The bubble shows the current answer round only.
 */
jest.mock('vscode', () => require('../../support/vscodeFsMock'));

import type { ScriptedStep } from './support/scriptedModel';
import { runLoop } from './support/runLoop';

describe('agent streaming across tool rounds', () => {
	const router: ScriptedStep = body => {
		const hasToolResult = (body.messages ?? []).some(
			m => (m as { role?: string })?.role === 'tool'
		);
		return hasToolResult
			? { content: 'It declares x.', streamPieces: ['It ', 'declares x.'] }
			: {
					content: 'Reading the file first.',
					reasoning_content: 'Open a.ts before summarizing.',
					tool_calls: [{ name: 'read', arguments: { path: 'a.ts' } }],
				};
	};

	it('does not concatenate tool-round planning into the streamed answer', async () => {
		const result = await runLoop({
			files: { 'a.ts': 'const x = 1;\n' },
			task: 'Read a.ts and summarize.',
			script: [
				// Router: first call plans + reads, any later call (tool result present) summarizes.
				router,
				router,
				router,
			],
			maxSteps: 6,
			weakProfile: false,
			humanInLoop: true,
		});
		const answer = result.streamed.filter(t => t.includes('It declares x.'));
		expect(answer.length).toBeGreaterThan(0);
		expect(answer.some(t => t.includes('Reading the file first.') && t.includes('It declares x.'))).toBe(
			false
		);
	}, 60_000);
});

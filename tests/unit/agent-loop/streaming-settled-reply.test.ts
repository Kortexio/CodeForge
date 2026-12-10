/**
 * Settled bubble is the last answer (Cursor / Claude Focus), not concatenated tool-round CoT.
 */
jest.mock('vscode', () => require('../../support/vscodeFsMock'));

import type { ScriptedStep } from './support/scriptedModel';
import { runLoop } from './support/runLoop';

describe('settled reply is the last answer', () => {
	const router: ScriptedStep = body => {
		const hasToolResult = (body.messages ?? []).some(
			m => (m as { role?: string })?.role === 'tool'
		);
		return hasToolResult
			? { content: 'It declares x.' }
			: {
					content: 'Reading the file first.',
					reasoning_content: 'Open a.ts before summarizing.',
					tool_calls: [{ name: 'read', arguments: { path: 'a.ts' } }],
				};
	};

	it('settles on the final summary only', async () => {
		const result = await runLoop({
			files: { 'a.ts': 'const x = 1;\n' },
			task: 'Read a.ts and summarize.',
			script: [router, router, router],
			maxSteps: 6,
			weakProfile: false,
			humanInLoop: true,
		});
		expect(result.reply).toContain('It declares x.');
		expect(result.reply).not.toContain('Reading the file first.');
	}, 60_000);
});

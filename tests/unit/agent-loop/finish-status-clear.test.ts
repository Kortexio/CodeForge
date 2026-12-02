/**
 * After Explore finishes with prose, onStatus must be cleared — no leftover
 * "Thinking… (step N/…)" that keeps the UI looking stuck.
 */
jest.mock('vscode', () => require('../../support/vscodeFsMock'));

import { callTool, reply } from './support/scriptedModel';
import { runLoop } from './support/runLoop';

describe('finish clears live status', () => {
	it('explore prose finish ends with empty onStatus (not Thinking…)', async () => {
		const statuses: string[] = [];
		const result = await runLoop({
			files: {
				'extensions/codeforge/src/agent/oracle.ts':
					'export function commandNotFound(): boolean { return false; }\n',
			},
			task: 'Where is commandNotFound? Reply with the path only.',
			exploreOnly: true,
			script: [
				callTool('search', { pattern: 'commandNotFound' }),
				reply({ content: 'extensions/codeforge/src/agent/oracle.ts' }),
			],
			maxSteps: 8,
			onStatusCapture: text => {
				statuses.push(text);
			},
		});

		expect(result.reply).toContain('oracle.ts');
		expect(statuses.some(s => /Thinking/i.test(s))).toBe(true);
		expect(statuses[statuses.length - 1]).toBe('');
		const lastThinkingIdx = statuses.reduce(
			(acc, s, i) => (/Thinking/i.test(s) ? i : acc),
			-1
		);
		expect(lastThinkingIdx).toBeGreaterThanOrEqual(0);
		expect(lastThinkingIdx).toBeLessThan(statuses.length - 1);
	}, 60_000);
});

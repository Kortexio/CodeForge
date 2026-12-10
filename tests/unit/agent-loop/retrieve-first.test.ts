/**
 * Weak Agent: search before the first retrieve is refused; Explore chip stays free.
 */
jest.mock('vscode', () => require('../../support/vscodeFsMock'));

import { callTool, reply } from './support/scriptedModel';
import { runLoop } from './support/runLoop';

function messagesText(body: { messages?: unknown }): string {
	return JSON.stringify(body.messages ?? []);
}

describe('retrieve-first (weak Agent)', () => {
	it('refuses search until retrieve has run, then accepts the path answer', async () => {
		const result = await runLoop({
			files: {
				'extensions/codeforge/src/agent/oracle.ts':
					'export function commandNotFound(shellOutput: string): boolean {\n\treturn false;\n}\n',
			},
			task: 'Where is commandNotFound? Reply with the path only.',
			weakProfile: true,
			exploreOnly: false,
			humanInLoop: true,
			script: [
				callTool('search', { pattern: 'commandNotFound' }),
				callTool('retrieve', { query: 'commandNotFound' }),
				reply({ content: 'extensions/codeforge/src/agent/oracle.ts' }),
			],
			maxSteps: 10,
		});
		expect(result.reply).toContain('oracle.ts');
		const text = result.requests.map(r => messagesText(r.body)).join('\n');
		expect(text).toMatch(/call retrieve first/i);
		expect(text).toMatch(/"name":"retrieve"/);
	}, 60_000);

	it('Explore mode may search first without retrieve-first refusal', async () => {
		const result = await runLoop({
			files: {
				'extensions/codeforge/src/agent/oracle.ts':
					'export function commandNotFound(shellOutput: string): boolean {\n\treturn false;\n}\n',
			},
			task: 'Where is commandNotFound? Reply with the path only.',
			weakProfile: true,
			exploreOnly: true,
			script: [
				callTool('search', { pattern: 'commandNotFound' }),
				reply({ content: 'extensions/codeforge/src/agent/oracle.ts' }),
			],
			maxSteps: 8,
		});
		expect(result.reply).toContain('oracle.ts');
		const text = result.requests.map(r => messagesText(r.body)).join('\n');
		expect(text).not.toMatch(/call retrieve first/i);
	}, 60_000);
});

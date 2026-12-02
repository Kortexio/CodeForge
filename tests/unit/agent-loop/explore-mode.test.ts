/**
 * Explore mode: prose finish after search is accepted — no DIAG_ONLY / effectful demand.
 */
jest.mock('vscode', () => require('../../support/vscodeFsMock'));

import { callTool, reply } from './support/scriptedModel';
import { runLoop } from './support/runLoop';
import { DIAG_ONLY_FINISH_NOTE } from '../../../extensions/codeforge/src/agent/nudges';

function messagesText(body: { messages?: unknown }): string {
	return JSON.stringify(body.messages ?? []);
}

describe('explore mode', () => {
	it('accepts a path answer after search without DIAG_ONLY or effectful tools', async () => {
		const result = await runLoop({
			files: {
				'extensions/codeforge/src/agent/oracle.ts':
					'export function commandNotFound(shellOutput: string): boolean {\n\treturn false;\n}\n',
			},
			task: 'Where is commandNotFound? Reply with the path only.',
			exploreOnly: true,
			script: [
				callTool('search', { pattern: 'commandNotFound' }),
				reply({ content: 'extensions/codeforge/src/agent/oracle.ts' }),
			],
			maxSteps: 8,
		});
		expect(result.reply).toContain('oracle.ts');
		const text = result.requests.map(r => messagesText(r.body)).join('\n');
		expect(text).not.toContain(DIAG_ONLY_FINISH_NOTE.slice(0, 40));
		expect(text).not.toMatch(/need effectful tool/i);
		expect(text).toMatch(/EXPLORE MODE/);
	}, 60_000);

	it('A1 explore: answers program-not-found path and refuses shell over-run', async () => {
		const oracleSrc = [
			"export function enrichShellFailure(out: string): { kind?: string } {",
			"  if (/reconhecido como um comando/.test(out) || /\\uFFFD/.test(out))",
			"    return { kind: 'command_not_found' };",
			'  return {};',
			'}',
		].join('\n');
		const result = await runLoop({
			files: {
				'extensions/codeforge/src/agent/oracle.ts': oracleSrc,
			},
			task:
				'find program-not-found classifier for pt-BR/U+FFFD; answer path + stem + kind:; count tool calls; no edits.',
			exploreOnly: true,
			script: [
				callTool('search', { pattern: 'command_not_found' }),
				callTool('read', { path: 'extensions/codeforge/src/agent/oracle.ts' }),
				callTool('shell', { command: 'npm test' }),
				reply({
					content:
						'path: extensions/codeforge/src/agent/oracle.ts\n' +
						'stem: reconhecido como um comando\n' +
						'kind: command_not_found\n' +
						'tool calls: 2 (shell refused)',
				}),
			],
			maxSteps: 10,
		});
		expect(result.reply).toContain('oracle.ts');
		expect(result.reply).toMatch(/command_not_found/);
		expect(result.reply).toMatch(/reconhecido como um comando/);
		const text = result.requests.map(r => messagesText(r.body)).join('\n');
		// Explore toolset omits shell, or the execute gate blocks it — never runs npm test.
		expect(text).toMatch(
			/no tool named shell|not available in Explore mode|blocked \(explore mode\)/i
		);
		expect(text).not.toMatch(/"command"\s*:\s*"npm test"[\s\S]{0,200}exit code/i);
		expect(text).not.toContain(DIAG_ONLY_FINISH_NOTE.slice(0, 40));
		expect(text).not.toMatch(/need effectful tool/i);
	}, 60_000);
});

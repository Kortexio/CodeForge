/**
 * The spec edge-case note hands the model a harness-owned scratch directory. A probe written there
 * needs no approval even when writes outside the workspace are denied, other temp paths stay
 * denied, and the harness removes the directory when the run ends.
 */
jest.mock('vscode', () => require('../../support/vscodeFsMock'));

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { liveScratchDirsForTests } from '../../../extensions/codeforge/src/bridge/scratchDir';
import { callTool, reply, type ScriptedStep } from './support/scriptedModel';
import { runLoop } from './support/runLoop';

function lastText(body: { messages?: unknown[] }): string {
	const last = (body.messages ?? []).at(-1) as { content?: unknown } | undefined;
	return typeof last?.content === 'string' ? last.content : '';
}

const DENY_OUTSIDE = {
	'codeforge.ai.fullAgentFreedom': false,
	'codeforge.ai.outsideWorkspaceWrites': 'deny',
};

describe('scratch probe during the spec edge-case check', () => {
	it('writes the probe into the scratch directory with outside writes denied, then removes it', async () => {
		let scratch = '';
		const writeProbe: ScriptedStep = body => {
			const note = lastText(body);
			const m = /use the scratch directory (.+?): it is outside the workspace/.exec(note);
			scratch = m?.[1] ?? '';
			return {
				content: '',
				tool_calls: [
					{ name: 'write', arguments: { path: path.join(scratch || os.tmpdir(), 'probe.js'), content: 'console.log(2);\n' } },
				],
			};
		};
		const result = await runLoop({
			files: {
				'docs/spec.md': '# Spec\nsrc/a.js exports 2.\n',
				'src/a.js': 'module.exports = 1;\n',
				'.CodeForge/oracle.json': '{"command":"node -e 0"}',
			},
			task: 'Change src/a.js to export 2 as the spec says.',
			config: DENY_OUTSIDE,
			script: [
				callTool('read', { path: 'docs/spec.md' }),
				callTool('read', { path: 'src/a.js' }),
				callTool('edit', { path: 'src/a.js', old_string: 'module.exports = 1;', new_string: 'module.exports = 2;' }),
				reply({ content: 'src/a.js now exports 2.' }),
				writeProbe,
				reply({ content: 'Boundary checked: src/a.js exports 2.' }),
			],
			maxSteps: 14,
		});
		expect(result.activities.some(a => a.label === 'Spec edge-case check')).toBe(true);
		expect(scratch).not.toBe('');
		expect(path.resolve(scratch).startsWith(path.resolve(os.tmpdir()))).toBe(true);
		const toolResults = result.requests.map(r => JSON.stringify(r.body.messages ?? [])).join('\n');
		expect(toolResults).toContain('probe.js');
		expect(toolResults).not.toMatch(/Outside workspace writes are denied/);
		expect(toolResults).not.toMatch(/Not written: during the spec edge-case check/);
		// Nothing was added to the workspace and the harness cleaned up.
		expect(result.files.has('probe.js')).toBe(false);
		expect(fs.existsSync(scratch)).toBe(false);
		expect(liveScratchDirsForTests()).toEqual([]);
	}, 90_000);

	it('keeps denying a write to any other path outside the workspace', async () => {
		const elsewhere = path.join(os.tmpdir(), 'cf-not-scratch', 'probe.js');
		const result = await runLoop({
			files: { 'README.md': '# fixture\n' },
			task: 'Write a script to the temp dir.',
			config: DENY_OUTSIDE,
			script: [
				callTool('write', { path: elsewhere, content: 'console.log(1);\n' }),
				reply({ content: 'Could not write it.' }),
			],
			maxSteps: 6,
		});
		const text = result.requests.map(r => JSON.stringify(r.body.messages ?? [])).join('\n');
		expect(text).toMatch(/Outside workspace writes are denied/);
		expect(fs.existsSync(elsewhere)).toBe(false);
	}, 60_000);
});

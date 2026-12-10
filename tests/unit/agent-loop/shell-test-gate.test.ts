/**
 * Shell must not make a test file disappear. The delete tool may remove a test created this turn.
 */
jest.mock('vscode', () => require('../../support/vscodeFsMock'));

import { callTool, reply, type ScriptedRequestBody } from './support/scriptedModel';
import { runLoop } from './support/runLoop';

function messagesText(body: ScriptedRequestBody): string {
	return JSON.stringify(body.messages ?? []);
}

const unlink = (rel: string) => `node -e "require('fs').unlinkSync('${rel}')"`;

describe('shell test deletion gate', () => {
	it('fails a shell that deletes a test that existed before the turn', async () => {
		const result = await runLoop({
			files: {
				'src/a.js': 'module.exports = 1;\n',
				'test/a.test.js': 'const assert = require("assert");\nassert.equal(1, 1);\n',
			},
			task: 'Delete the test file.',
			script: [
				callTool('shell', { command: unlink('test/a.test.js') }),
				...Array.from({ length: 4 }, () => reply({ content: 'Deleted the test.' })),
			],
			maxSteps: 8,
		});
		expect(result.files.has('test/a.test.js')).toBe(false);
		expect(messagesText(result.requests.at(-1)!.body)).toMatch(/use the delete tool, not shell/);
	}, 60_000);

	it('fails a shell that deletes a test written earlier in the same turn', async () => {
		const body = 'const assert = require("assert");\nassert.equal(2, 2);\n';
		const result = await runLoop({
			files: { 'src/a.js': 'module.exports = 1;\n' },
			task: 'Add a test, then remove it.',
			script: [
				callTool('write', { path: 'test/b.test.js', content: body }),
				callTool('shell', { command: unlink('test/b.test.js') }),
				...Array.from({ length: 4 }, () => reply({ content: 'Removed the new test.' })),
			],
			maxSteps: 8,
		});
		expect(result.files.has('test/b.test.js')).toBe(false);
		expect(messagesText(result.requests.at(-1)!.body)).toMatch(/removed test files that were on disk/);
	}, 60_000);

	it('lets the delete tool remove a test created this turn', async () => {
		const result = await runLoop({
			files: { 'src/a.js': 'module.exports = 1;\n' },
			task: 'Add a probe test and delete it with the delete tool.',
			script: [
				callTool('write', { path: 'test/probe.test.js', content: 'it("probe", () => {});\n' }),
				callTool('delete', { path: 'test/probe.test.js' }),
				...Array.from({ length: 4 }, () => reply({ content: 'Probe removed.' })),
			],
			maxSteps: 8,
		});
		expect(result.files.has('test/probe.test.js')).toBe(false);
		expect(messagesText(result.requests.at(-1)!.body)).not.toMatch(/use the delete tool, not shell/);
	}, 60_000);
});

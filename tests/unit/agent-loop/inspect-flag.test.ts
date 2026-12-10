/**
 * The agent shell does not start a process that waits for a debugger.
 */
jest.mock('vscode', () => require('../../support/vscodeFsMock'));

import { callTool, reply, type ScriptedRequestBody } from './support/scriptedModel';
import { runLoop } from './support/runLoop';

function blob(requests: { body: ScriptedRequestBody }[]): string {
	return requests.map(r => JSON.stringify(r.body.messages ?? [])).join('\n');
}

describe('inspect flag refusal', () => {
	it('does not run a shell command that passes --inspect-brk', async () => {
		const result = await runLoop({
			task: 'Run the check.',
			script: [
				callTool('shell', { command: 'node --inspect-brk -e "console.log(1)"' }),
				reply({ content: 'blocked: debugger flag' }),
			],
			maxSteps: 4,
		});
		expect(blob(result.requests)).toMatch(/Not run: --inspect and --inspect-brk/);
		expect(blob(result.requests)).toMatch(/no debugger/);
	}, 60_000);
});

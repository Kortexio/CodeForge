/**
 * A recorded oracle `none` is stale once the workspace has build markers.
 * The finish note must not repeat the old reason; an empty workspace still may.
 */
jest.mock('vscode', () => require('../../support/vscodeFsMock'));

import * as fs from 'fs';
import { transcriptPath } from '../../../extensions/codeforge/src/agent/transcriptLog';

import { callTool, reply, type ScriptedRequestBody } from './support/scriptedModel';
import { runLoop } from './support/runLoop';

function blob(requests: { body: ScriptedRequestBody }[]): string {
	return requests.map(r => JSON.stringify(r.body.messages ?? [])).join('\n');
}

describe('stale oracle none', () => {
	it('does not finish with the old none reason when package.json exists', async () => {
		const result = await runLoop({
			files: {
				'.CodeForge/oracle.json': JSON.stringify({
					none: 'clone/ has not been created',
				}),
				'package.json': JSON.stringify({ scripts: { test: 'node --test' } }),
				'src/a.js': 'module.exports = 1;\n',
			},
			task: 'Export 2 from src/a.js.',
			humanInLoop: true,
			script: [
				callTool('read', { path: 'src/a.js' }),
				callTool('edit', {
					path: 'src/a.js',
					old_string: 'module.exports = 1;',
					new_string: 'module.exports = 2;',
				}),
				callTool('submit_and_exit', {
					summary: 'src/a.js now exports 2.',
					verified: true,
				}),
				...Array.from({ length: 4 }, () =>
					reply({ content: 'src/a.js now exports 2.' })
				),
			],
			maxSteps: 10,
		});
		const text = blob(result.requests) + result.reply;
		expect(text).toMatch(/record is stale/i);
		expect(text).not.toMatch(/clone\/ has not been created/);
		expect(text).not.toMatch(/no automated verification/);
	}, 60_000);

	it('keeps the none finish note when the workspace has no build marker', async () => {
		const result = await runLoop({
			files: {
				'.CodeForge/oracle.json': JSON.stringify({ none: 'no build here' }),
				'notes.md': 'plan\n',
			},
			task: 'Add a line to notes.md.',
			sessionId: 'none-note',
			humanInLoop: true,
			script: [
				callTool('read', { path: 'notes.md' }),
				callTool('edit', { path: 'notes.md', old_string: 'plan', new_string: 'plan\ndone' }),
				callTool('submit_and_exit', {
					summary: 'Updated notes.md.',
					verified: true,
				}),
			],
			maxSteps: 8,
		});
		expect(result.reply).toBe('Updated notes.md.');
		const prevHome = process.env.CODEFORGE_HOME;
		process.env.CODEFORGE_HOME = result.codeforgeHome;
		try {
			const log = fs.readFileSync(transcriptPath(result.workspaceRoot, 'none-note'), 'utf8');
			expect(log).toMatch(/no automated verification \(no build here\)/);
		} finally {
			if (prevHome === undefined) delete process.env.CODEFORGE_HOME;
			else process.env.CODEFORGE_HOME = prevHome;
		}
	}, 60_000);
});

/**
 * update_status must not store a path the turn did not touch and that is not in the workspace.
 */
jest.mock('vscode', () => require('../../support/vscodeFsMock'));

import { loadProjectStatus } from '../../../extensions/codeforge/src/agent/projectStatus';
import { callTool, reply } from './support/scriptedModel';
import { runLoop } from './support/runLoop';

describe('update_status files through the loop', () => {
	it('stores the file this turn read and drops a path that does not exist', async () => {
		const result = await runLoop({
			files: { 'docs/ide-readiness.md': '# doc\n' },
			task: 'Summarize docs/ide-readiness.md.',
			script: [
				callTool('read', { path: 'docs/ide-readiness.md' }),
				callTool('update_status', {
					objective: 'Summarize the doc',
					stoppedAt: 'Read the doc',
					next: 'Stop here.',
					files: ['docs/ide-readiness.md', 'src/agent/turnRunner.ts'],
				}),
				reply({ content: 'The doc is one heading.' }),
			],
			maxSteps: 6,
		});
		const stored = await loadProjectStatus(result.workspaceRoot);
		expect(stored?.current.stoppedAt).toBe('Read the doc');
		expect(stored?.current.files).toEqual(['docs/ide-readiness.md']);
		const status = result.activities.map(a => `${a.label ?? ''} ${a.detail ?? ''}`).join('\n');
		expect(status).toContain('turnRunner.ts');
	}, 60_000);
});

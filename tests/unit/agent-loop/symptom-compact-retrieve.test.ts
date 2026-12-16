/**
 * Hard-compact packet retrieve must prefer lastToolSymptom over the raw task.
 */
jest.mock('vscode', () => require('../../support/vscodeFsMock'));

import * as workspaceIndex from '../../../extensions/codeforge/src/intelligence/workspaceIndex';
import { callTool, reply } from './support/scriptedModel';
import { runLoop } from './support/runLoop';

describe('symptom retrieve on hard compact', () => {
	afterEach(() => {
		jest.restoreAllMocks();
	});

	it('compactWithLlm retrieveSnippets uses kind: command_not_found, not the task', async () => {
		const task = 'Run the missing tool and report what failed';
		const queries: string[] = [];
		jest.spyOn(workspaceIndex, 'retrieveSnippets').mockImplementation(async (query: string) => {
			queries.push(String(query ?? ''));
			return [];
		});

		// Inflate history so tokEst clears hard-compact (~1843 @ numCtx 2048), not only soft.
		const history = Array.from({ length: 12 }, (_, i) => ({
			role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
			content: `pad-${i} ${'block '.repeat(80)}`,
		}));

		const result = await runLoop({
			files: {
				'README.md': '# fixture\n',
			},
			task,
			history,
			numCtx: 2048,
			weakProfile: true,
			// Hard-compact LLM may consume a scripted step before the shell tool round.
			script: [
				reply({ content: '## Checkpoint\nTools so far: none.' }),
				callTool('shell', { command: 'cf-nosuch-cmd-zz99' }),
				reply({ content: '## Checkpoint\nShell failed with command_not_found.' }),
				reply({ content: 'kind: command_not_found — program was not found.' }),
				reply({ content: 'kind: command_not_found — done.' }),
				reply({ content: 'kind: command_not_found — wrap.' }),
			],
			maxSteps: 10,
		});

		const symptomQueries = queries.filter(q => /kind:\s*command_not_found/i.test(q));
		expect(symptomQueries.length).toBeGreaterThan(0);
		expect(symptomQueries.every(q => !q.includes(task))).toBe(true);
		expect(
			result.activities.some(a => /Hard compact|Mid compact|Compacting/i.test(String(a.label || '')))
		).toBe(true);
	}, 90_000);
});

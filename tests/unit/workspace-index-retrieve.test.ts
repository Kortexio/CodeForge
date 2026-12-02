/**
 * Index trust: symptom query finds path; hybrid claim requires embeddings.
 */
jest.mock('vscode', () => require('../support/vscodeFsMock'));

import {
	getIndexedCount,
	hasSemanticEmbeddings,
	resetWorkspaceIndexForTests,
	retrieveSnippets,
	seedChunksForTests,
} from '../../extensions/codeforge/src/intelligence/workspaceIndex';

describe('workspace index retrieve', () => {
	beforeEach(() => {
		resetWorkspaceIndexForTests();
	});

	it('indexes a symptom fixture and retrieveSnippets returns that path', async () => {
		seedChunksForTests([
			{
				path: 'extensions/codeforge/src/agent/oracle.ts',
				startLine: 104,
				endLine: 119,
				header: 'commandNotFound',
				text: 'export function commandNotFound(shellOutput: string): boolean {\n  return /reconhecido/.test(shellOutput);\n}',
				symbol: 'commandNotFound',
			},
		]);
		expect(getIndexedCount()).toBeGreaterThan(0);
		const hits = await retrieveSnippets('commandNotFound', 6);
		expect(hits.some(h => h.path.includes('oracle.ts'))).toBe(true);
	});

	it('reports no semantic embeddings when vectorDim is 0 (packet must say lexical-only)', () => {
		seedChunksForTests([
			{
				path: 'a.ts',
				startLine: 1,
				endLine: 2,
				header: 'a',
				text: 'const a = 1;',
			},
		]);
		expect(hasSemanticEmbeddings()).toBe(false);
		const retrieveMode = hasSemanticEmbeddings()
			? 'hybrid lexical+semantic'
			: 'lexical-only (embeddings not ready)';
		expect(retrieveMode).toBe('lexical-only (embeddings not ready)');
		expect(retrieveMode).not.toMatch(/hybrid/);
	});
});

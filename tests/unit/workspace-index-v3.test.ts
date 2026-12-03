/**
 * Index v3 startup: the editor source tree and build output are not indexed, the legacy v2
 * index.json is never read, and the first build does not ask the language server for symbols.
 */
jest.mock('vscode', () => require('../support/vscodeFsMock'));
jest.mock('../../extensions/codeforge/src/intelligence/lspBridge', () => ({
	documentSymbolRanges: jest.fn(async () => []),
}));

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
	ensureWorkspaceIndex,
	getIndexedCount,
	isExcludedFromIndex,
	resetWorkspaceIndexForTests,
	retrieveSnippets,
} from '../../extensions/codeforge/src/intelligence/workspaceIndex';
import { documentSymbolRanges } from '../../extensions/codeforge/src/intelligence/lspBridge';
import { codeIndexDir } from '../../extensions/codeforge/src/storage/paths';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const vscodeMock = require('../support/vscodeFsMock');

const lspMock = documentSymbolRanges as jest.Mock;

describe('isExcludedFromIndex', () => {
	it('drops the editor tree only when the workspace holds it', () => {
		expect(isExcludedFromIndex('vscode/src/vs/workbench/x.ts', true)).toBe(true);
		expect(isExcludedFromIndex('vscode/src/vs/workbench/x.ts', false)).toBe(false);
	});

	it('always drops build output and CodeForge state', () => {
		expect(isExcludedFromIndex('VSCode-win32-x64/resources/app/x.js', false)).toBe(true);
		expect(isExcludedFromIndex('src/.CodeForge/oracle.json', false)).toBe(true);
		expect(isExcludedFromIndex('src/app.ts', false)).toBe(false);
	});
});

describe('workspace index v3 startup', () => {
	let ws: string;
	let home: string;
	let previousHome: string | undefined;

	beforeEach(() => {
		previousHome = process.env.CODEFORGE_HOME;
		home = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-index-v3-home-'));
		ws = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-index-v3-ws-'));
		process.env.CODEFORGE_HOME = home;
		fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
		fs.mkdirSync(path.join(ws, 'vscode', 'src'), { recursive: true });
		fs.mkdirSync(path.join(ws, 'VSCode-win32-x64'), { recursive: true });
		fs.writeFileSync(path.join(ws, 'src', 'app.ts'), 'export const APP_SENTINEL = 1;\n');
		fs.writeFileSync(path.join(ws, 'vscode', 'product.json'), '{}');
		fs.writeFileSync(path.join(ws, 'vscode', 'src', 'editor.ts'), 'export const EDITOR_SENTINEL = 2;\n');
		fs.writeFileSync(path.join(ws, 'VSCode-win32-x64', 'out.js'), 'const BUILD_SENTINEL = 3;\n');
		vscodeMock.__setWorkspace(ws);
		resetWorkspaceIndexForTests();
		lspMock.mockClear();
	});

	afterEach(() => {
		resetWorkspaceIndexForTests();
		if (previousHome === undefined) delete process.env.CODEFORGE_HOME;
		else process.env.CODEFORGE_HOME = previousHome;
		fs.rmSync(ws, { recursive: true, force: true });
		fs.rmSync(home, { recursive: true, force: true });
	});

	it('does not index the editor tree or the build output', async () => {
		await ensureWorkspaceIndex();
		expect(getIndexedCount()).toBe(1);
		expect(await retrieveSnippets('EDITOR_SENTINEL', 4, { rerank: false })).toEqual([]);
		expect(await retrieveSnippets('BUILD_SENTINEL', 4, { rerank: false })).toEqual([]);
		const hits = await retrieveSnippets('APP_SENTINEL', 4, { rerank: false });
		expect(hits.some(h => h.path.replace(/\\/g, '/').endsWith('src/app.ts'))).toBe(true);
	});

	it('does not ask the language server for symbols during the build', async () => {
		await ensureWorkspaceIndex();
		expect(lspMock).not.toHaveBeenCalled();
	});

	it('never reads a legacy v2 index.json and removes it after the v3 write', async () => {
		const dir = codeIndexDir(ws);
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(
			path.join(dir, 'index.json'),
			JSON.stringify({
				workspace: ws,
				updatedAt: '2020-01-01T00:00:00.000Z',
				version: 2,
				entries: [{ path: 'src/legacy.ts', hash: 'x', mtimeMs: 0, size: 1 }],
				chunks: [
					{ path: 'src/legacy.ts', startLine: 1, endLine: 1, header: 'legacy', text: 'LEGACY_SENTINEL', vecOffset: -1, dim: 0 },
				],
				vectorDim: 0,
				vectorCount: 0,
			})
		);
		await ensureWorkspaceIndex();
		expect(await retrieveSnippets('LEGACY_SENTINEL', 4, { rerank: false })).toEqual([]);
		expect(fs.existsSync(path.join(dir, 'index.json'))).toBe(false);
		expect(fs.existsSync(path.join(dir, 'index.v3.json'))).toBe(true);
	});
});

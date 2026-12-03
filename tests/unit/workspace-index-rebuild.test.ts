/**
 * The lexical index must survive a rebuild on an unchanged workspace.
 * Before the fix, a build with no embeddings dropped every chunk when no file hash had changed,
 * so retrieve answered "No snippets" while the badge still counted the indexed files.
 */
jest.mock('vscode', () => require('../support/vscodeFsMock'));

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
	ensureWorkspaceIndex,
	getChunkCount,
	getIndexedCount,
	resetWorkspaceIndexForTests,
	retrieveSnippets,
} from '../../extensions/codeforge/src/intelligence/workspaceIndex';
import { codeIndexDir } from '../../extensions/codeforge/src/storage/paths';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const vscodeMock = require('../support/vscodeFsMock');

const PRICING = [
	'# Pricing rules',
	'',
	...Array.from({ length: 24 }, (_, i) => `Order rule ${i + 1}: totals are rounded to two decimals.`),
	'',
	'## Coupons',
	'',
	'`applyCoupon(cart, code, now = new Date())` returns the coupon discount amount for a cart.',
	'An expired coupon throws EXPIRED_COUPON and an unknown code throws INVALID_COUPON.',
	'',
].join('\n');

const QUERY = 'applyCoupon coupon expired invalid test';

describe('workspace index rebuild', () => {
	let ws: string;
	let home: string;
	let previousHome: string | undefined;

	beforeEach(() => {
		previousHome = process.env.CODEFORGE_HOME;
		home = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-index-home-'));
		ws = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-index-ws-'));
		process.env.CODEFORGE_HOME = home;
		fs.mkdirSync(path.join(ws, 'docs'), { recursive: true });
		fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
		fs.writeFileSync(path.join(ws, 'docs', 'pricing.md'), PRICING);
		fs.writeFileSync(path.join(ws, 'src', 'coupons.js'), "'use strict';\nmodule.exports = { loadCoupons() { return []; } };\n");
		vscodeMock.__setWorkspace(ws);
		resetWorkspaceIndexForTests();
	});

	afterEach(() => {
		resetWorkspaceIndexForTests();
		if (previousHome === undefined) delete process.env.CODEFORGE_HOME;
		else process.env.CODEFORGE_HOME = previousHome;
		fs.rmSync(ws, { recursive: true, force: true });
		fs.rmSync(home, { recursive: true, force: true });
	});

	it('keeps its chunks when the index is built twice in one process', async () => {
		await ensureWorkspaceIndex();
		const first = getChunkCount();
		expect(first).toBeGreaterThan(0);
		await ensureWorkspaceIndex();
		expect(getChunkCount()).toBe(first);
		expect(getIndexedCount()).toBeGreaterThan(0);
	});

	it('keeps its chunks when a new session builds over the saved index', async () => {
		await ensureWorkspaceIndex();
		const first = getChunkCount();
		resetWorkspaceIndexForTests();
		await ensureWorkspaceIndex();
		expect(getChunkCount()).toBe(first);
	});

	it('still retrieves a term that exists after a second build', async () => {
		await ensureWorkspaceIndex();
		await ensureWorkspaceIndex();
		const hits = await retrieveSnippets(QUERY, 8, { rerank: false });
		expect(hits.length).toBeGreaterThan(0);
		expect(hits.some(h => h.path.replace(/\\/g, '/').endsWith('docs/pricing.md'))).toBe(true);
	});

	it('returns the lines that matched, with their file line numbers, not the head of the file', async () => {
		await ensureWorkspaceIndex();
		const hits = await retrieveSnippets('applyCoupon', 4, { rerank: false });
		const hit = hits.find(h => h.path.replace(/\\/g, '/').endsWith('docs/pricing.md'));
		expect(hit).toBeDefined();
		// applyCoupon is on file line 30; the head of this 33-line file does not reach it in 800 chars.
		expect(hit!.text).toContain('applyCoupon');
		expect(hit!.startLine).toBeLessThanOrEqual(30);
		expect(hit!.endLine ?? 0).toBeGreaterThanOrEqual(30);
		const fileLines = PRICING.split('\n');
		expect(fileLines[hit!.startLine - 1]).toBeDefined();
		expect(hit!.text.split('\n')[0]).toBe(fileLines[hit!.startLine - 1]);
	});

	it('rebuilds chunks for a saved index that already lost them', async () => {
		await ensureWorkspaceIndex();
		const expected = getChunkCount();
		const file = path.join(codeIndexDir(ws), 'index.v3.json');
		const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
		saved.chunks = [];
		fs.writeFileSync(file, JSON.stringify(saved));
		resetWorkspaceIndexForTests();
		await ensureWorkspaceIndex();
		expect(getChunkCount()).toBe(expected);
	});

	it('re-chunks a file whose hash changed and drops chunks of a deleted file', async () => {
		await ensureWorkspaceIndex();
		fs.writeFileSync(path.join(ws, 'src', 'coupons.js'), "'use strict';\nfunction brandNewSymbolName() { return 1; }\nmodule.exports = { brandNewSymbolName };\n");
		fs.rmSync(path.join(ws, 'docs', 'pricing.md'));
		await ensureWorkspaceIndex();
		const fresh = await retrieveSnippets('brandNewSymbolName', 4, { rerank: false });
		expect(fresh.some(h => h.path.replace(/\\/g, '/').endsWith('src/coupons.js'))).toBe(true);
		const stale = await retrieveSnippets('applyCoupon', 4, { rerank: false });
		expect(stale.some(h => h.path.replace(/\\/g, '/').endsWith('docs/pricing.md'))).toBe(false);
	});
});

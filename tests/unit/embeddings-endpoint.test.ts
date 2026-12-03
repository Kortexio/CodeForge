/**
 * Frontier plan §3: embeddings go only to a separate endpoint, never to the chat server, and
 * background passes wait while an agent turn is in flight. Without an endpoint the retrieve stays
 * lexical and no /embeddings request is sent.
 */
jest.mock('vscode', () => require('../support/vscodeFsMock'));

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
	ensureWorkspaceIndex,
	hasSemanticEmbeddings,
	indexEmbeddings,
	resetWorkspaceIndexForTests,
	retrieveSnippets,
} from '../../extensions/codeforge/src/intelligence/workspaceIndex';
import {
	beginAgentTurn,
	canRunBackgroundEmbeddings,
	endAgentTurn,
} from '../../extensions/codeforge/src/intelligence/embeddingGate';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const vscodeMock = require('../support/vscodeFsMock');

const CHAT_BASE = 'http://chat.test:8080/v1';
const EMBED_BASE = 'http://embed.test:8081/v1';
const SYMBOL = 'applyZetaDiscount';

describe('embeddings endpoint (frontier plan §3)', () => {
	let ws: string;
	let home: string;
	let previousHome: string | undefined;
	let calls: string[];
	const realFetch = globalThis.fetch;

	beforeEach(() => {
		previousHome = process.env.CODEFORGE_HOME;
		home = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-embed-home-'));
		ws = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-embed-ws-'));
		process.env.CODEFORGE_HOME = home;
		fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
		fs.writeFileSync(path.join(ws, 'src', 'pricing.ts'), `export function ${SYMBOL}(total: number) {\n\treturn total * 0.9;\n}\n`);
		vscodeMock.__setWorkspace(ws);
		resetWorkspaceIndexForTests();
		calls = [];
		globalThis.fetch = (async (url: string, init?: RequestInit) => {
			calls.push(String(url));
			const input = JSON.parse(String(init?.body ?? '{}')) as { input?: string[] };
			const data = (input.input ?? []).map((_, index) => ({ index, embedding: [1, 0.5, 0.25] }));
			return new Response(JSON.stringify({ data }), { status: 200, headers: { 'Content-Type': 'application/json' } });
		}) as typeof fetch;
	});

	afterEach(() => {
		globalThis.fetch = realFetch;
		resetWorkspaceIndexForTests();
		endAgentTurn();
		vscodeMock.__setConfig({});
		if (previousHome === undefined) delete process.env.CODEFORGE_HOME;
		else process.env.CODEFORGE_HOME = previousHome;
		fs.rmSync(ws, { recursive: true, force: true });
		fs.rmSync(home, { recursive: true, force: true });
	});

	it('sends no /embeddings request and stays lexical when no endpoint is configured', async () => {
		vscodeMock.__setConfig({ 'codeforge.ai.baseUrl': CHAT_BASE });
		await ensureWorkspaceIndex();
		expect(await indexEmbeddings(3000, true)).toBe(0);
		expect(calls.filter(u => u.endsWith('/embeddings'))).toEqual([]);
		expect(hasSemanticEmbeddings()).toBe(false);
		const hits = await retrieveSnippets(SYMBOL, 4, { rerank: false });
		expect(hits.length).toBeGreaterThan(0);
	});

	it('refuses the chat server as the embeddings endpoint', async () => {
		vscodeMock.__setConfig({ 'codeforge.ai.baseUrl': CHAT_BASE, 'codeforge.ai.embeddingBaseUrl': `${CHAT_BASE}/` });
		await ensureWorkspaceIndex();
		expect(await indexEmbeddings(3000, true)).toBe(0);
		expect(calls).toEqual([]);
	});

	it('sends embeddings only to the separate endpoint, never to the chat server', async () => {
		vscodeMock.__setConfig({
			'codeforge.ai.baseUrl': CHAT_BASE,
			'codeforge.ai.embeddingBaseUrl': EMBED_BASE,
			'codeforge.ai.embeddingModel': 'embed-small',
		});
		await ensureWorkspaceIndex();
		const count = await indexEmbeddings(3000, true);
		expect(count).toBeGreaterThan(0);
		expect(calls.length).toBeGreaterThan(0);
		expect(calls.every(u => u === `${EMBED_BASE}/embeddings`)).toBe(true);
		expect(hasSemanticEmbeddings()).toBe(true);
	});

	it('does not start a background pass while an agent turn is in flight', () => {
		const open = { mode: 'auto' as const, hasEndpoint: true };
		expect(canRunBackgroundEmbeddings(open)).toBe(true);
		beginAgentTurn();
		expect(canRunBackgroundEmbeddings(open)).toBe(false);
		endAgentTurn();
		expect(canRunBackgroundEmbeddings(open)).toBe(true);
	});

	it('never runs a background pass when semanticIndex is off or no endpoint exists', () => {
		expect(canRunBackgroundEmbeddings({ mode: 'off', hasEndpoint: true })).toBe(false);
		expect(canRunBackgroundEmbeddings({ mode: 'auto', hasEndpoint: false })).toBe(false);
	});
});

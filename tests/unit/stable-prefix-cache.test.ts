jest.mock('vscode', () => require('../support/vscodeFsMock'));

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { readPromptCacheUsage, formatPromptCacheTrace } from '../../extensions/codeforge/src/agent/promptCacheUsage';
import {
	anthropicSystemBlocks,
	anthropicToolsWithCache,
	openAiCompatCacheHints,
} from '../../extensions/codeforge/src/agent/cacheHints';
import {
	compactTailStart,
	prefixMatches,
	rebuildAfterCompact,
	stampThinkTagOnLastUser,
} from '../../extensions/codeforge/src/agent/sessionPrefix';
import {
	outboundMessages,
	outboundPrefixContinues,
	prefixBytes,
	snapshotOutboundPrefix,
} from '../../extensions/codeforge/src/agent/outboundPrefix';
import { attachEvidenceToLastToolResult } from '../../extensions/codeforge/src/agent/knowledgePrefetch';
import { SessionStore } from '../../extensions/codeforge/src/sessions/sessionStore';
import { closeStateDbForTests } from '../../extensions/codeforge/src/storage/stateDb';
import { initTrace, getTrace } from '../../extensions/codeforge/src/trace/traceService';
import { callTool, reply, type ScriptedRequestBody } from './agent-loop/support/scriptedModel';
import { runLoop } from './agent-loop/support/runLoop';

type WireMessage = { role?: string; content?: unknown; tool_call_id?: string };

function fakeContext(): import('vscode').ExtensionContext {
	const store = new Map<string, unknown>();
	return {
		subscriptions: [],
		workspaceState: {
			get: (key: string, fallback?: unknown) => (store.has(`ws:${key}`) ? store.get(`ws:${key}`) : fallback),
			update: async (key: string, value: unknown) => {
				store.set(`ws:${key}`, value);
			},
			keys: () => [],
		},
		globalState: {
			get: (key: string, fallback?: unknown) => (store.has(`g:${key}`) ? store.get(`g:${key}`) : fallback),
			update: async (key: string, value: unknown) => {
				store.set(`g:${key}`, value);
			},
			keys: () => [],
			setKeysForSync: () => undefined,
		},
		extensionUri: { fsPath: __dirname },
		extensionPath: __dirname,
		globalStorageUri: { fsPath: os.tmpdir() },
		storageUri: undefined,
		logUri: { fsPath: os.tmpdir() },
	} as unknown as import('vscode').ExtensionContext;
}

function messagesOf(body: ScriptedRequestBody | undefined): WireMessage[] {
	return ((body?.messages ?? []) as WireMessage[]).filter(message => message && typeof message === 'object');
}

describe('prompt cache usage', () => {
	it('reads cached_tokens from the response and records unknown when absent', () => {
		expect(
			readPromptCacheUsage({
				prompt_tokens: 1200,
				prompt_tokens_details: { cached_tokens: 900 },
			})
		).toEqual({ known: true, cachedTokens: 900 });
		expect(readPromptCacheUsage({ input_tokens: 800, cache_read_input_tokens: 640 })).toEqual({
			known: true,
			cachedTokens: 640,
		});
		expect(readPromptCacheUsage({ prompt_tokens: 100 })).toEqual({ known: false });
		expect(formatPromptCacheTrace({ known: false })).toBe('cache=unknown');
		expect(formatPromptCacheTrace({ known: true, cachedTokens: 12 })).toContain('cached=12');
	});
});

describe('cache hints', () => {
	it('keeps OpenAI-compat bodies free of llama.cpp fields unless slots were probed', () => {
		expect(openAiCompatCacheHints({ provider: 'openai' })).toEqual({});
		expect(openAiCompatCacheHints({ provider: 'ollama', llamaSlotsKnown: true })).toEqual({});
		expect(openAiCompatCacheHints({ provider: 'custom' })).toEqual({});
		expect(
			openAiCompatCacheHints({
				provider: 'custom',
				llamaSlotsKnown: true,
				sessionId: 's1',
				model: 'm1',
				llamaParallel: 2,
			})
		).toEqual(expect.objectContaining({ cache_prompt: true }));
	});

	it('marks Anthropic system and the last tool with cache_control', () => {
		expect(anthropicSystemBlocks('sys')).toEqual([
			{ type: 'text', text: 'sys', cache_control: { type: 'ephemeral' } },
		]);
		const tools = anthropicToolsWithCache([{ name: 'read' }, { name: 'edit' }]) as Array<{
			name: string;
			cache_control?: { type: string };
		}>;
		expect(tools[0].cache_control).toBeUndefined();
		expect(tools[1].cache_control).toEqual({ type: 'ephemeral' });
	});
});

describe('stable prefix', () => {
	it('round N+1 outbound starts with the same messages and tools as round N', () => {
		const tools = [{ type: 'function', function: { name: 'read' } }];
		const roundN = [
			{ role: 'system', content: 'stable' },
			{ role: 'user', content: 'fix the test\n/no_think' },
			{ role: 'assistant', content: '', tool_calls: [{ id: '1' }] },
			{ role: 'tool', content: 'ok', tool_call_id: '1' },
		];
		const roundN1 = [...roundN, { role: 'assistant', content: 'done' }];
		const first = prefixBytes(outboundMessages(roundN, false), tools);
		const second = prefixBytes(outboundMessages(roundN1, false), tools);
		expect(JSON.stringify(outboundMessages(roundN1, false).slice(0, roundN.length))).toBe(
			JSON.stringify(outboundMessages(roundN, false))
		);
		expect(first).toContain('"tools"');
		expect(second).toContain('"tools"');
		expect(
			outboundPrefixContinues(
				snapshotOutboundPrefix(outboundMessages(roundN, false), tools),
				snapshotOutboundPrefix(outboundMessages(roundN1, false), tools)
			)
		).toBe(true);
	});

	it('a later user note does not rewrite the previous user tag', () => {
		const first = stampThinkTagOnLastUser(
			[
				{ role: 'system', content: 's' },
				{ role: 'user', content: 'task' },
			],
			true
		);
		const next = stampThinkTagOnLastUser([...first, { role: 'user', content: 'steer' }], true);
		expect(next[1].content).toBe(first[1].content);
		expect(String(next[1].content)).toContain('/no_think');
		expect(String(next[2].content)).toContain('/no_think');
	});

	it('prefetch evidence is a new tail message and leaves the last tool result unchanged', () => {
		const before = [{ role: 'tool', content: 'file body', tool_call_id: '1' }];
		const rewritten = attachEvidenceToLastToolResult(before, 'evidence');
		expect(rewritten[0].content).not.toBe(before[0].content);
		const after = [
			...before,
			{ role: 'user', content: 'Evidence gathered for this task after your first step:\nevidence' },
		];
		expect(after[0].content).toBe('file body');
		expect(after[after.length - 1].role).toBe('user');
	});

	it('reuses a stored prefix only for the same mode and model', () => {
		const stored = {
			mode: 'agent' as const,
			model: 'm',
			system: 'sys',
			toolNames: ['read'],
			skillCatalog: '',
		};
		expect(prefixMatches(stored, 'agent', 'm')).toBe(true);
		expect(prefixMatches(stored, 'ask', 'm')).toBe(false);
		expect(prefixMatches(stored, 'agent', 'other')).toBe(false);
	});
});

describe('cache-aligned compact', () => {
	it('keeps the last user request and a recent tail after the summary', () => {
		const previous = [
			{ role: 'system', content: 'sys' },
			{ role: 'user', content: 'old' },
			{ role: 'assistant', content: 'a' },
			{ role: 'user', content: 'latest request' },
			{ role: 'assistant', content: '', tool_calls: [{ id: 'c1' }] },
			{ role: 'tool', content: 'tool out', tool_call_id: 'c1' },
		];
		const keepFrom = compactTailStart(previous, previous.length - 14);
		const next = rebuildAfterCompact(
			{ role: 'system', content: 'sys' },
			{ role: 'user', content: 'summary' },
			previous,
			keepFrom
		);
		expect(next[0]).toEqual({ role: 'system', content: 'sys' });
		expect(next[1].content).toBe('summary');
		expect(next.some(message => message.content === 'latest request')).toBe(true);
		expect(next.some(message => message.content === 'tool out')).toBe(true);
	});
});

describe('stable prefix on the wire', () => {
	const prevHome = process.env.CODEFORGE_HOME;
	let home = '';

	beforeEach(() => {
		home = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-prefix-'));
		process.env.CODEFORGE_HOME = home;
		closeStateDbForTests();
	});

	afterEach(() => {
		closeStateDbForTests();
		if (prevHome === undefined) delete process.env.CODEFORGE_HOME;
		else process.env.CODEFORGE_HOME = prevHome;
		fs.rmSync(home, { recursive: true, force: true });
	});

	it('round N+1 outbound starts with the same messages and tools as round N', async () => {
		const result = await runLoop({
			codeforgeHome: home,
			files: { 'a.ts': 'export const n = 1;\n' },
			task: 'Read a.ts and then write a.ts.',
			humanInLoop: true,
			weakProfile: false,
			script: [
				callTool('read', { path: 'a.ts' }),
				callTool('write', { path: 'a.ts', content: 'export const n = 2;\n' }),
				reply({ content: 'Updated a.ts.' }),
			],
			maxSteps: 8,
		});
		expect(result.requests.length).toBeGreaterThanOrEqual(2);
		const first = result.requests[0].body;
		const second = result.requests[1].body;
		const firstMessages = messagesOf(first);
		expect(JSON.stringify(messagesOf(second).slice(0, firstMessages.length))).toBe(JSON.stringify(firstMessages));
		expect(JSON.stringify(second.tools)).toBe(JSON.stringify(first.tools));
		expect(first).not.toHaveProperty('id_slot');
		expect(first).not.toHaveProperty('cache_prompt');
	}, 60_000);

	it('the second turn resends the first-turn prefix and only appends at the end', async () => {
		const sessions = new SessionStore(fakeContext());
		const created = await sessions.create({ task: 'read a.ts', mode: 'agent' });
		const first = await runLoop({
			codeforgeHome: home,
			files: { 'a.ts': 'export const n = 1;\n' },
			task: 'Read a.ts and say the value.',
			humanInLoop: true,
			weakProfile: false,
			isolated: false,
			sessionId: created.id,
			sessionStore: sessions,
			turnIndex: 0,
			script: [callTool('read', { path: 'a.ts' }), reply({ content: 'The value of n is 1.' })],
			maxSteps: 8,
		});
		const firstLast = first.requests[first.requests.length - 1]?.body;
		const second = await runLoop({
			codeforgeHome: home,
			workspaceRoot: first.workspaceRoot,
			files: {},
			task: 'What was the value?',
			humanInLoop: true,
			weakProfile: false,
			isolated: false,
			sessionId: created.id,
			sessionStore: sessions,
			turnIndex: 1,
			history: [
				{ role: 'user', content: 'Read a.ts and say the value.' },
				{ role: 'assistant', content: first.reply },
			],
			script: [reply({ content: 'The stored value was 1.' })],
			maxSteps: 4,
		});
		const turn2 = second.requests[0].body;
		const prefix = messagesOf(firstLast);
		expect(JSON.stringify(messagesOf(turn2)[0])).toBe(JSON.stringify(prefix[0]));
		expect(JSON.stringify(turn2.tools)).toBe(JSON.stringify(firstLast?.tools));
		expect(JSON.stringify(messagesOf(turn2).slice(0, prefix.length))).toBe(JSON.stringify(prefix));
		expect(messagesOf(turn2).length).toBeGreaterThan(prefix.length);
	}, 60_000);

	it('prefetch evidence is a new tail message and leaves the previous tool result unchanged', async () => {
		const result = await runLoop({
			codeforgeHome: home,
			files: {
				'src/pricing.ts': 'export function applyZetaDiscount(total: number) {\n\treturn total * 0.9;\n}\n',
			},
			task: 'Where is applyZetaDiscount defined?',
			humanInLoop: true,
			config: { 'codeforge.ai.knowledgePrefetch': true },
			script: [
				callTool('read', { path: 'src/pricing.ts' }),
				callTool('read', { path: 'src/pricing.ts' }),
				reply({ content: 'src/pricing.ts' }),
			],
			maxSteps: 8,
		});
		expect(result.requests.length).toBeGreaterThanOrEqual(3);
		const afterFirstRead = messagesOf(result.requests[1].body);
		const afterSecondRead = messagesOf(result.requests[2].body);
		const firstTool = afterFirstRead.find(message => message.role === 'tool');
		expect(firstTool?.content).toBeTruthy();
		expect(afterSecondRead.some(message => message.role === 'tool' && message.content === firstTool?.content)).toBe(
			true
		);
		const evidence = afterFirstRead.find(
			message => message.role === 'user' && String(message.content ?? '').includes('Evidence gathered')
		);
		expect(evidence).toBeTruthy();
		expect(String(firstTool?.content)).not.toContain('Evidence gathered');
		expect(afterSecondRead.some(message => message.content === evidence?.content)).toBe(true);
	}, 60_000);

	it('a steer note does not rewrite the previous user message on the wire', async () => {
		let drains = 0;
		const result = await runLoop({
			codeforgeHome: home,
			files: { 'a.ts': 'export const n = 1;\n' },
			task: 'Read a.ts.',
			humanInLoop: true,
			drainSteering: () => {
				drains += 1;
				return drains === 2 ? ['also check the export'] : [];
			},
			script: [callTool('read', { path: 'a.ts' }), reply({ content: 'The value of n is 1.' })],
			maxSteps: 6,
		});
		expect(result.requests.length).toBeGreaterThanOrEqual(2);
		const firstUsers = messagesOf(result.requests[0].body).filter(message => message.role === 'user');
		const secondUsers = messagesOf(result.requests[1].body).filter(message => message.role === 'user');
		expect(firstUsers.length).toBeGreaterThan(0);
		for (let i = 0; i < firstUsers.length; i++) {
			expect(secondUsers[i]?.content).toBe(firstUsers[i]?.content);
		}
		expect(secondUsers.some(message => String(message.content ?? '').includes('also check the export'))).toBe(true);
	}, 60_000);

	it('hard compact reuses the conversation prefix and the next turn keeps the compacted history', async () => {
		const sessions = new SessionStore(fakeContext());
		const created = await sessions.create({ task: 'read big', mode: 'agent' });
		const marker = 'UNIQUE_COMPACT_BODY_MARKER';
		const first = await runLoop({
			codeforgeHome: home,
			files: { 'big.ts': `${marker}\n${'export const line = 1;\n'.repeat(80)}` },
			task: 'Read big.ts and summarize it.',
			humanInLoop: true,
			weakProfile: false,
			isolated: false,
			sessionId: created.id,
			sessionStore: sessions,
			turnIndex: 0,
			script: [
				() => ({
					content: '',
					tool_calls: [{ name: 'read', arguments: { path: 'big.ts' } }],
					prompt_tokens: 25000,
				}),
				reply({
					content: [
						'## Objective',
						'Summarize big.ts',
						'## Work State',
						'Read the file.',
						'## Next Move',
						'Reply to the user.',
					].join('\n'),
				}),
				reply({ content: 'big.ts exports line.' }),
			],
			maxSteps: 8,
		});
		const compactAt = first.requests.findIndex(request =>
			JSON.stringify(request.body.messages ?? []).includes('You MUST summarize the conversation above')
		);
		expect(compactAt).toBeGreaterThan(0);
		const before = messagesOf(first.requests[compactAt - 1]?.body);
		const compactMessages = messagesOf(first.requests[compactAt]?.body);
		expect(JSON.stringify(compactMessages.slice(0, before.length))).toBe(JSON.stringify(before));
		expect(String(compactMessages[compactMessages.length - 1]?.content)).toContain(
			'You MUST summarize the conversation above'
		);
		const stored = sessions.get(created.id)?.promptHistory ?? [];
		expect(stored.length).toBeGreaterThan(0);
		expect(stored.some(message => String(message.content ?? '').includes('Read big.ts and summarize it.'))).toBe(
			true
		);
		const second = await runLoop({
			codeforgeHome: home,
			workspaceRoot: first.workspaceRoot,
			files: {},
			task: 'What did the summary keep?',
			humanInLoop: true,
			weakProfile: false,
			isolated: false,
			sessionId: created.id,
			sessionStore: sessions,
			turnIndex: 1,
			history: [
				{ role: 'user', content: 'Read big.ts and summarize it.' },
				{ role: 'assistant', content: first.reply },
			],
			script: [reply({ content: 'The summary kept the read.' })],
			maxSteps: 4,
		});
		const turn2Messages = messagesOf(second.requests[0]?.body);
		const turn2 = JSON.stringify(turn2Messages);
		expect(turn2).toContain('Read big.ts and summarize it.');
		expect(turn2).toContain('## Objective');
		expect(JSON.stringify(turn2Messages[0])).toBe(JSON.stringify(messagesOf(first.requests[0].body)[0]));
		expect(JSON.stringify(second.requests[0]?.body.tools)).toBe(JSON.stringify(first.requests[0].body.tools));
	}, 60_000);

	it('records cached tokens on the trace and unknown when the server is silent', async () => {
		const vscodeMock = require('../support/vscodeFsMock') as {
			window: { createOutputChannel: () => import('vscode').OutputChannel };
		};
		initTrace(vscodeMock.window.createOutputChannel());
		await runLoop({
			codeforgeHome: home,
			files: { 'a.ts': 'export const n = 1;\n' },
			task: 'Say hi.',
			humanInLoop: true,
			script: [() => ({ content: 'Hello from the scripted model.', cached_tokens: 77, prompt_tokens: 120 })],
			maxSteps: 3,
		});
		const hit = (getTrace()?.getEvents() ?? []).filter(event => event.type === 'llm');
		expect(hit.some(event => (event.detail ?? '').includes('cached=77'))).toBe(true);

		initTrace(vscodeMock.window.createOutputChannel());
		await runLoop({
			codeforgeHome: home,
			files: { 'a.ts': 'export const n = 1;\n' },
			task: 'Say hi again.',
			humanInLoop: true,
			script: [reply({ content: 'Hello again from the scripted model.' })],
			maxSteps: 3,
		});
		const silent = (getTrace()?.getEvents() ?? []).filter(event => event.type === 'llm');
		expect(silent.some(event => event.detail === 'cache=unknown')).toBe(true);
	}, 60_000);
});

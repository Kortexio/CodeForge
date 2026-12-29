/**
 * Cross-turn tool protocol: assembly, n_ctx fit, prior-context split, persistence cuts.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
	assembleProtocolHistory,
	estimateHistoryTokens,
	fitHistoryToPromptBudget,
	protocolThroughTurns,
	textHistoryForCompaction,
	tracesForPriorContext,
	type ProtocolEntry,
	type ProtocolHistoryMessage,
} from '../../extensions/codeforge/src/agent/protocolHistory';
import { buildPriorAgentTranscript } from '../../extensions/codeforge/src/agent/priorContext';
import { toAnthropicChatMessages, toolResultCharCap } from '../../extensions/codeforge/src/agent/agentLoop';
import { compactTokenThreshold } from '../../extensions/codeforge/src/agent/compactThresholds';
import { llmVisibleHistory } from '../../extensions/codeforge/src/views/chatView';
import type { ChatSession, ToolTraceEntry } from '../../extensions/codeforge/src/sessions/sessionStore';
import { closeStateDbForTests, loadAllSessions, replaceSession } from '../../extensions/codeforge/src/storage/stateDb';

jest.mock('vscode', () => require('../support/vscodeFsMock'));

const WEB = 'web result: docs.example/search';
const FAIL = 'FILE_NOT_FOUND: missing.ts';
const WHOLE = `export const marker = 'WHOLE_FILE_READ';\n${'line of source\n'.repeat(400)}`;

function call(id: string, name: string, args: Record<string, unknown> = {}): ProtocolEntry['toolCalls'] {
	return [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }];
}

function protocolFixture(): ProtocolEntry[] {
	return [
		{
			turn: 0,
			role: 'assistant',
			content: '',
			toolCalls: call('call_web', 'web_search', { query: 'codeforge' }),
		},
		{
			turn: 0,
			role: 'tool',
			content: WEB,
			toolCallId: 'call_web',
			name: 'web_search',
		},
		{
			turn: 0,
			role: 'assistant',
			content: '',
			toolCalls: call('call_fail', 'read', { path: 'missing.ts' }),
		},
		{
			turn: 0,
			role: 'tool',
			content: FAIL,
			toolCallId: 'call_fail',
			name: 'read',
		},
		{
			turn: 0,
			role: 'assistant',
			content: '',
			toolCalls: call('call_refuse', 'write', { path: 'a.ts' }),
		},
		{
			turn: 0,
			role: 'tool',
			content: 'Refused: write is not allowed in Ask mode.',
			toolCallId: 'call_refuse',
			name: 'write',
		},
		{
			turn: 0,
			role: 'assistant',
			content: '',
			toolCalls: call('call_cancel', 'shell', { command: 'npm test' }),
		},
		{
			turn: 0,
			role: 'tool',
			content: 'Cancelled by user',
			toolCallId: 'call_cancel',
			name: 'shell',
		},
		{
			turn: 0,
			role: 'assistant',
			content: '',
			toolCalls: call('call_read', 'read', { path: 'big.ts' }),
		},
		{
			turn: 0,
			role: 'tool',
			content: WHOLE,
			toolCallId: 'call_read',
			name: 'read',
		},
	];
}

function visibleTurn(): Array<{ role: 'user' | 'assistant'; content: string }> {
	return [
		{ role: 'user', content: 'Search the docs and read the files.' },
		{ role: 'assistant', content: 'The search and the reads are done.' },
	];
}

function requestFrom(history: ProtocolHistoryMessage[], system = 'sys'): ProtocolHistoryMessage[] {
	return [{ role: 'system', content: system }, ...history, { role: 'user', content: 'continue' }];
}

function turnsOf(
	count: number,
	bodyChars: number
): { visible: Array<{ role: 'user' | 'assistant'; content: string }>; protocol: ProtocolEntry[] } {
	const visible: Array<{ role: 'user' | 'assistant'; content: string }> = [];
	const protocol: ProtocolEntry[] = [];
	for (let turn = 0; turn < count; turn++) {
		visible.push({ role: 'user', content: `request ${turn}` });
		protocol.push({
			turn,
			role: 'assistant',
			content: '',
			toolCalls: call(`call_${turn}`, 'read', { path: `f${turn}.ts` }),
		});
		protocol.push({
			turn,
			role: 'tool',
			name: 'read',
			toolCallId: `call_${turn}`,
			content: `BODY_${turn}_` + 'x'.repeat(bodyChars),
		});
		visible.push({ role: 'assistant', content: `answer ${turn}` });
	}
	return { visible, protocol };
}

function session(id: string, protocol: ProtocolEntry[]): ChatSession {
	return {
		id,
		title: id,
		task: id,
		state: 'completed',
		messages: [
			{ role: 'user', content: 'first', timestamp: '2026-12-21T00:00:00.000Z' },
			{ role: 'assistant', content: 'done', timestamp: '2026-12-21T00:00:01.000Z' },
		],
		toolTraces: [],
		toolProtocol: protocol,
		checkpoints: [],
		createdAt: '2026-12-21T00:00:00.000Z',
		updatedAt: '2026-12-21T00:00:00.000Z',
	};
}

function trace(turn: number, name: string, output: string): ToolTraceEntry {
	return {
		id: `${name}-${turn}`,
		name,
		arguments: { path: `f${turn}.ts` },
		output,
		success: true,
		durationMs: 1,
		timestamp: '2026-12-21T00:00:00.000Z',
		turn,
	};
}

describe('protocol history', () => {
	it('replays web_search, a failed tool, a refusal, and a cancel from the previous turn', () => {
		const history = assembleProtocolHistory(visibleTurn(), protocolFixture());
		const tools = history.filter(message => message.role === 'tool');
		expect(tools.map(message => message.tool_call_id)).toEqual([
			'call_web',
			'call_fail',
			'call_refuse',
			'call_cancel',
			'call_read',
		]);
		expect(tools.find(message => message.name === 'web_search')?.content).toBe(WEB);
		expect(tools.find(message => message.tool_call_id === 'call_fail')?.content).toBe(FAIL);
		expect(tools.find(message => message.tool_call_id === 'call_refuse')?.content).toMatch(/Refused/);
		expect(tools.find(message => message.tool_call_id === 'call_cancel')?.content).toBe('Cancelled by user');
		const emptyCall = history.find(
			message => message.role === 'assistant' && message.tool_calls?.[0]?.id === 'call_web'
		);
		expect(emptyCall?.content).toBe('');
		expect(JSON.stringify(history)).not.toContain('(no answer was given for this turn)');
		expect(
			history.find(message => message.role === 'tool' && message.name === 'read' && message.content === WHOLE)
		).toBeTruthy();
	});

	it('keeps the whole-file read when the request fits and fits a small window', () => {
		const history = assembleProtocolHistory(visibleTurn(), protocolFixture());
		const request = requestFrom(history, 'system '.repeat(20));
		const largeBudget = compactTokenThreshold(80_000);
		const fittedLarge = fitHistoryToPromptBudget(request, {
			promptBudget: largeBudget,
			toolCap: toolResultCharCap(80_000),
			toolSchemaChars: 200,
		});
		expect(fittedLarge.messages.some(message => message.role === 'tool' && message.content === WHOLE)).toBe(true);
		expect(estimateHistoryTokens(fittedLarge.messages, 200)).toBeLessThanOrEqual(largeBudget);

		const smallBudget = compactTokenThreshold(8_000);
		const many = turnsOf(6, 8000);
		const smallRequest = requestFrom(assembleProtocolHistory(many.visible, many.protocol), 'sys');
		const fittedSmall = fitHistoryToPromptBudget(smallRequest, {
			promptBudget: smallBudget,
			toolCap: toolResultCharCap(8_000),
			toolSchemaChars: 400,
		});
		expect(estimateHistoryTokens(fittedSmall.messages, 400)).toBeLessThanOrEqual(smallBudget);
		expect(fittedSmall.messages.some(message => message.role === 'user' && message.content === 'request 5')).toBe(
			true
		);
		const first = fittedSmall.messages.find(message => message.role !== 'system');
		expect(first?.role).toBe('user');

		const fittedWide = fitHistoryToPromptBudget(smallRequest, {
			promptBudget: compactTokenThreshold(80_000),
			toolCap: toolResultCharCap(80_000),
			toolSchemaChars: 400,
		});
		const usersSmall = fittedSmall.messages.filter(
			message => message.role === 'user' && /^request /.test(String(message.content))
		).length;
		const usersWide = fittedWide.messages.filter(
			message => message.role === 'user' && /^request /.test(String(message.content))
		).length;
		expect(usersWide).toBeGreaterThan(usersSmall);
	});

	it('does not cut visible history at 16 messages or 6000 characters', () => {
		const long = 'word '.repeat(1500);
		expect(long.length).toBeGreaterThan(6000);
		const messages = [];
		for (let i = 0; i < 20; i++) {
			messages.push({ role: 'user' as const, content: `u${i} ${long}` });
			messages.push({ role: 'assistant' as const, content: `a${i}` });
		}
		messages.push({ role: 'user' as const, content: 'current', status: 'pending' });
		const history = llmVisibleHistory(messages);
		expect(history.length).toBeGreaterThan(16);
		expect(history[0]?.content.length).toBeGreaterThan(6000);
		expect(history.some(message => message.content.startsWith('u0 '))).toBe(true);
	});

	it('pairs Anthropic tool_use with tool_result after assembly', () => {
		const history = assembleProtocolHistory(visibleTurn(), protocolFixture());
		const converted = toAnthropicChatMessages(
			requestFrom(history) as Parameters<typeof toAnthropicChatMessages>[0]
		);
		const uses = converted.flatMap(message =>
			Array.isArray(message.content)
				? (message.content as Array<{ type?: string; id?: string }>)
						.filter(part => part.type === 'tool_use')
						.map(part => part.id)
				: []
		);
		const results = converted.flatMap(message =>
			Array.isArray(message.content)
				? (message.content as Array<{ type?: string; tool_use_id?: string }>)
						.filter(part => part.type === 'tool_result')
						.map(part => part.tool_use_id)
				: []
		);
		expect(uses).toEqual(['call_web', 'call_fail', 'call_refuse', 'call_cancel', 'call_read']);
		expect(results).toEqual(uses);
	});

	it('keeps tool rows out of the compaction conversation', () => {
		const history = assembleProtocolHistory(visibleTurn(), protocolFixture());
		const text = textHistoryForCompaction(history);
		expect(text.every(message => message.role === 'user' || message.role === 'assistant')).toBe(true);
		expect(text.some(message => message.content.includes(WEB))).toBe(false);
		expect(JSON.stringify(text)).not.toContain('call_web');
	});

	it('drops prior-context bodies only for turns that already have protocol', () => {
		const traces = [trace(0, 'read', 'old body turn 0'), trace(1, 'read', 'new body turn 1')];
		const protocol: ProtocolEntry[] = [
			{ turn: 1, role: 'assistant', content: '', toolCalls: call('c1', 'read') },
			{ turn: 1, role: 'tool', content: 'new body turn 1', toolCallId: 'c1', name: 'read' },
		];
		const mixed = tracesForPriorContext(traces, protocol);
		expect(mixed.map(item => item.turn)).toEqual([0]);
		const prior = buildPriorAgentTranscript(mixed, 20_000, 32_000) ?? '';
		expect(prior).toContain('old body turn 0');
		expect(prior).not.toContain('new body turn 1');

		const legacy = tracesForPriorContext(traces, []);
		expect(legacy).toHaveLength(2);
		expect(buildPriorAgentTranscript(legacy, 20_000, 32_000)).toContain('Prior context from this chat');
	});
});

describe('protocol persistence', () => {
	const prev = process.env.CODEFORGE_HOME;
	let home = '';

	beforeEach(() => {
		home = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-protocol-'));
		process.env.CODEFORGE_HOME = home;
		closeStateDbForTests();
	});

	afterEach(() => {
		closeStateDbForTests();
		if (prev === undefined) delete process.env.CODEFORGE_HOME;
		else process.env.CODEFORGE_HOME = prev;
		fs.rmSync(home, { recursive: true, force: true });
	});

	it('survives replaceSession, loadAllSessions, and a JSON export round trip', () => {
		const protocol = protocolFixture();
		replaceSession(session('sess-protocol', protocol));
		const loaded = loadAllSessions().find(item => item.id === 'sess-protocol');
		expect(loaded?.toolProtocol?.map(entry => entry.toolCallId ?? entry.toolCalls?.[0]?.id)).toEqual(
			protocol.map(entry => entry.toolCallId ?? entry.toolCalls?.[0]?.id)
		);
		expect(loaded?.toolProtocol?.find(entry => entry.name === 'web_search')?.content).toBe(WEB);

		const exported = JSON.parse(JSON.stringify(loaded)) as ChatSession;
		exported.id = 'sess-imported';
		replaceSession(exported);
		const imported = loadAllSessions().find(item => item.id === 'sess-imported');
		expect(imported?.toolProtocol).toEqual(loaded?.toolProtocol);
	});

	it('cuts protocol on restore and keeps original tool_call_id on fork', () => {
		const protocol: ProtocolEntry[] = [
			...protocolFixture(),
			{
				turn: 1,
				role: 'assistant',
				content: '',
				toolCalls: call('call_later', 'read', { path: 'later.ts' }),
			},
			{ turn: 1, role: 'tool', content: 'later', toolCallId: 'call_later', name: 'read' },
		];
		expect(protocolThroughTurns(protocol, 1).every(entry => entry.turn < 1)).toBe(true);
		expect(protocolThroughTurns(protocol, 1).some(entry => entry.toolCallId === 'call_later')).toBe(false);

		const forked = protocolThroughTurns(protocol, 1).map(entry => ({
			...entry,
			toolCalls: entry.toolCalls?.map(item => ({ ...item, function: { ...item.function } })),
		}));
		expect(forked.find(entry => entry.toolCalls?.[0])?.toolCalls?.[0]?.id).toBe('call_web');
		expect(forked.some(entry => entry.toolCallId === 'call_web')).toBe(true);
	});
});

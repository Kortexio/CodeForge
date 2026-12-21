/**
 * The next turn receives the previous turn's tool protocol from the session.
 * An isolated run does not write that protocol onto the parent session.
 */
jest.mock('vscode', () => require('../../support/vscodeFsMock'));

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { SessionStore } from '../../../extensions/codeforge/src/sessions/sessionStore';
import { closeStateDbForTests } from '../../../extensions/codeforge/src/storage/stateDb';
import { callTool, reply } from './support/scriptedModel';
import { runLoop } from './support/runLoop';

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

function toolMessages(body: { messages?: unknown[] }): Array<{ role?: string; tool_call_id?: string; name?: string; content?: string; tool_calls?: Array<{ id: string }> }> {
	return (body.messages ?? []).filter(
		(message): message is { role?: string; tool_call_id?: string; name?: string; content?: string } =>
			typeof message === 'object' && message !== null
	);
}

describe('protocol replay', () => {
	const prev = process.env.CODEFORGE_HOME;
	let home = '';

	beforeEach(() => {
		home = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-replay-'));
		process.env.CODEFORGE_HOME = home;
		closeStateDbForTests();
	});

	afterEach(() => {
		closeStateDbForTests();
		if (prev === undefined) delete process.env.CODEFORGE_HOME;
		else process.env.CODEFORGE_HOME = prev;
		fs.rmSync(home, { recursive: true, force: true });
	});

	it('records a failed read and replays it on the next turn', async () => {
		process.env.CODEFORGE_HOME = home;
		const sessions = new SessionStore(fakeContext());
		const created = await sessions.create({ task: 'read missing', mode: 'ask' });
		const first = await runLoop({
			codeforgeHome: home,
			files: { 'hello.txt': 'Hello, World!\n' },
			task: 'Read missing.ts and say what happened.',
			askMode: true,
			isolated: false,
			sessionId: created.id,
			sessionStore: sessions,
			turnIndex: 0,
			script: [callTool('read', { path: 'missing.ts' }), reply({ content: 'The file is missing.' })],
			maxSteps: 8,
		});
		expect(first.reply).toMatch(/missing/i);
		const stored = sessions.get(created.id)?.toolProtocol ?? [];
		const failed = stored.find(entry => entry.role === 'tool' && entry.name === 'read');
		expect(failed?.toolCallId).toBeTruthy();
		expect(String(failed?.content)).toMatch(/FILE_NOT_FOUND|not found|missing/i);
		expect(stored.some(entry => entry.role === 'assistant' && (entry.toolCalls?.length ?? 0) > 0 && entry.content === '')).toBe(
			true
		);

		const second = await runLoop({
			codeforgeHome: home,
			workspaceRoot: first.workspaceRoot,
			files: {},
			task: 'What did the previous read return?',
			askMode: true,
			isolated: false,
			sessionId: created.id,
			sessionStore: sessions,
			turnIndex: 1,
			history: [
				{ role: 'user', content: 'Read missing.ts and say what happened.' },
				{ role: 'assistant', content: first.reply },
			],
			script: [reply({ content: 'The previous read failed because the file was missing.' })],
			maxSteps: 4,
		});
		const replayed = toolMessages(second.requests[0]?.body ?? {});
		const tool = replayed.find(message => message.role === 'tool' && message.tool_call_id === failed?.toolCallId);
		expect(tool?.name).toBe('read');
		expect(String(tool?.content)).toMatch(/FILE_NOT_FOUND|not found|missing/i);
		const system = JSON.stringify(second.requests[0]?.body.messages?.[0] ?? {});
		expect(system).not.toContain(String(failed?.content).slice(0, 40));
	}, 60_000);

	it('records a refusal and replays it on the next turn', async () => {
		process.env.CODEFORGE_HOME = home;
		const sessions = new SessionStore(fakeContext());
		const created = await sessions.create({ task: 'refuse search', mode: 'agent' });
		const first = await runLoop({
			codeforgeHome: home,
			files: { 'src/oracle.ts': 'export function commandNotFound(): boolean {\n\treturn false;\n}\n' },
			task: 'Where is commandNotFound? Reply with the path only.',
			weakProfile: true,
			humanInLoop: true,
			isolated: false,
			sessionId: created.id,
			sessionStore: sessions,
			turnIndex: 0,
			script: [
				callTool('search', { pattern: 'commandNotFound' }),
				callTool('retrieve', { query: 'commandNotFound' }),
				reply({ content: 'src/oracle.ts' }),
			],
			maxSteps: 10,
		});
		expect(first.reply).toContain('oracle.ts');
		const refused = (sessions.get(created.id)?.toolProtocol ?? []).find(
			entry => entry.role === 'tool' && entry.name === 'search'
		);
		expect(String(refused?.content)).toMatch(/retrieve/i);

		const second = await runLoop({
			codeforgeHome: home,
			workspaceRoot: first.workspaceRoot,
			task: 'What happened to the first search?',
			weakProfile: true,
			humanInLoop: true,
			isolated: false,
			sessionId: created.id,
			sessionStore: sessions,
			turnIndex: 1,
			history: [
				{ role: 'user', content: 'Where is commandNotFound? Reply with the path only.' },
				{ role: 'assistant', content: first.reply },
			],
			script: [reply({ content: 'The first search was refused until retrieve ran.' })],
			maxSteps: 4,
		});
		const replayed = toolMessages(second.requests[0]?.body ?? {}).find(
			message => message.role === 'tool' && message.tool_call_id === refused?.toolCallId
		);
		expect(replayed?.name).toBe('search');
		expect(String(replayed?.content)).toMatch(/retrieve/i);
	}, 60_000);

	it('does not write protocol for an isolated run', async () => {
		process.env.CODEFORGE_HOME = home;
		const sessions = new SessionStore(fakeContext());
		const created = await sessions.create({ task: 'isolated', mode: 'ask' });
		await runLoop({
			codeforgeHome: home,
			files: { 'hello.txt': 'Hello, World!\n' },
			task: 'Read hello.txt.',
			askMode: true,
			isolated: true,
			sessionId: created.id,
			sessionStore: sessions,
			turnIndex: 0,
			script: [callTool('read', { path: 'hello.txt' }), reply({ content: 'Hello, World!' })],
			maxSteps: 6,
		});
		expect(sessions.get(created.id)?.toolProtocol ?? []).toEqual([]);
	}, 60_000);

	it('records Cancelled by user when a tool call is interrupted', async () => {
		process.env.CODEFORGE_HOME = home;
		const sessions = new SessionStore(fakeContext());
		const created = await sessions.create({ task: 'cancel', mode: 'ask' });
		let modelCalls = 0;
		const result = await runLoop({
			codeforgeHome: home,
			files: { 'hello.txt': 'Hello, World!\n' },
			task: 'Read hello.txt.',
			askMode: true,
			isolated: false,
			sessionId: created.id,
			sessionStore: sessions,
			turnIndex: 0,
			onModelCall: () => {
				modelCalls += 1;
			},
			cancelled: () => modelCalls > 0,
			script: [callTool('read', { path: 'hello.txt' }), reply({ content: 'should not run' })],
			maxSteps: 6,
		});
		expect(result.reply).toMatch(/Cancelled/);
		const stored = sessions.get(created.id)?.toolProtocol ?? [];
		expect(stored.some(entry => entry.role === 'tool' && entry.content === 'Cancelled by user')).toBe(true);
	}, 60_000);

	it('restore drops protocol for truncated turns and fork keeps tool_call_id', async () => {
		process.env.CODEFORGE_HOME = home;
		const sessions = new SessionStore(fakeContext());
		const created = await sessions.create({ task: 'turns', mode: 'ask' });
		await sessions.appendMessage(created.id, 'user', 'first');
		await sessions.appendProtocol(created.id, {
			turn: 0,
			role: 'assistant',
			content: '',
			toolCalls: [{ id: 'keep-id', type: 'function', function: { name: 'read', arguments: '{}' } }],
		});
		await sessions.appendProtocol(created.id, {
			turn: 0,
			role: 'tool',
			content: 'kept',
			toolCallId: 'keep-id',
			name: 'read',
		});
		await sessions.appendMessage(created.id, 'assistant', 'ok');
		await sessions.appendMessage(created.id, 'user', 'second');
		await sessions.appendProtocol(created.id, {
			turn: 1,
			role: 'assistant',
			content: '',
			toolCalls: [{ id: 'drop-id', type: 'function', function: { name: 'read', arguments: '{}' } }],
		});
		await sessions.appendProtocol(created.id, {
			turn: 1,
			role: 'tool',
			content: 'dropped',
			toolCallId: 'drop-id',
			name: 'read',
		});
		await sessions.appendMessage(created.id, 'assistant', 'later');

		const before = sessions.get(created.id)!;
		const forkIndex = before.messages.findIndex(message => message.content === 'ok');
		const branch = await sessions.forkFrom(created.id, forkIndex);
		expect(branch?.toolProtocol?.some(entry => entry.toolCallId === 'keep-id')).toBe(true);
		expect(branch?.toolProtocol?.some(entry => entry.toolCallId === 'drop-id')).toBe(false);
		expect(branch?.toolProtocol?.find(entry => entry.toolCalls?.[0])?.toolCalls?.[0]?.id).toBe('keep-id');

		const secondUser = before.messages.findIndex(message => message.content === 'second');
		await sessions.truncateFrom(created.id, secondUser);
		const restored = sessions.get(created.id);
		expect(restored?.toolProtocol?.some(entry => entry.toolCallId === 'keep-id')).toBe(true);
		expect(restored?.toolProtocol?.some(entry => entry.toolCallId === 'drop-id')).toBe(false);
	}, 30_000);
});

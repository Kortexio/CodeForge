/**
 * A steer must stay inside the current assistant turn. A trailing user bubble
 * at the bottom of the chat is the bug this test rejects.
 */
jest.mock('vscode', () => require('../support/vscodeFsMock'));

import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';
import { getChatViewHtml } from '../../extensions/codeforge/src/views/chatViewHtml';
import {
	llmVisibleHistory,
	restoreSessionChat,
	timelineFromSession,
} from '../../extensions/codeforge/src/views/chatView';
import type { ChatSession } from '../../extensions/codeforge/src/sessions/sessionStore';
import { storedIndexForVisibleMessage } from '../../extensions/codeforge/src/sessions/legacySteer';
import { MiniDocument, MiniEvent, type MiniElement } from './mini-dom';

const html = getChatViewHtml({
	cspSource: 'vscode-resource:',
	cspNonce: 'test',
	markedJs: '',
	hljsJs: '',
	dompurifyJs: '',
	hljsCss: '',
	katexJs: '',
	katexCss: '',
	katexAutoRenderJs: '',
	mermaidJs: '',
});
const pageJs = [...html.matchAll(/<script nonce="test">([\s\S]*?)<\/script>/g)]
	.map(m => m[1])
	.find(s => s.includes('function postProcessMarkdownHtml'))!;
const markedJs = fs.readFileSync(
	path.resolve(__dirname, '../../extensions/codeforge/resources/webview/marked.umd.js'),
	'utf8'
);

interface PagePosts {
	posts: Array<Record<string, unknown>>;
	document: MiniDocument;
	window: { dispatchEvent: (event: MiniEvent) => void };
}

function loadPage(): PagePosts {
	const posts: Array<Record<string, unknown>> = [];
	const document = new MiniDocument(html);
	const windowListeners = new Map<string, Array<(event: MiniEvent) => void>>();
	const windowObj: Record<string, unknown> = {
		addEventListener: (type: string, fn: (event: MiniEvent) => void) => {
			const list = windowListeners.get(type) ?? [];
			list.push(fn);
			windowListeners.set(type, list);
		},
		dispatchEvent: (event: MiniEvent) => {
			for (const fn of windowListeners.get(event.type) ?? []) fn(event);
		},
		getSelection: () => ({ toString: () => '' }),
	};
	const sandbox: Record<string, unknown> = {
		window: windowObj,
		document,
		navigator: { clipboard: { writeText: async () => undefined } },
		acquireVsCodeApi: () => ({
			postMessage: (m: Record<string, unknown>) => posts.push(m),
			getState: () => ({}),
			setState: () => undefined,
		}),
		console,
		setTimeout,
		clearTimeout,
		setInterval: () => 0,
		clearInterval: () => undefined,
		requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0),
		MessageEvent: class {
			type: string;
			data: unknown;
			constructor(type: string, init?: { data?: unknown }) {
				this.type = type;
				this.data = init?.data;
			}
		},
		localStorage: { getItem: () => null, setItem: () => undefined },
	};
	sandbox.globalThis = sandbox;
	windowObj.window = windowObj;
	windowObj.document = document;
	windowObj.navigator = sandbox.navigator;
	const context = vm.createContext(sandbox);
	vm.runInContext(markedJs, context);
	windowObj.marked = sandbox.marked ?? (sandbox as { window: { marked?: unknown } }).window.marked;
	if (!windowObj.marked && (sandbox as { marked?: unknown }).marked) {
		windowObj.marked = (sandbox as { marked?: unknown }).marked;
	}
	vm.runInContext(pageJs, context);
	return {
		posts,
		document,
		window: windowObj as { dispatchEvent: (event: MiniEvent) => void },
	};
}

function send(page: PagePosts, data: Record<string, unknown>): void {
	const event = new MiniEvent('message') as MiniEvent & { data: Record<string, unknown> };
	event.data = data;
	page.window.dispatchEvent(event);
}

const STEER = 'me explique também com base no readme';

describe('steer stays in the current turn', () => {
	it('paints the steer inside the assistant turn, not as a bottom user bubble', () => {
		const page = loadPage();
		send(page, {
			type: 'updateMessages',
			busy: true,
			messages: [
				{ role: 'user', content: 'como o CodeForge funciona?' },
				{ role: 'assistant', status: 'pending', content: '', liveStatus: 'Thinking' },
			],
			timeline: [
				{
					id: 'read-1',
					kind: 'tool',
					tool: 'read',
					label: 'read README.md',
					turn: 0,
					toolStatus: 'ok',
				},
				{
					id: 'steer-1',
					kind: 'steer',
					label: 'Steer',
					detail: STEER,
					turn: 0,
					toolStatus: 'ok',
				},
			],
		});
		const messages = page.document.getElementById('messages');
		expect(messages).toBeTruthy();
		const userBubbles = messages!.querySelectorAll('.msg.user');
		expect(userBubbles).toHaveLength(1);
		expect(userBubbles[0].textContent).toContain('como o CodeForge funciona?');
		expect(userBubbles[0].textContent).not.toContain(STEER);
		const assistant = messages!.querySelector('.msg.assistant');
		expect(assistant).toBeTruthy();
		const note = assistant!.querySelector('.steer-note');
		expect(note).toBeTruthy();
		expect(note!.textContent).toContain(STEER);
		expect(messages!.querySelectorAll('.msg').at(-1)?.classList.contains('assistant')).toBe(true);
		expect(messages!.querySelector('.restore-btn')).toBeNull();
	});

	it('does not append the steer as a trailing user message', () => {
		const src = fs.readFileSync(
			path.resolve(__dirname, '../../extensions/codeforge/src/views/chatView.ts'),
			'utf8'
		);
		const start = src.indexOf('private async enqueueSteering');
		const end = src.indexOf('private beginSteerRound');
		expect(start).toBeGreaterThan(-1);
		expect(end).toBeGreaterThan(start);
		const body = src.slice(start, end);
		expect(body).not.toContain("addMessage('user'");
		expect(body).not.toContain("appendMessage(this._currentSessionId, 'user'");
		expect(body).toContain("kind: 'steer'");
		expect(body).toContain("name: 'steer'");
	});

	it('restores a steer trace inside the turn timeline', () => {
		const session = {
			messages: [
				{ role: 'user', content: 'como o CodeForge funciona?', timestamp: '2026-12-27T17:00:00.000Z' },
				{ role: 'assistant', content: 'O CodeForge é um IDE.', timestamp: '2026-12-27T17:01:00.000Z' },
			],
			toolTraces: [
				{
					id: 'steer-1',
					name: 'steer',
					arguments: { text: STEER },
					output: STEER,
					success: true,
					durationMs: 0,
					timestamp: '2026-12-27T17:00:30.000Z',
					turn: 0,
				},
			],
			toolProtocol: [],
		} as unknown as ChatSession;
		const timeline = timelineFromSession(session, 0);
		expect(timeline.map(item => item.kind)).toEqual(['steer']);
		expect(timeline[0].detail).toBe(STEER);
		expect(timeline[0].turn).toBe(0);
	});

	it('puts tool cards back on the turn the steer was appended to', () => {
		const session = {
			messages: [
				{ role: 'user', content: 'primeira', timestamp: '2026-12-21T16:00:00.000Z' },
				{ role: 'assistant', content: 'ok', timestamp: '2026-12-21T16:01:00.000Z' },
				{ role: 'user', content: 'como o CodeForge funciona?', timestamp: '2026-12-27T17:13:31.000Z' },
				{ role: 'user', content: STEER, timestamp: '2026-12-27T17:15:00.000Z' },
				{ role: 'assistant', content: 'O CodeForge é um IDE.', timestamp: '2026-12-27T17:16:19.000Z' },
				{ role: 'user', content: 'de novo', timestamp: '2026-12-27T18:15:42.000Z' },
				{ role: 'user', content: 'nada ainda?', timestamp: '2026-12-27T18:17:11.000Z' },
				{ role: 'assistant', content: 'Segue a explicação.', timestamp: '2026-12-27T18:18:08.000Z' },
			],
			toolTraces: [
				{
					id: 'read-1',
					name: 'read',
					arguments: { path: 'README.md' },
					output: 'readme',
					success: true,
					durationMs: 4,
					timestamp: '2026-12-27T17:15:20.000Z',
					turn: 2,
				},
			],
			toolProtocol: [
				{
					turn: 2,
					role: 'assistant',
					content: 'Vou ler o README.',
					toolCalls: [{ id: 'read-1', type: 'function', function: { name: 'read', arguments: '{}' } }],
				},
				{ turn: 2, role: 'tool', content: 'readme', toolCallId: 'read-1', name: 'read' },
			],
		} as unknown as ChatSession;
		const restored = restoreSessionChat(session);
		expect(restored.messages.map(m => m.content)).toEqual([
			'primeira',
			'ok',
			'como o CodeForge funciona?',
			'O CodeForge é um IDE.',
			'de novo',
			'nada ainda?',
			'Segue a explicação.',
		]);
		expect(restored.lastTurn).toBe(3);
		const read = restored.timeline.find(item => item.tool === 'read');
		expect(read?.turn).toBe(1);
		expect(restored.timeline.find(item => item.detail === STEER)?.turn).toBe(1);
		expect(restored.timeline.find(item => item.kind === 'prose')?.turn).toBe(1);
	});

	it('keeps a later real question that was saved next to the previous user message', () => {
		const session = {
			messages: [
				{ role: 'user', content: 'me explique também com base no readme', timestamp: '2026-12-27T18:15:42.000Z' },
				{ role: 'user', content: 'só reniciei a tela agora, pode me explicar baseado no codigo?', timestamp: '2026-12-27T18:24:20.000Z' },
				{ role: 'assistant', content: 'O CodeForge é um IDE.', timestamp: '2026-12-27T18:26:49.000Z' },
				{ role: 'user', content: 'pode me dizer o que está no readme?', timestamp: '2026-12-27T18:27:51.000Z' },
				{ role: 'assistant', content: 'O README descreve o IDE.', timestamp: '2026-12-27T18:31:07.000Z' },
			],
			toolTraces: [
				{
					id: 'search-1',
					name: 'search',
					arguments: { pattern: 'index.html' },
					output: 'none',
					success: true,
					durationMs: 4,
					timestamp: '2026-12-27T18:30:08.000Z',
					turn: 2,
				},
			],
			toolProtocol: [],
		} as unknown as ChatSession;
		const restored = restoreSessionChat(session);
		expect(restored.messages.map(m => m.content)).toEqual([
			'me explique também com base no readme',
			'só reniciei a tela agora, pode me explicar baseado no codigo?',
			'O CodeForge é um IDE.',
			'pode me dizer o que está no readme?',
			'O README descreve o IDE.',
		]);
		expect(restored.timeline.some(item => item.kind === 'steer')).toBe(false);
		expect(restored.timeline.find(item => item.tool === 'search')?.turn).toBe(2);
	});

	it('maps a folded chat index back to the stored session index', () => {
		const messages = [
			{ role: 'user', content: 'primeira', timestamp: '2026-12-21T16:00:00.000Z' },
			{ role: 'assistant', content: 'ok', timestamp: '2026-12-21T16:01:00.000Z' },
			{ role: 'user', content: 'como o CodeForge funciona?', timestamp: '2026-12-27T17:13:31.000Z' },
			{ role: 'user', content: STEER, timestamp: '2026-12-27T17:15:00.000Z' },
			{ role: 'assistant', content: 'O CodeForge é um IDE.', timestamp: '2026-12-27T17:16:19.000Z' },
			{ role: 'user', content: 'de novo', timestamp: '2026-12-27T18:15:42.000Z' },
		];
		const hints = [{ turn: 2, timestamp: '2026-12-27T17:15:20.000Z' }];
		expect(storedIndexForVisibleMessage(messages, 4, hints)).toBe(5);
	});

	it('starts a new turn when a busy send arrives and the agent is idle', () => {
		const src = fs.readFileSync(
			path.resolve(__dirname, '../../extensions/codeforge/src/views/chatView.ts'),
			'utf8'
		);
		const start = src.indexOf('private async handleBusyMessage');
		const end = src.indexOf('private async interruptWith');
		expect(start).toBeGreaterThan(-1);
		expect(end).toBeGreaterThan(start);
		const body = src.slice(start, end);
		expect(body).toContain('if (!this._running)');
		expect(body).toContain('await this.handleUserMessage(text, mode)');
	});

	it('keeps a leftover trailing user bubble when no tool trace marks it as a steer', () => {
		const session = {
			messages: [
				{ role: 'user', content: 'como o CodeForge funciona?', timestamp: '2026-12-27T17:00:00.000Z' },
				{ role: 'user', content: STEER, timestamp: '2026-12-27T17:00:30.000Z' },
				{ role: 'assistant', content: 'O CodeForge é um IDE.', timestamp: '2026-12-27T17:01:00.000Z' },
			],
			toolTraces: [],
			toolProtocol: [],
		} as unknown as ChatSession;
		const restored = restoreSessionChat(session);
		expect(restored.messages.map(m => m.role)).toEqual(['user', 'user', 'assistant']);
		expect(restored.messages[1].content).toBe(STEER);
		expect(restored.lastTurn).toBe(1);
	});

	it('keeps the steer on the same user turn in the next history', () => {
		const history = llmVisibleHistory(
			[
				{ role: 'user', content: 'como o CodeForge funciona?' },
				{ role: 'assistant', content: 'O CodeForge é um IDE.' },
				{ role: 'user', content: 'próxima pergunta' },
				{ role: 'assistant', content: '', status: 'pending' },
			],
			[{ turn: 0, text: STEER }]
		);
		expect(history.map(m => m.role)).toEqual(['user', 'assistant']);
		expect(history[0].content).toContain('como o CodeForge funciona?');
		expect(history[0].content).toContain(STEER);
		expect(history.filter(m => m.role === 'user')).toHaveLength(1);
	});
});

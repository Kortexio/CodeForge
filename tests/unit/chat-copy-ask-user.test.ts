/**
 * Copy on a chat code block must copy the block text. ask_user must show the
 * question and choices in the chat page and post the chosen option back.
 */
import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';
import { getChatViewHtml } from '../../extensions/codeforge/src/views/chatViewHtml';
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

describe('chat copy and ask_user', () => {
	it('copies the code block text when Copy is clicked', () => {
		const page = loadPage();
		const code = 'COPY_ME_UNIQUE_42 = True';
		send(page, {
			type: 'updateMessages',
			busy: false,
			timeline: [],
			messages: [{ role: 'assistant', status: 'done', content: '```python\n' + code + '\n```' }],
		});
		const copy = page.document.querySelector('button.copy-code');
		expect(copy).toBeTruthy();
		(copy as MiniElement).click();
		const copied = page.posts.filter(p => p.type === 'copyText');
		expect(copied.length).toBeGreaterThan(0);
		expect(String(copied[copied.length - 1].text)).toContain(code);
		expect(copied[copied.length - 1].text).not.toBe('1');
		expect(copied[copied.length - 1].text).not.toBe('');
	});

	it('shows ask_user in the chat page and posts the chosen option', () => {
		const page = loadPage();
		send(page, {
			type: 'askUser',
			id: 'ask-9',
			question: 'Delete the table?',
			options: ['Yes', 'No'],
			multiple: false,
			allowFreeText: true,
		});
		const card = page.document.getElementById('askUserCard');
		expect(card).toBeTruthy();
		expect(card!.hidden).toBe(false);
		expect(card!.classList.contains('visible')).toBe(true);
		expect(page.document.getElementById('askUserQuestion')!.textContent).toBe('Delete the table?');
		const no = [...page.document.getElementById('askUserOptions')!.querySelectorAll('button')].find(
			b => b.textContent === 'No'
		);
		expect(no).toBeTruthy();
		no!.click();
		const answer = page.posts.find(p => p.type === 'askUserAnswer');
		expect(answer).toMatchObject({
			type: 'askUserAnswer',
			id: 'ask-9',
			dismissed: false,
			selected: ['No'],
		});
		expect(card!.hidden).toBe(true);
	});
});

/**
 * Running turn: finished steps fold into one closed group, the step in progress is drawn on its
 * own (last) row, and user bubbles show attachment chips. The changes file list starts closed.
 */
import * as vm from 'vm';
import { getChatViewHtml } from '../../extensions/codeforge/src/views/chatViewHtml';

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
const mainJs = [...html.matchAll(/<script nonce="test">([\s\S]*?)<\/script>/g)]
	.map(m => m[1])
	.find(s => s.includes('function turnToolsHtml'))!;

interface PageHelpers {
	turnToolsHtml(items: unknown[], opts: { collapse?: boolean; foldDone?: boolean }): string;
	runningRowsHtml(items: unknown[]): string;
	renderUserChips(chips: unknown): string;
}

/** DOM-free stand-in for the page globals. */
function domProxy(): object {
	const target = function () {};
	const p: object = new Proxy(target, {
		get: (_t, prop) => {
			if (prop === Symbol.toPrimitive) return () => '';
			if (prop === 'then') return undefined;
			if (prop === Symbol.iterator) return function* () {};
			return p;
		},
		apply: () => p,
		construct: () => p,
		set: () => true,
	});
	return p;
}

function page(): PageHelpers {
	const sandbox: Record<string, unknown> = {
		acquireVsCodeApi: () => domProxy(),
		document: domProxy(),
		window: domProxy(),
		navigator: domProxy(),
		localStorage: domProxy(),
		console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
		setTimeout: () => 0,
		clearTimeout: () => undefined,
		setInterval: () => 0,
		clearInterval: () => undefined,
		requestAnimationFrame: () => 0,
		cancelAnimationFrame: () => undefined,
	};
	try {
		new vm.Script(mainJs).runInContext(vm.createContext(sandbox));
	} catch {
		/* DOM-bound top-level code may throw under the proxy; the helpers are defined. */
	}
	return sandbox as unknown as PageHelpers;
}

const done = [
	{ id: 't1', kind: 'tool', tool: 'read', label: 'Reading src/a.ts', target: 'a.ts', toolStatus: 'ok', turn: 0 },
	{ id: 't2', kind: 'tool', tool: 'write', label: 'Writing src/b.ts', target: 'b.ts', toolStatus: 'ok', turn: 0 },
	{ id: 't3', kind: 'tool', tool: 'shell', label: 'Ran npm test', target: 'npm test', toolStatus: 'failed', turn: 0 },
];
const running = { id: 't4', kind: 'tool', tool: 'shell', label: 'Running npm run build', target: 'npm run build', toolStatus: 'running', turn: 0 };

describe('webview: running turn', () => {
	it('folds finished steps (writes and failures too) into one closed group', () => {
		const w = page();
		const out: string = w.turnToolsHtml(done, { collapse: true, foldDone: true });
		expect(out.startsWith('<details class="done-group">')).toBe(true);
		expect(out).not.toMatch(/<details class="done-group"[^>]*open/);
		expect(out).toContain('3 steps');
		const closeAt = out.lastIndexOf('</details>');
		for (const label of ['a.ts', 'b.ts', 'npm test']) expect(out.indexOf(label)).toBeLessThan(closeAt);
	});

	it('keeps an attention row outside the closed group', () => {
		const w = page();
		const attention = { id: 'e1', kind: 'checkpoint', label: 'Oracle red', attention: true, toolStatus: 'ok', turn: 0 };
		const out: string = w.turnToolsHtml([...done, attention], { collapse: true, foldDone: true });
		expect(out.indexOf('Oracle red')).toBeGreaterThan(out.lastIndexOf('</details>'));
	});

	it('draws the running step on its own row, apart from finished ones', () => {
		const w = page();
		const live: string = w.runningRowsHtml([...done, running]);
		expect(live.startsWith('<div class="turn-live">')).toBe(true);
		expect(live).toContain('npm run build');
		expect(live).not.toContain('b.ts');
		expect(w.runningRowsHtml(done)).toBe('');
	});

	it('a finished turn keeps the old layout (no done group)', () => {
		const w = page();
		const out: string = w.turnToolsHtml(done, { collapse: true });
		expect(out).not.toContain('done-group');
	});
});

describe('webview: user bubble chips', () => {
	it('renders one chip per attachment; only chips with a path open a file', () => {
		const w = page();
		const out: string = w.renderUserChips([
			{ label: 'src/order.ts', path: 'src/order.ts', kind: 'text' },
			{ label: 'snippet.txt', kind: 'text' },
		]);
		expect(out.match(/class="attach-chip msg-chip/g)).toHaveLength(2);
		expect(out).toContain('data-path="src/order.ts"');
		expect(out.match(/data-path=/g)).toHaveLength(1);
		expect(w.renderUserChips(undefined)).toBe('');
	});
});

describe('webview: changes bar', () => {
	it('the file list starts closed and opens with a class', () => {
		expect(html).toMatch(/\.changes-file-list \{ display: none;/);
		expect(html).toContain('.changes-file-list.open { display: flex; }');
		expect(mainJs).toContain('var changesListOpen = false;');
	});
});

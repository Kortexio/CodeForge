/**
 * Running turn: finished tools stay grouped in order (Read N completed), the step in progress
 * is drawn on its own (last) row, and user bubbles show attachment chips. The changes file list
 * starts closed.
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
	turnPaintHtml(items: unknown[], bodyInner: string, isPending: boolean, liveStatus: string): string;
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
	it('keeps finished tool groups in order (no one bag of N steps)', () => {
		const w = page();
		const out: string = w.turnToolsHtml(done, { collapse: true, foldDone: true });
		expect(out).not.toContain('done-group');
		expect(out).toContain('a.ts');
		expect(out).toContain('b.ts');
		expect(out).toContain('npm test');
	});

	it('keeps the assistant message between tool groups, after Thought', () => {
		const w = page();
		const out: string = w.turnToolsHtml(
			[
				{ id: 'th1', kind: 'thought', label: 'Thought', detail: 'Check the plan phases then read main.ts.', durationMs: 8000, toolStatus: 'ok', turn: 0 },
				{ id: 'r1', kind: 'tool', tool: 'read', label: 'Reading main.ts', target: 'main.ts', toolStatus: 'ok', turn: 0 },
				{ id: 'r2', kind: 'tool', tool: 'read', label: 'Reading plan.md', target: 'plan.md', toolStatus: 'ok', turn: 0 },
				{ id: 'p1', kind: 'prose', label: 'Baseline is green.', detail: 'Baseline is green.', toolStatus: 'ok', turn: 0 },
				{ id: 's1', kind: 'tool', tool: 'shell', label: 'Running command', target: 'npm test', toolStatus: 'ok', detail: 'ok', turn: 0 },
			],
			{ collapse: true, foldDone: true }
		);
		expect(out).toContain('Thought');
		expect(out).toContain('8s');
		expect(out).toContain('Check the plan phases');
		expect(out).toContain('Explored 2 files');
		expect(out).toContain('explore-line');
		expect(out).toContain('step-prose');
		expect(out).toContain('Baseline is green.');
		expect(out).toContain('shell-card');
		expect(out).toContain('npm test');
		expect(out.indexOf('Thought')).toBeLessThan(out.indexOf('Explored 2 files'));
		expect(out.indexOf('Explored 2 files')).toBeLessThan(out.indexOf('Baseline is green.'));
		expect(out.indexOf('Baseline is green.')).toBeLessThan(out.indexOf('shell-card'));
	});

	it('paints the action block before the body for a pending turn and a settled turn', () => {
		const w = page();
		const items = [
			{ id: 'th1', kind: 'thought', label: 'Thought', detail: 'Check the plan.', toolStatus: 'ok', turn: 0 },
			{ id: 'r1', kind: 'tool', tool: 'read', label: 'Reading main.ts', target: 'main.ts', toolStatus: 'ok', turn: 0 },
			{ id: 'r2', kind: 'tool', tool: 'read', label: 'Reading plan.md', target: 'plan.md', toolStatus: 'ok', turn: 0 },
			running,
		];
		const pending: string = w.turnPaintHtml(items, '<p>Answer</p>', true, 'Thinking');
		const settled: string = w.turnPaintHtml(
			items.filter(t => t !== running),
			'<p>Answer</p>',
			false,
			''
		);
		expect(pending.indexOf('turn-tools')).toBeLessThan(pending.indexOf('step-prose'));
		expect(pending).not.toContain('msg-body');
		expect(settled.indexOf('turn-tools')).toBeLessThan(settled.indexOf('msg-body'));
		for (const html of [pending, settled]) {
			expect(html.indexOf('Thought')).toBeLessThan(html.indexOf('Explored 2 files'));
		}
		expect(pending).toContain('npm run build');
		expect(pending).not.toContain('thinking-live');
		expect(settled).not.toContain('turn-live');
		expect(mainJs).toMatch(/function renderMessages[\s\S]*turnPaintHtml\(/);
		expect(mainJs).toMatch(/function patchLastMessage[\s\S]*turnPaintHtml\(/);
		expect(mainJs).not.toMatch(/node\.appendChild\(liveRows\)/);
	});

	it('folds several thought rows into one collapsed Thought', () => {
		const w = page();
		const out: string = w.turnToolsHtml(
			[
				{ id: 'th1', kind: 'thought', label: 'Thought', detail: 'First plan.', toolStatus: 'ok', turn: 0 },
				{ id: 'th2', kind: 'thought', label: 'Thought', detail: 'Second plan.', toolStatus: 'ok', turn: 0 },
				{ id: 'r1', kind: 'tool', tool: 'read', label: 'Reading main.ts', target: 'main.ts', toolStatus: 'ok', turn: 0 },
			],
			{ collapse: true }
		);
		expect((out.match(/class="step-row thought"/g) || []).length).toBe(1);
		expect(out).toContain('First plan.');
		expect(out).toContain('Second plan.');
		expect(out).toContain('<details class="step-row thought"');
		expect(out).not.toMatch(/<details class="step-row thought"[^>]* open/);
	});

	it('keeps an attention row outside the closed group', () => {
		const w = page();
		const attention = { id: 'e1', kind: 'checkpoint', label: 'Oracle red', attention: true, toolStatus: 'ok', turn: 0 };
		const out: string = w.turnToolsHtml([...done, attention], { collapse: true, foldDone: true });
		expect(out.indexOf('Oracle red')).toBeGreaterThan(out.lastIndexOf('</details>'));
	});

	it('shows a failed tool as a normal action row, without the error text or a red mark', () => {
		const w = page();
		const out: string = w.turnToolsHtml(
			[
				{
					id: 'f1',
					kind: 'tool',
					tool: 'read',
					label: 'Reading plan.md',
					target: 'plan.md',
					toolStatus: 'failed',
					detail: 'FILE_NOT_FOUND: plan.md\nDid you mean one of these?\n- other.md',
					turn: 0,
				},
			],
			{ collapse: true }
		);
		expect(out).toContain('Read');
		expect(out).toContain('plan.md');
		expect(out).not.toContain('FILE_NOT_FOUND');
		expect(out).not.toContain('Did you mean');
		expect(out).not.toContain('✕');
		expect(out).not.toContain('failed');
		expect(out).not.toContain('err-lead');
		expect(html).not.toMatch(/\.step-row\.failed/);
		const read: string = w.turnToolsHtml(
			[
				{
					id: 'r1',
					kind: 'tool',
					tool: 'read',
					label: 'Reading latest.md',
					target: 'latest.md',
					toolStatus: 'ok',
					detail: 'FILE latest.md lines 1-41/41\n1|---',
					turn: 0,
				},
			],
			{ collapse: true }
		);
		expect(read).toContain('latest.md');
		expect(read).not.toMatch(/<details[^>]*\sopen/);
		expect(html).toContain('.step-row:not([open]) > .body { display: none; }');
	});

	it('a running command card shows the command, not the argument JSON', () => {
		const w = page();
		const out: string = w.turnToolsHtml(
			[
				{
					id: 's1',
					kind: 'tool',
					tool: 'shell',
					label: 'Running command',
					description: 'Show npm version',
					target: 'npm -v',
					toolStatus: 'running',
					detail: '{"command":"npm -v","description":"Show npm version"}',
					turn: 0,
				},
			],
			{ collapse: true }
		);
		expect(out).toContain('shell-card');
		expect(out).toContain('Show npm version');
		expect(out).toContain('npm -v');
		expect(out).not.toContain('{"command"');
		expect(out).not.toContain('shell-output');
	});

	it('draws the running step on its own row, apart from finished ones', () => {
		const w = page();
		const live: string = w.runningRowsHtml([...done, running]);
		expect(live.startsWith('<div class="turn-live">')).toBe(true);
		expect(live).toContain('npm run build');
		expect(live).not.toContain('b.ts');
		expect(live).not.toContain('{"command"');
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

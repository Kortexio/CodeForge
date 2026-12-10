/**
 * Chat activity: harness bookkeeping folds into one closed group per turn; tool rows and
 * attention checkpoints stay visible. Also: the webview script compiles, and a failing script
 * shows a visible line instead of a dead chat.
 */
import * as vm from 'vm';
import { isHarnessActivity } from '../../extensions/codeforge/src/agent/activityUi';
import { getChatViewHtml } from '../../extensions/codeforge/src/views/chatViewHtml';

describe('isHarnessActivity', () => {
	it('folds phase, context, thinking and protocol', () => {
		for (const kind of ['context', 'thinking', 'protocol']) {
			expect(isHarnessActivity({ kind })).toBe(true);
		}
	});

	it('keeps compaction as a visible divider (Codex/Cline), not folded into Harness', () => {
		expect(isHarnessActivity({ kind: 'compact' })).toBe(false);
	});

	it('keeps thought and user-facing prose visible (Cursor timeline)', () => {
		expect(isHarnessActivity({ kind: 'thought' })).toBe(false);
		expect(isHarnessActivity({ kind: 'prose' })).toBe(false);
	});

	it('folds plain checkpoints, keeps tool rows visible', () => {
		expect(isHarnessActivity({ kind: 'checkpoint' })).toBe(true);
		expect(isHarnessActivity({ kind: 'tool' })).toBe(false);
	});

	it('keeps a checkpoint marked attention visible (oracle red, model error, truncation stop)', () => {
		expect(isHarnessActivity({ kind: 'checkpoint', attention: true })).toBe(false);
	});
});

const assets = {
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
};

const html = getChatViewHtml(assets);
const inlineScripts = [...html.matchAll(/<script nonce="test">([\s\S]*?)<\/script>/g)].map(m => m[1]!);
const mainJs = inlineScripts.find(s => s.includes('function turnToolsHtml'))!;
const errorJs = inlineScripts.find(s => s.includes("addEventListener('error'"))!;

/** A callable Proxy that accepts any DOM call. Lets the page script run without a DOM. */
function stub(): any {
	const target = function () {};
	const p: any = new Proxy(target, {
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

/**
 * Runs the page script in a vm context. Top-level function declarations exist before any
 * statement runs, so the helpers stay callable even if the DOM-bound code throws.
 */
function loadPageScript(js: string): Record<string, any> {
	const sandbox: Record<string, unknown> = {
		acquireVsCodeApi: () => stub(),
		document: stub(),
		window: stub(),
		navigator: stub(),
		localStorage: stub(),
		console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
		setTimeout: () => 0,
		clearTimeout: () => undefined,
		setInterval: () => 0,
		clearInterval: () => undefined,
		requestAnimationFrame: () => 0,
		cancelAnimationFrame: () => undefined,
	};
	const ctx = vm.createContext(sandbox);
	try {
		new vm.Script(js).runInContext(ctx);
	} catch {
		/* DOM-bound top-level code may throw under the stub; the helpers are already defined. */
	}
	return sandbox;
}

describe('webview: harness fold', () => {
	it('the page script compiles', () => {
		expect(mainJs.length).toBeGreaterThan(1000);
		expect(() => new vm.Script(mainJs)).not.toThrow();
	});

	it('folds harness steps into a closed group and keeps tool rows and failures outside it', () => {
		const w = loadPageScript(mainJs);
		const items = [
			{ id: 'phase-1', kind: 'context', label: 'Lean context (step 1)', harness: true, toolStatus: 'ok', turn: 0 },
			{ id: 'tool-1', kind: 'tool', tool: 'read', label: 'Reading src/a.ts', target: 'a.ts', path: 'src/a.ts', harness: false, toolStatus: 'ok', turn: 0 },
			{ id: 'err-1', kind: 'checkpoint', label: 'LLM error 500', attention: true, harness: false, toolStatus: 'ok', turn: 0 },
		];
		const out: string = w.turnToolsHtml(items, { collapse: true });
		expect(out.startsWith('<details class="harness-group">')).toBe(true);
		expect(out).toContain('Harness · 1 step');
		expect(out).not.toMatch(/<details class="harness-group"[^>]*open/);
		const closeAt = out.indexOf('</details>');
		expect(out.indexOf('Lean context')).toBeLessThan(closeAt);
		expect(out.indexOf('Reading')).toBeGreaterThan(closeAt);
		expect(out.indexOf('LLM error')).toBeGreaterThan(closeAt);
	});

	it('shows no group when the turn has no harness steps', () => {
		const w = loadPageScript(mainJs);
		const out: string = w.turnToolsHtml(
			[{ id: 'tool-1', kind: 'tool', tool: 'read', label: 'Reading src/a.ts', target: 'a.ts', harness: false, toolStatus: 'ok', turn: 0 }],
			{ collapse: true }
		);
		expect(out).not.toContain('harness-group');
		expect(out).toContain('a.ts');
	});

	it('renders compaction as a Context compacted divider outside the harness group', () => {
		const w = loadPageScript(mainJs);
		const out: string = w.turnToolsHtml(
			[
				{ id: 'phase-1', kind: 'thinking', label: 'Thinking…', harness: true, toolStatus: 'ok', turn: 0 },
				{
					id: 'phase:compact',
					kind: 'compact',
					label: 'Context compacted',
					harness: false,
					toolStatus: 'ok',
					turn: 0,
				},
				{
					id: 'tool-1',
					kind: 'tool',
					tool: 'read',
					label: 'Reading src/a.ts',
					target: 'a.ts',
					harness: false,
					toolStatus: 'ok',
					turn: 0,
				},
			],
			{ collapse: true }
		);
		expect(out).toContain('harness-group');
		expect(out).toContain('compact-divider');
		expect(out).toContain('Context compacted');
		expect(out).not.toMatch(/Hard compact|Mid compact|Soft compact|Prior context/i);
		const dividerAt = out.indexOf('compact-divider');
		const harnessClose = out.indexOf('</details>');
		expect(dividerAt).toBeGreaterThan(harnessClose);
	});

	it('hides a plain noise checkpoint but never an attention one with the same label', () => {
		const w = loadPageScript(mainJs);
		const plain: string = w.turnToolsHtml(
			[{ id: 'n-1', kind: 'checkpoint', label: 'LLM error 500', harness: true, toolStatus: 'ok', turn: 0 }],
			{ collapse: true }
		);
		expect(plain).not.toContain('LLM error');
		const flagged: string = w.turnToolsHtml(
			[{ id: 'n-2', kind: 'checkpoint', label: 'LLM error 500', attention: true, harness: false, toolStatus: 'ok', turn: 0 }],
			{ collapse: true }
		);
		expect(flagged).toContain('LLM error');
		expect(flagged).not.toContain('harness-group');
	});
});

describe('webview: script error banner', () => {
	it('shows one visible line when a later script fails', () => {
		const listeners: Record<string, Array<(e: { message: string }) => void>> = {};
		const created: Array<Record<string, any>> = [];
		const body = {
			children: [] as unknown[],
			appendChild(n: unknown) {
				this.children.push(n);
				return n;
			},
		};
		const doc = {
			body,
			documentElement: body,
			getElementById: () => null,
			createElement(tag: string) {
				const el: Record<string, any> = { tagName: tag, style: {}, textContent: '', id: '', setAttribute() {} };
				created.push(el);
				return el;
			},
		};
		const win = {
			addEventListener(type: string, fn: (e: { message: string }) => void) {
				(listeners[type] ??= []).push(fn);
			},
		};
		vm.runInContext(errorJs, vm.createContext({ document: doc, window: win }));
		for (const fn of listeners['error'] ?? []) fn({ message: 'Invalid or unexpected token' });
		const banner = created.find(el => el.id === 'scriptError');
		expect(banner).toBeDefined();
		expect(banner!.textContent).toContain('Invalid or unexpected token');
		expect(body.children).toContain(banner);
	});
});

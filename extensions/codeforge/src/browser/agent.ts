/**
 * Agent browser tools. Playwright ships with the CodeForge extension and opens
 * Chromium for any workspace. Do not add Playwright to the user project.
 */

import * as fs from 'fs/promises';
import * as vscode from 'vscode';
import { readAiPref } from '../settings/agentPrefs';
import { getArtifactStore } from '../storage/artifacts';
import { describeScreenshotPng } from './frameStats';
import {
	CANVAS_FRAME_NOTE,
	formatActionWithObservation,
	formatPageState,
	preferLoopbackHostname,
	type PageState,
} from './observe';
import {
	activePage,
	captureState,
	clickTarget,
	closeTab,
	ensurePage,
	fillTarget,
	headlessFromEnv,
	listTabs,
	loadPlaywright,
	openTab,
	publishMirror,
	refreshRefs,
	rememberPlaywrightMissing,
	resetBrowserSession,
	stashVision,
	switchTab,
} from './session';

export interface BrowserSnapshot {
	url: string;
	title: string;
	text: string;
	issues?: string;
	refs?: string;
}

export function browserHeadless(): boolean {
	if (headlessFromEnv()) return true;
	try {
		return readAiPref<boolean>('browserHeadless', false) === true;
	} catch {
		return false;
	}
}

export async function warnIfPlaywrightMissing(): Promise<void> {
	try {
		await loadPlaywright();
	} catch (err) {
		if (!rememberPlaywrightMissing()) return;
		const message = err instanceof Error ? err.message : String(err);
		try {
			void vscode.window.showWarningMessage(message);
		} catch {
			/* headless */
		}
	}
}

function delay(ms: number): Promise<void> {
	return new Promise(resolve => setTimeout(resolve, ms));
}

async function page() {
	return ensurePage(browserHeadless());
}

export async function browserNavigate(url: string): Promise<string> {
	const target = preferLoopbackHostname(url);
	const p = await page();
	const before = await captureState().catch(
		(): PageState => ({ url: '', title: '', text: '' })
	);
	await p.goto(target, { waitUntil: 'domcontentloaded', timeout: 45_000 });
	await delay(200);
	const after = await captureState();
	const refs = await refreshRefs(p);
	await publishMirror();
	const body = formatActionWithObservation({
		actionLine: `Navigated to ${after.url} — title: ${after.title}`,
		before,
		after,
		warnIfUnchanged: false,
	});
	return refs ? `${body}\n\n${refs}` : body;
}

export async function browserSnapshot(): Promise<BrowserSnapshot> {
	const p = await page();
	const state = await captureState();
	const refs = await refreshRefs(p);
	return {
		url: state.url,
		title: state.title,
		text: state.text,
		issues: state.issues,
		refs,
	};
}

export async function browserClick(selector: string): Promise<string> {
	const p = await page();
	const before = await captureState();
	await clickTarget(p, selector);
	await delay(350);
	const after = await captureState();
	await publishMirror();
	return formatActionWithObservation({
		actionLine: `Clicked ${selector}.`,
		before,
		after,
		warnIfUnchanged: true,
	});
}

export async function browserType(selector: string, text: string): Promise<string> {
	const p = await page();
	const before = await captureState();
	await fillTarget(p, selector, text);
	await delay(200);
	const after = await captureState();
	await publishMirror();
	return formatActionWithObservation({
		actionLine: `Typed into ${selector}.`,
		before,
		after,
		warnIfUnchanged: true,
	});
}

export async function browserScreenshot(sessionId?: string): Promise<string> {
	const p = await page();
	const buf = await p.screenshot({ fullPage: false, type: 'png' });
	stashVision(buf);
	const artifact = await getArtifactStore().create(
		'screenshot',
		`browser-${Date.now()}.png`,
		buf,
		sessionId
	);
	await publishMirror(buf);
	const after = await captureState();
	return [
		`Screenshot saved as artifact ${artifact.id} (${artifact.bytes} bytes) at ${artifact.path}`,
		describeScreenshotPng(buf),
		CANVAS_FRAME_NOTE,
		'',
		'### After (page state)',
		formatPageState(after, 4000),
	].join('\n');
}

const KEY_ALIASES: Record<string, string> = {
	space: 'Space',
	enter: 'Enter',
	return: 'Enter',
	esc: 'Escape',
	escape: 'Escape',
	up: 'ArrowUp',
	down: 'ArrowDown',
	left: 'ArrowLeft',
	right: 'ArrowRight',
	tab: 'Tab',
	backspace: 'Backspace',
	shift: 'Shift',
	ctrl: 'Control',
	control: 'Control',
	alt: 'Alt',
	meta: 'Meta',
};

/** Playwright key name. Single characters pass through (`w`, `a`, `s`, `d`). */
export function normalizeBrowserKey(raw: string): string {
	const text = raw.trim();
	if (!text || /[\r\n]/.test(text) || text.length > 40) return '';
	const alias = KEY_ALIASES[text.toLowerCase()];
	if (alias) return alias;
	return text;
}

/** Click the canvas so the page gets a user gesture and the element has focus. */
async function focusCanvas(p: Awaited<ReturnType<typeof page>>): Promise<void> {
	try {
		const canvas = p.locator?.('canvas');
		if (!canvas) return;
		if (canvas.click) {
			await canvas.click();
			return;
		}
		await canvas.focus();
	} catch {
		/* no canvas, or the click is unsupported */
	}
}

function inputObservation(actionLine: string, before: PageState, after: PageState): string {
	return [
		formatActionWithObservation({
			actionLine,
			before,
			after,
			warnIfUnchanged: false,
		}),
		'A canvas or WebGL game does not change this text when the picture changes. Call browser_screenshot to see the frame.',
	].join('\n');
}

export async function browserKey(
	rawKey: string,
	opts?: { action?: string; times?: number; holdMs?: number }
): Promise<string> {
	const key = normalizeBrowserKey(rawKey);
	if (!key) return 'Error: key is required (Enter, Space, Escape, ArrowUp, or a character such as w).';
	const p = await page();
	if (!p.keyboard?.press) throw new Error('This Playwright build has no keyboard');
	const action = (opts?.action ?? 'press').trim().toLowerCase();
	const times = Math.min(30, Math.max(1, Math.floor(Number(opts?.times ?? 1) || 1)));
	const hold = Math.min(3000, Math.max(0, Math.floor(Number(opts?.holdMs ?? 200) || 0)));
	const before = await captureState();
	await focusCanvas(p);
	if (action === 'down') {
		if (!p.keyboard.down) throw new Error('This Playwright build has no keyboard.down');
		await p.keyboard.down(key);
	} else if (action === 'up') {
		if (!p.keyboard.up) throw new Error('This Playwright build has no keyboard.up');
		await p.keyboard.up(key);
	} else if (action === 'hold') {
		if (!p.keyboard.down || !p.keyboard.up) throw new Error('This Playwright build has no keyboard hold');
		await p.keyboard.down(key);
		await delay(hold);
		await p.keyboard.up(key);
	} else if (action === 'press') {
		// A keydown+keyup in the same tick never reaches a game loop that polls held keys.
		const dwell = 400;
		if (!p.keyboard.down || !p.keyboard.up) {
			for (let i = 0; i < times; i++) {
				await p.keyboard.press(key);
				if (i + 1 < times) await delay(40);
			}
		} else {
			for (let i = 0; i < times; i++) {
				await p.keyboard.down(key);
				await delay(dwell);
				await p.keyboard.up(key);
				if (i + 1 < times) await delay(40);
			}
		}
	} else {
		return `Error: unknown key action ${action}. Use press, down, up, or hold.`;
	}
	await delay(120);
	const after = await captureState();
	const detail =
		action === 'hold'
			? `Held ${key} for ${hold} ms.`
			: action === 'press' && times > 1
				? `Pressed ${key} ${times} times.`
				: `Key ${action} ${key}.`;
	return inputObservation(detail, before, after);
}

type MouseButton = 'left' | 'right' | 'middle';

function mouseButton(raw: string | undefined): MouseButton {
	const b = (raw ?? 'left').trim().toLowerCase();
	if (b === 'right' || b === 'middle') return b;
	return 'left';
}

export async function browserMouse(opts: {
	action?: string;
	x?: number;
	y?: number;
	toX?: number;
	toY?: number;
	button?: string;
	dx?: number;
	dy?: number;
}): Promise<string> {
	const p = await page();
	const mouse = p.mouse;
	if (!mouse?.click || !mouse.move || !mouse.down || !mouse.up) {
		throw new Error('This Playwright build has no mouse');
	}
	const action = (opts.action ?? 'click').trim().toLowerCase();
	const button = mouseButton(opts.button);
	const x = Number(opts.x);
	const y = Number(opts.y);
	const needsPoint = action !== 'wheel';
	if (needsPoint && (!Number.isFinite(x) || !Number.isFinite(y))) {
		return 'Error: x and y are required viewport pixels.';
	}
	const before = await captureState();
	if (action === 'move') {
		await mouse.move(x, y);
	} else if (action === 'down') {
		await mouse.move(x, y);
		await mouse.down({ button });
	} else if (action === 'up') {
		await mouse.move(x, y);
		await mouse.up({ button });
	} else if (action === 'click') {
		await mouse.click(x, y, { button });
	} else if (action === 'drag') {
		const toX = Number(opts.toX);
		const toY = Number(opts.toY);
		if (!Number.isFinite(toX) || !Number.isFinite(toY)) return 'Error: drag needs to_x and to_y.';
		await mouse.move(x, y);
		await mouse.down({ button });
		await mouse.move(toX, toY);
		await mouse.up({ button });
	} else if (action === 'wheel') {
		if (!mouse.wheel) throw new Error('This Playwright build has no mouse.wheel');
		if (Number.isFinite(x) && Number.isFinite(y)) await mouse.move(x, y);
		await mouse.wheel(Number(opts.dx) || 0, Number(opts.dy) || 0);
	} else {
		return `Error: unknown mouse action ${action}. Use click, move, down, up, drag, or wheel.`;
	}
	await delay(120);
	const after = await captureState();
	const where = Number.isFinite(x) && Number.isFinite(y) ? ` at ${Math.round(x)},${Math.round(y)}` : '';
	return inputObservation(`Mouse ${action}${where} (${button}).`, before, after);
}

export async function browserHover(selector: string): Promise<string> {
	const p = await page();
	const before = await captureState();
	if (!p.hover) throw new Error('This Playwright build has no hover');
	await p.hover(selector);
	await delay(150);
	const after = await captureState();
	return formatActionWithObservation({
		actionLine: `Hovered ${selector}.`,
		before,
		after,
		warnIfUnchanged: false,
	});
}

export async function browserTabs(action: string, id?: string): Promise<string> {
	const act = action.trim().toLowerCase();
	if (act === 'list' || !act) {
		await page();
		return listTabs().join('\n') || '(no tabs)';
	}
	if (act === 'new') {
		const created = await openTab(browserHeadless());
		await publishMirror();
		return `Opened ${created}`;
	}
	if (act === 'switch') {
		if (!id) return 'Error: id is required to switch tabs';
		await switchTab(id);
		const after = await captureState();
		await publishMirror();
		return `Switched to ${id}.\n\n### After (page state)\n${formatPageState(after, 2000)}`;
	}
	if (act === 'close') {
		if (!id) return 'Error: id is required to close a tab';
		await closeTab(id);
		return `Closed ${id}`;
	}
	return `Error: unknown tabs action ${action}`;
}

export async function browserClose(): Promise<string> {
	await resetBrowserSession();
	return 'Browser closed.';
}

export function browserHasPage(): boolean {
	return activePage() !== null;
}

/** Persist a text snapshot as an artifact (no browser required). */
export async function saveTextSnapshot(name: string, content: string, sessionId?: string): Promise<string> {
	const artifact = await getArtifactStore().create('snapshot', name, content, sessionId);
	await fs.access(artifact.path);
	return `Saved snapshot artifact ${artifact.id}`;
}

export function formatSnapshotForModel(snap: BrowserSnapshot): string {
	const state: PageState = { url: snap.url, title: snap.title, text: snap.text, issues: snap.issues };
	return `URL: ${snap.url}\nTitle: ${snap.title}\n\n${formatPageState(state)}\n\n(Snapshot is the source of truth for the next click/type. Canvas pixels are in browser_screenshot.)`;
}

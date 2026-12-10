/**
 * Drive the in-IDE browser (WebContentsView + CDP) through workbench LM tools.
 * The Agent keeps browser_* names; this module does not launch Chromium.
 */

import * as vscode from 'vscode';
import {
	collectIssueLinesFromSummary,
	formatActionWithObservation,
	preferLoopbackHostname,
	type PageState,
} from './observe';

const MISSING =
	'Integrated browser tools are unavailable. Enable the in-IDE browser (workbench.browser.enableChatTools). Do not install Playwright in the workspace.';

export type WorkbenchInvoker = (name: string, input: Record<string, unknown>) => Promise<string>;

let pageId: string | undefined;
let lastState: PageState = { url: '', title: '', text: '' };
let invokerOverride: WorkbenchInvoker | undefined;

export function setWorkbenchInvokerForTests(invoker: WorkbenchInvoker | undefined): void {
	invokerOverride = invoker;
	pageId = undefined;
	lastState = { url: '', title: '', text: '' };
}

function textFromToolResult(result: vscode.LanguageModelToolResult): string {
	const parts = result.content ?? [];
	return parts
		.map(part => {
			if (part instanceof vscode.LanguageModelTextPart) return part.value;
			const value = (part as { value?: unknown }).value;
			return typeof value === 'string' ? value : '';
		})
		.join('');
}

async function invoke(name: string, input: Record<string, unknown>): Promise<string> {
	if (invokerOverride) return invokerOverride(name, input);
	const lm = vscode.lm;
	if (!lm?.invokeTool) throw new Error(MISSING);
	try {
		const result = await lm.invokeTool(name, {
			input,
			toolInvocationToken: undefined,
		});
		return textFromToolResult(result);
	} catch (err) {
		const msg = err instanceof Error ? err.message : String(err);
		if (/not found|unknown tool|not (?:a )?registered|enableChatTools|unavailable/i.test(msg)) {
			throw new Error(MISSING);
		}
		throw err;
	}
}

function rememberPage(text: string): void {
	const match =
		text.match(/Page ID:\s*(\S+)/i) ??
		text.match(/-\s*\[([^\]]+)\].*\(active\)/i) ??
		text.match(/-\s*\[([^\]]+)\]/);
	if (match) pageId = match[1];
}

function stateFromSummary(summary: string, urlHint?: string): PageState {
	const url =
		summary.match(/^URL:\s*(\S+)/m)?.[1] ??
		summary.match(/https?:\/\/\S+/)?.[0] ??
		urlHint ??
		lastState.url;
	const titleLine =
		summary.match(/^(?:Page Title|Title):\s*(.+)$/m)?.[1]?.trim() ?? lastState.title;
	const issues = collectIssueLinesFromSummary(summary);
	return { url, title: titleLine, text: summary, issues: issues || undefined };
}

async function readPage(urlHint?: string): Promise<PageState> {
	if (!pageId) throw new Error('No in-IDE browser page. Call browser_navigate first.');
	const summary = await invoke('read_page', { pageId });
	const state = stateFromSummary(summary, urlHint);
	lastState = state;
	return state;
}

function targetArgs(selector: string): Record<string, string> {
	if (selector.startsWith('@')) {
		return { ref: selector.slice(1), element: selector };
	}
	return { selector, element: selector };
}

export async function navigate(url: string): Promise<string> {
	const target = preferLoopbackHostname(url);
	const before = lastState;
	const opened = pageId
		? await invoke('navigate_page', { pageId, type: 'url', url: target })
		: await invoke('open_browser_page', { url: target });
	rememberPage(opened);
	if (!pageId) {
		try {
			rememberPage(await invoke('list_browser_pages', {}));
		} catch {
			/* open may have failed before a page existed */
		}
	}
	if (!pageId) {
		throw new Error('The in-IDE browser did not return a page id.');
	}
	const after = await readPage(target);
	return formatActionWithObservation({
		actionLine: `Navigated to ${after.url || target} — title: ${after.title}`,
		before,
		after,
		warnIfUnchanged: false,
	});
}

export async function snapshot(): Promise<PageState & { refs?: string }> {
	const state = await readPage();
	return { ...state, refs: state.text };
}

export async function click(selector: string): Promise<string> {
	if (!pageId) throw new Error('No in-IDE browser page. Call browser_navigate first.');
	const before = lastState;
	await invoke('click_element', { pageId, ...targetArgs(selector) });
	const after = await readPage();
	return formatActionWithObservation({
		actionLine: `Clicked ${selector}.`,
		before,
		after,
		warnIfUnchanged: true,
	});
}

export async function typeInto(selector: string, text: string): Promise<string> {
	if (!pageId) throw new Error('No in-IDE browser page. Call browser_navigate first.');
	const before = lastState;
	await invoke('type_in_page', { pageId, text, ...targetArgs(selector) });
	const after = await readPage();
	return formatActionWithObservation({
		actionLine: `Typed into ${selector}.`,
		before,
		after,
		warnIfUnchanged: true,
	});
}

export async function hover(selector: string): Promise<string> {
	if (!pageId) throw new Error('No in-IDE browser page. Call browser_navigate first.');
	const before = lastState;
	await invoke('hover_element', { pageId, ...targetArgs(selector) });
	const after = await readPage();
	return formatActionWithObservation({
		actionLine: `Hovered ${selector}.`,
		before,
		after,
		warnIfUnchanged: false,
	});
}

export async function screenshot(): Promise<string> {
	if (!pageId) throw new Error('No in-IDE browser page. Call browser_navigate first.');
	const before = lastState;
	const shot = await invoke('screenshot_page', { pageId });
	const after = await readPage();
	return formatActionWithObservation({
		actionLine: shot.trim() || 'Captured the in-IDE browser page.',
		before,
		after,
		warnIfUnchanged: false,
	});
}

export async function listPages(): Promise<string> {
	const listed = await invoke('list_browser_pages', {});
	return listed.trim() || '(no in-IDE browser pages)';
}

export async function integratedBrowserReady(): Promise<boolean> {
	try {
		if (!vscode.lm?.invokeTool) return false;
		if (vscode.workspace.getConfiguration('workbench.browser').get<boolean>('enableChatTools') === false) {
			return false;
		}
		const names = new Set((vscode.lm.tools ?? []).map(tool => tool.name));
		if (names.has('navigate_page') && names.has('open_browser_page')) return true;
		// Workbench internal tools often stay off vscode.lm.tools when MCP tools fill the list.
		return true;
	} catch {
		return false;
	}
}

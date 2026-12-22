/**
 * Drive the in-IDE browser (WebContentsView + CDP) through workbench LM tools.
 * The Agent keeps browser_* names; this module does not launch Chromium.
 */

import * as vscode from 'vscode';
import { getArtifactStore } from '../storage/artifacts';
import { setPendingVision } from './visionHandoff';
import {
	CANVAS_FRAME_NOTE,
	collectIssueLinesFromSummary,
	formatActionWithObservation,
	preferLoopbackHostname,
	type PageState,
} from './observe';

const MISSING =
	'Integrated browser tools are unavailable. Enable the in-IDE browser (workbench.browser.enableChatTools). Do not install Playwright in the workspace.';

export type WorkbenchToolResult = {
	text: string;
	image?: { mime: string; data: Uint8Array };
};

export type WorkbenchInvoker = (
	name: string,
	input: Record<string, unknown>
) => Promise<string | WorkbenchToolResult>;

/** A missing workbench tool. A missing page id is a different error and must stay visible. */
export function isMissingBrowserToolError(message: string): boolean {
	if (/page ["'][^"']+["'] not found/i.test(message)) return false;
	if (/no browser page found/i.test(message)) return false;
	if (/no page id provided/i.test(message)) return false;
	return /unknown tool|not (?:a )?registered|enableChatTools|tool .* not found|\bunavailable\b/i.test(
		message
	);
}

let pageId: string | undefined;
let lastState: PageState = { url: '', title: '', text: '' };
let invokerOverride: WorkbenchInvoker | undefined;

export function setWorkbenchInvokerForTests(invoker: WorkbenchInvoker | undefined): void {
	invokerOverride = invoker;
	pageId = undefined;
	lastState = { url: '', title: '', text: '' };
}

function asToolResult(raw: string | WorkbenchToolResult): WorkbenchToolResult {
	return typeof raw === 'string' ? { text: raw } : raw;
}

export function toolResultFromParts(
	parts: ReadonlyArray<{ value?: unknown; mimeType?: string; data?: Uint8Array }>
): WorkbenchToolResult {
	let text = '';
	let image: WorkbenchToolResult['image'];
	for (const part of parts) {
		if (typeof part.value === 'string') {
			text += part.value;
			continue;
		}
		const mime = part.mimeType;
		const data = part.data;
		if (!image && mime?.startsWith('image/') && data && data.byteLength > 0) {
			image = { mime, data };
		}
	}
	return { text, image };
}

function textFromToolResult(result: vscode.LanguageModelToolResult): WorkbenchToolResult {
	const parts = result.content ?? [];
	return toolResultFromParts(
		parts.map(part => {
			if (part instanceof vscode.LanguageModelTextPart) return { value: part.value };
			const dataPart = part as { mimeType?: string; data?: Uint8Array; value?: unknown };
			return {
				value: typeof dataPart.value === 'string' ? dataPart.value : undefined,
				mimeType: dataPart.mimeType,
				data: dataPart.data,
			};
		})
	);
}

async function invoke(name: string, input: Record<string, unknown>): Promise<WorkbenchToolResult> {
	if (invokerOverride) return asToolResult(await invokerOverride(name, input));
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
		if (isMissingBrowserToolError(msg)) throw new Error(MISSING);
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
	const summary = (await invoke('read_page', { pageId })).text;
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

async function openOrNavigate(target: string): Promise<string> {
	if (!pageId) {
		try {
			rememberPage((await invoke('list_browser_pages', {})).text);
		} catch {
			/* no pages yet */
		}
	}
	try {
		const opened = pageId
			? await invoke('navigate_page', { pageId, type: 'url', url: target })
			: await invoke('open_browser_page', { url: target });
		return opened.text;
	} catch (err) {
		const msg = err instanceof Error ? err.message : String(err);
		if (!pageId || !/not found/i.test(msg)) throw err;
		pageId = undefined;
		return (await invoke('open_browser_page', { url: target })).text;
	}
}

export async function navigate(url: string): Promise<string> {
	const target = preferLoopbackHostname(url);
	const before = lastState;
	const opened = await openOrNavigate(target);
	rememberPage(opened);
	if (!pageId) {
		try {
			rememberPage((await invoke('list_browser_pages', {})).text);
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

export async function screenshot(sessionId?: string): Promise<string> {
	if (!pageId) throw new Error('No in-IDE browser page. Call browser_navigate first.');
	const before = lastState;
	const shot = await invoke('screenshot_page', { pageId });
	const lines: string[] = [];
	if (shot.image) {
		const dataUrl = `data:${shot.image.mime};base64,${Buffer.from(shot.image.data).toString('base64')}`;
		setPendingVision(dataUrl);
		try {
			const artifact = await getArtifactStore().create(
				'screenshot',
				`browser-${Date.now()}.jpg`,
				Buffer.from(shot.image.data),
				sessionId
			);
			lines.push(
				`Captured the in-IDE browser page (${shot.image.mime}, ${shot.image.data.byteLength} bytes) as artifact ${artifact.id} at ${artifact.path}.`
			);
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			lines.push(
				`Captured the in-IDE browser page (${shot.image.mime}, ${shot.image.data.byteLength} bytes). Artifact save failed: ${msg}`
			);
		}
	} else if (shot.text.trim()) {
		lines.push(shot.text.trim());
	} else {
		lines.push('Captured the in-IDE browser page.');
	}
	lines.push(CANVAS_FRAME_NOTE);
	let after = lastState;
	try {
		after = await readPage();
	} catch (err) {
		const msg = err instanceof Error ? err.message : String(err);
		lines.push(`Accessibility snapshot failed: ${msg}`);
	}
	return formatActionWithObservation({
		actionLine: lines.join('\n'),
		before,
		after,
		warnIfUnchanged: false,
	});
}

export async function listPages(): Promise<string> {
	const listed = (await invoke('list_browser_pages', {})).text;
	const text = listed.trim() || '(no in-IDE browser pages)';
	rememberPage(text);
	return text;
}

export async function integratedBrowserReady(): Promise<boolean> {
	await Promise.resolve();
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

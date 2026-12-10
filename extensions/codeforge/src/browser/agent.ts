/**
 * Agent browser tools. They drive the in-IDE browser tab (CDP), not a second Chromium.
 */

import * as fs from 'fs/promises';
import * as vscode from 'vscode';
import { getArtifactStore } from '../storage/artifacts';
import { formatPageState, type PageState } from './observe';
import {
	click,
	hover,
	integratedBrowserReady,
	listPages,
	navigate,
	screenshot,
	snapshot,
	typeInto,
} from './workbenchBridge';

export interface BrowserSnapshot {
	url: string;
	title: string;
	text: string;
	issues?: string;
	refs?: string;
}

const MISSING =
	'Integrated browser tools are unavailable. Enable the in-IDE browser (workbench.browser.enableChatTools). Do not install Playwright in the workspace.';

let warned = false;

export async function warnIfPlaywrightMissing(): Promise<void> {
	try {
		if (await integratedBrowserReady()) return;
		if (warned) return;
		warned = true;
		void vscode.window.showWarningMessage(MISSING);
	} catch {
		/* headless tests have no window */
	}
}

export async function browserNavigate(url: string): Promise<string> {
	return navigate(url);
}

export async function browserSnapshot(): Promise<BrowserSnapshot> {
	const state = await snapshot();
	return {
		url: state.url,
		title: state.title,
		text: state.text,
		issues: state.issues,
		refs: state.refs,
	};
}

export async function browserClick(selector: string): Promise<string> {
	return click(selector);
}

export async function browserType(selector: string, text: string): Promise<string> {
	return typeInto(selector, text);
}

export async function browserScreenshot(_sessionId?: string): Promise<string> {
	const body = await screenshot();
	return body;
}

export async function browserHover(selector: string): Promise<string> {
	return hover(selector);
}

export async function browserTabs(action: string): Promise<string> {
	const act = action.trim().toLowerCase();
	const listed = await listPages();
	if (act === 'list' || !act) return listed;
	return `${listed}\n\nOpen another URL with browser_navigate. The in-IDE browser does not switch tabs from this tool.`;
}

/** Persist a text snapshot as an artifact (no browser required). */
export async function saveTextSnapshot(name: string, content: string, sessionId?: string): Promise<string> {
	const artifact = await getArtifactStore().create('snapshot', name, content, sessionId);
	await fs.access(artifact.path);
	return `Saved snapshot artifact ${artifact.id}`;
}

export function formatSnapshotForModel(snap: BrowserSnapshot): string {
	const state: PageState = { url: snap.url, title: snap.title, text: snap.text, issues: snap.issues };
	return `URL: ${snap.url}\nTitle: ${snap.title}\n\n${formatPageState(state)}\n\n(Snapshot is the source of truth for the next click/type.)`;
}

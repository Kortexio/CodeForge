/**
 * Editor context actions: Explain / Fix / Edit selection.
 * Explain + Fix go through the chat (openWithPrompt path); Edit = Inline Edit.
 */

import * as path from 'path';
import * as vscode from 'vscode';
import type { PendingAttachment } from '../views/attachments';
import { runInlineEdit } from './inlineEdit';
import type { AiSettingsStore } from '../settings/aiSettingsStore';

export type OpenPromptFn = (
	prompt: string,
	attachments?: PendingAttachment[],
	mode?: 'ask' | 'agent' | 'plan' | 'explore'
) => Promise<void>;

function selectionAttachment(): PendingAttachment | null {
	const ed = vscode.window.activeTextEditor;
	if (!ed || ed.selection.isEmpty) return null;
	const text = ed.document.getText(ed.selection);
	if (!text.trim()) return null;
	const rel = vscode.workspace.asRelativePath(ed.document.uri, false).replace(/\\/g, '/');
	return {
		id: `sel-${Date.now().toString(36)}`,
		kind: 'text',
		label: `${path.basename(rel) || 'selection'} (selection)`,
		path: rel,
		text: text.slice(0, 12_000),
	};
}

export async function explainSelection(open: OpenPromptFn): Promise<void> {
	const att = selectionAttachment();
	if (!att) {
		void vscode.window.showWarningMessage('Select code to explain.');
		return;
	}
	await open(
		`Explain the attached selection in ${att.path || 'the editor'}. Be concise; cover what it does and any pitfalls.`,
		[att],
		'ask'
	);
}

export async function fixSelection(open: OpenPromptFn): Promise<void> {
	const att = selectionAttachment();
	if (!att) {
		void vscode.window.showWarningMessage('Select code to fix.');
		return;
	}
	await open(
		`Fix problems in the attached selection from ${att.path || 'the editor'}. Prefer targeted edits; use write/edit tools as needed.`,
		[att],
		'agent'
	);
}

export async function editSelection(store: AiSettingsStore): Promise<boolean> {
	return runInlineEdit(store);
}

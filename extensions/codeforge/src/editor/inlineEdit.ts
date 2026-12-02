/**
 * Inline Edit (Ctrl+Shift+K) — closed loop: selection → LLM rewrite → DiffPreview.
 * Does not open the agent chat or run tools.
 */

import * as path from 'path';
import * as vscode from 'vscode';
import { AiSettingsStore } from '../settings/aiSettingsStore';
import { DiffPreview } from '../ui/diffPreview';

export type SelectionEditRequest = {
	filePath: string;
	language: string;
	/** Full document text before edit. */
	original: string;
	/** Selected text (must be non-empty). */
	selected: string;
	/** Absolute offsets into `original`. */
	startOffset: number;
	endOffset: number;
	instruction: string;
};

/** Pure: build the chat prompt for a selection rewrite. */
export function buildSelectionEditPrompt(req: SelectionEditRequest): {
	system: string;
	user: string;
} {
	return {
		system:
			'You rewrite a selected code region. Reply with ONLY the replacement code for that selection. No markdown fences, no explanation.',
		user: [
			`File: ${req.filePath}`,
			`Language: ${req.language}`,
			`Instruction: ${req.instruction}`,
			'Selection:',
			req.selected,
		].join('\n'),
	};
}

/** Pure: splice replacement into the document. Throws if range is empty or out of bounds. */
export function applyRangeReplacement(
	original: string,
	startOffset: number,
	endOffset: number,
	replacement: string
): string {
	if (startOffset < 0 || endOffset < startOffset || endOffset > original.length) {
		throw new Error('Invalid selection range');
	}
	if (startOffset === endOffset) {
		throw new Error('Empty selection');
	}
	return original.slice(0, startOffset) + replacement + original.slice(endOffset);
}

/** Strip accidental markdown fences from model output. */
export function stripCodeFences(text: string): string {
	let t = String(text || '').replace(/\r/g, '').trim();
	const fenced = /^```(?:\w+)?\n([\s\S]*?)\n```$/m.exec(t);
	if (fenced) t = fenced[1].trim();
	return t;
}

export async function runInlineEdit(store: AiSettingsStore): Promise<boolean> {
	const editor = vscode.window.activeTextEditor;
	if (!editor) {
		void vscode.window.showWarningMessage('Inline Edit needs an active editor.');
		return false;
	}
	if (editor.selection.isEmpty) {
		void vscode.window.showWarningMessage('Select code to edit, then run Inline Edit.');
		return false;
	}

	const instruction = await vscode.window.showInputBox({
		prompt: 'Edit selection',
		placeHolder: 'e.g. Extract a helper, add null checks, rename for clarity',
		ignoreFocusOut: true,
	});
	if (!instruction?.trim()) return false;

	const doc = editor.document;
	const selected = doc.getText(editor.selection);
	const original = doc.getText();
	const startOffset = doc.offsetAt(editor.selection.start);
	const endOffset = doc.offsetAt(editor.selection.end);
	const rel = vscode.workspace.asRelativePath(doc.uri, false).replace(/\\/g, '/');

	const req: SelectionEditRequest = {
		filePath: rel || path.basename(doc.uri.fsPath),
		language: doc.languageId,
		original,
		selected,
		startOffset,
		endOffset,
		instruction: instruction.trim(),
	};

	const replacement = await requestRewrite(store, req);
	if (replacement == null) {
		void vscode.window.showWarningMessage('Inline Edit: no model response (check Settings).');
		return false;
	}
	const cleaned = stripCodeFences(replacement);
	if (!cleaned) {
		void vscode.window.showWarningMessage('Inline Edit: model returned empty text.');
		return false;
	}

	let next: string;
	try {
		next = applyRangeReplacement(original, startOffset, endOffset, cleaned);
	} catch (err) {
		void vscode.window.showErrorMessage(
			`Inline Edit failed: ${err instanceof Error ? err.message : String(err)}`
		);
		return false;
	}

	if (next === original) {
		void vscode.window.showInformationMessage('Inline Edit: no change.');
		return false;
	}

	const preview = await DiffPreview.show([
		{
			path: rel || doc.uri.fsPath,
			type: 'modify',
			oldContent: original,
			newContent: next,
		},
	]);
	if (!preview.accepted.length) return false;

	const edit = new vscode.WorkspaceEdit();
	const full = new vscode.Range(doc.positionAt(0), doc.positionAt(original.length));
	edit.replace(doc.uri, full, next);
	const ok = await vscode.workspace.applyEdit(edit);
	if (ok) {
		void vscode.window.showInformationMessage(`Inline Edit applied to ${path.basename(rel || doc.fileName)}`);
	}
	return ok;
}

async function requestRewrite(
	store: AiSettingsStore,
	req: SelectionEditRequest
): Promise<string | null> {
	const { server, model } = store.getActiveSelection();
	if (!server || !model) return null;
	const provider = server.kind;
	const apiKey = server.apiKey ?? '';
	const baseUrl =
		server.baseUrl ||
		(provider === 'ollama'
			? 'http://localhost:11434/v1'
			: provider === 'lmstudio'
				? 'http://localhost:1234/v1'
				: 'https://api.openai.com/v1');
	if (!apiKey && provider !== 'ollama' && provider !== 'lmstudio' && provider !== 'vllm') {
		return null;
	}
	const { system, user } = buildSelectionEditPrompt(req);
	const res = await fetch(`${baseUrl.replace(/\/$/, '')}/chat/completions`, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
		},
		body: JSON.stringify({
			model,
			temperature: 0.1,
			max_tokens: Math.min(4000, Math.max(256, Math.ceil(req.selected.length / 2) + 200)),
			messages: [
				{ role: 'system', content: system },
				{ role: 'user', content: user },
			],
		}),
	});
	if (!res.ok) return null;
	const data = (await res.json()) as {
		choices?: Array<{ message?: { content?: string } }>;
	};
	return data.choices?.[0]?.message?.content ?? null;
}

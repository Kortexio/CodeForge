/**
 * Lean first-call context — env + status one-liner + open file (OpenCode-style).
 * Full CONTEXT PACKET is assembled later when the run needs it.
 */

import * as vscode from 'vscode';
import { clipData } from './clip';
import { loadProjectStatus } from './projectStatus';
import { ensureWorkspaceIndex, getIndexedCount, hasSemanticEmbeddings } from '../intelligence/workspaceIndex';

export interface LeanBootstrapOpts {
	workspaceRoot?: string;
	model?: string;
	sessionId?: string | null;
	statusQuestion?: boolean;
}

export interface LeanBootstrapResult {
	markdown: string;
	badge: { indexed: number; inContext: number };
}

/** Short environment + handoff block for the first LLM round. */
export async function buildLeanContextPacket(
	opts: LeanBootstrapOpts
): Promise<LeanBootstrapResult> {
	const root = opts.workspaceRoot?.trim() || '(none — ask user to open a folder)';
	const editor = vscode.window.activeTextEditor;
	const openRel = editor
		? vscode.workspace.asRelativePath(editor.document.uri)
		: '(none)';

	let statusLine = 'Status: (none yet — prefer update_status when wrapping up)';
	try {
		const file = await loadProjectStatus(opts.workspaceRoot);
		if (file?.current) {
			const c = file.current;
			const sameSession = Boolean(
				opts.sessionId && c.sessionId && opts.sessionId === c.sessionId
			);
			if (!opts.statusQuestion && !sameSession) {
				statusLine =
					'Status: handoff from a previous session. The current request is only the new user message.';
			} else {
				const bits = [
					c.objective ? `objective=${clipData(c.objective, 120)}` : '',
					c.stoppedAt ? `stoppedAt=${clipData(c.stoppedAt, 160)}` : '',
					c.next ? `next=${clipData(c.next, 120)}` : '',
				].filter(Boolean);
				if (bits.length) {
					statusLine = `Status: ${bits.join(' · ')}`;
				}
			}
		}
	} catch {
		/* ignore */
	}

	// The first model call does not wait for the index: the scan runs in the background and the
	// packet reports what is indexed when the turn starts.
	const indexed = getIndexedCount();
	void ensureWorkspaceIndex().catch(() => undefined);
	const retrieveMode = hasSemanticEmbeddings()
		? 'hybrid lexical+semantic'
		: 'lexical-only (embeddings not ready)';

	const nodeMajor = Number(process.versions.node.split('.')[0]) || 0;
	const nodeNote =
		nodeMajor > 0 && nodeMajor !== 20 && nodeMajor < 22
			? `- Node: v${process.versions.node} (project engines prefer 20 or >=22)`
			: `- Node: v${process.versions.node}`;

	const markdown = [
		'## CONTEXT',
		`- Workspace: ${root}`,
		`- Platform: Windows (${process.platform})`,
		opts.model ? `- Model: ${opts.model}` : '',
		`- Date: ${new Date().toISOString().slice(0, 10)}`,
		`- Open file: ${openRel}`,
		`- Index: ${indexed} paths; retrieve is ${retrieveMode}`,
		nodeNote,
		`- ${statusLine}`,
		'Use retrieve/search/read for repo context. Call skill for playbooks. Prefer update_status when wrapping up.',
	]
		.filter(Boolean)
		.join('\n');

	return {
		markdown,
		badge: { indexed, inContext: 0 },
	};
}

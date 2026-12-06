/**
 * Tells the model where durable memory lives, and what the editor has open
 * on this turn. Folder list goes in the system prompt. Open files go on the
 * user message so the cached system prefix stays stable.
 */

import * as fs from 'fs/promises';
import * as path from 'path';
import { projectMemoryDir } from '../storage/paths';
import { toolOutputDir } from './toolOutputSpill';
import { plansDir } from './internalPlans';
import { recordsDir } from './workRecords';
import { projectStoreDir, transcriptsDir } from './transcriptLog';
import { homeRoot } from '../storage/paths';

export interface EditorTurnContext {
	openFiles?: string[];
	recentFiles?: string[];
	activeFile?: string;
	selection?: string;
}

async function exists(p: string): Promise<boolean> {
	try {
		await fs.access(p);
		return true;
	} catch {
		return false;
	}
}

export function terminalsDir(workspaceRoot: string): string {
	return path.join(projectStoreDir(workspaceRoot), 'terminals');
}

export function mcpDescriptorsDir(): string {
	return path.join(homeRoot(), 'ai', 'mcps');
}

/** System block. Lists only folders that exist on disk. */
export async function formatEnvironmentForPrompt(
	workspaceRoot: string | undefined,
	sessionId?: string | null
): Promise<string> {
	if (!workspaceRoot) return '';
	const lines: string[] = [];
	const push = async (folder: string, how: string) => {
		if (await exists(folder)) lines.push(`- ${folder}\n  ${how}`);
	};
	await push(
		transcriptsDir(workspaceRoot),
		'Earlier chats for this workspace, one .jsonl per session. Search a file by keyword, then read a small window. Cite the path.'
	);
	await push(
		terminalsDir(workspaceRoot),
		'Terminal snapshots. The first lines are pid, cwd, command and exit code. Read one file when you need the output.'
	);
	await push(
		mcpDescriptorsDir(),
		'MCP tool schemas. Read the JSON for a tool before calling mcp_call.'
	);
	await push(recordsDir(workspaceRoot), 'Checkpoint and current plan markdown.');
	await push(toolOutputDir(workspaceRoot), 'Full tool output that was clipped in the chat. Read the file named in the tool result.');
	await push(plansDir(workspaceRoot), 'Plan files. plan.md and *.plan.md are the current plan.');
	const memory = projectMemoryDir(workspaceRoot);
	await push(path.join(memory, 'wiki.json'), 'Project wiki: stable facts the model has written.');
	await push(path.join(memory, 'notepad.json'), 'Notepad notes.');
	await push(path.join(memory, 'lessons.json'), 'Lessons learned from shell failures and successes.');
	if (!lines.length) return '';
	const current = sessionId ? `\nCurrent session id: ${sessionId}` : '';
	return ['## Workspace memory', 'These folders already exist. Read them instead of rediscovering the same facts.', ...lines].join('\n') + current;
}

/** Appended to the current user message. Empty when the editor sent nothing. */
export function formatEditorTurnContext(ctx: EditorTurnContext | undefined): string {
	if (!ctx) return '';
	const open = (ctx.openFiles ?? []).filter(Boolean).slice(0, 20);
	const recent = (ctx.recentFiles ?? []).filter(f => f && !open.includes(f)).slice(0, 10);
	const lines: string[] = [];
	if (ctx.activeFile) lines.push(`Active file: ${ctx.activeFile}`);
	if (ctx.selection?.trim()) lines.push(`Selection:\n${ctx.selection.trim().slice(0, 1500)}`);
	if (open.length) lines.push(`Open files:\n${open.map(f => `- ${f}`).join('\n')}`);
	if (recent.length) lines.push(`Recently viewed:\n${recent.map(f => `- ${f}`).join('\n')}`);
	if (!lines.length) return '';
	return `\n\n### Editor\n${lines.join('\n')}`;
}

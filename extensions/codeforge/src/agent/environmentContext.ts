/**
 * Tells the model where durable memory lives, and what the editor has open
 * on this turn. Folder list goes in the system prompt. Open files go on the
 * user message so the cached system prefix stays stable.
 */

import * as fs from 'fs/promises';
import * as path from 'path';
import { projectMemoryDir } from '../storage/paths';
import { toolOutputDir } from './toolOutputSpill';
import { projectStoreDir } from './transcriptLog';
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

export interface McpHintTool {
	serverName: string;
	fullName: string;
}

/** System-prompt line for the connected MCP catalog. Empty catalog still returns a stop rule. */
export function formatMcpHint(tools: McpHintTool[], schemaDir = mcpDescriptorsDir()): string {
	if (!tools.length) {
		return 'MCP: no servers connected. Do not read mcp.json. Do not write a client or spawn node or npx. Tell the user to open CodeForge Settings, MCP, press Import from mcp.json or add a server, then press Refresh MCP servers.';
	}
	const counts = new Map<string, number>();
	for (const tool of tools) {
		counts.set(tool.serverName, (counts.get(tool.serverName) ?? 0) + 1);
	}
	const lines = [...counts.entries()].map(([server, count]) => `${server}: ${count} tool(s)`);
	return [
		'MCP: call mcp_call with the full name server__tool.',
		...lines,
		`Tool names are listed in ${schemaDir}/<server>/SERVER.md. Read that file to choose a tool.`,
		'Read a tool JSON schema only when mcp_call rejects the arguments.',
		'Do not read mcp.json. Do not spawn a server.',
	].join('\n');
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
		terminalsDir(workspaceRoot),
		'Terminal snapshots. The first lines are pid, cwd, command and exit code. Read one file when you need the output.'
	);
	await push(
		mcpDescriptorsDir(),
		'MCP tool schemas. Read SERVER.md in this folder to choose a tool name. Read a tool JSON file only when mcp_call rejects the arguments. Do not read mcp.json.'
	);
	await push(toolOutputDir(workspaceRoot), 'Full tool output that was clipped in the chat. Read the file named in the tool result.');
	const memory = projectMemoryDir(workspaceRoot);
	await push(path.join(memory, 'wiki.json'), 'Project wiki: stable facts the model has written.');
	await push(path.join(memory, 'notepad.json'), 'Notepad notes.');
	await push(path.join(memory, 'lessons.json'), 'Lessons learned from shell failures and successes.');
	if (!lines.length) return '';
	const current = sessionId ? `\nCurrent session id: ${sessionId}` : '';
	return [
		'## Workspace memory',
		'These folders already exist. They are not the user\'s request. Read a file when a tool result names it or the user asks for that note.',
		...lines,
	].join('\n') + current;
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

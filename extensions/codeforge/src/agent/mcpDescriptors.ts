/**
 * MCP tool descriptors on disk so the model can read a schema before mcp_call.
 * Server env, headers and args are never written.
 */

import * as fs from 'fs';
import * as path from 'path';
import { mcpDescriptorsDir } from './environmentContext';

export interface McpDescriptor {
	server: string;
	name: string;
	description?: string;
	inputSchema?: Record<string, unknown>;
}

function slug(name: string): string {
	const clean = name.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/_+/g, '_').slice(0, 80);
	return clean || 'server';
}

export async function publishMcpDescriptors(tools: McpDescriptor[]): Promise<void> {
	const root = mcpDescriptorsDir();
	await fs.promises.mkdir(root, { recursive: true });
	const live = new Set<string>();
	const byServer = new Map<string, McpDescriptor[]>();
	for (const tool of tools) {
		const server = slug(tool.server);
		live.add(server);
		const list = byServer.get(server) ?? [];
		list.push(tool);
		byServer.set(server, list);
	}
	for (const [server, list] of byServer) {
		const dir = path.join(root, server);
		await fs.promises.mkdir(dir, { recursive: true });
		const names = new Set<string>();
		for (const tool of list) {
			const file = slug(tool.name);
			names.add(`${file}.json`);
			const body = {
				name: tool.name,
				description: tool.description ?? '',
				inputSchema: tool.inputSchema ?? { type: 'object', properties: {} },
			};
			await fs.promises.writeFile(path.join(dir, `${file}.json`), JSON.stringify(body, null, 2), 'utf8');
		}
		const status = [
			`# ${list[0]?.server || server}`,
			'',
			`Tools: ${list.length}`,
			'',
			...list.map(tool => `- ${tool.name}`),
			'',
		].join('\n');
		await fs.promises.writeFile(path.join(dir, 'SERVER.md'), status, 'utf8');
		for (const existing of await fs.promises.readdir(dir)) {
			if (!existing.endsWith('.json')) continue;
			if (!names.has(existing)) await fs.promises.unlink(path.join(dir, existing)).catch(() => undefined);
		}
	}
	for (const existing of await fs.promises.readdir(root)) {
		if (existing.startsWith('.')) continue;
		if (live.has(existing)) continue;
		await fs.promises.rm(path.join(root, existing), { recursive: true, force: true });
	}
}

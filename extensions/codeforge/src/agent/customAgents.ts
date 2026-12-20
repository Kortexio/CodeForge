/**
 * Custom subagents from .CodeForge/agents and ~/.CodeForge/agents.
 * Each file is markdown with YAML frontmatter: name, description.
 */

import * as fs from 'fs/promises';
import * as path from 'path';
import { agentsDir, homeRoot } from '../storage/paths';

export interface CustomAgent {
	name: string;
	description: string;
	prompt: string;
	filePath: string;
}

function parseFrontmatter(raw: string): { meta: Record<string, string>; body: string } {
	const text = raw.replace(/^\uFEFF/, '');
	if (!text.startsWith('---')) return { meta: {}, body: text.trim() };
	const end = text.indexOf('\n---', 3);
	if (end < 0) return { meta: {}, body: text.trim() };
	const yaml = text.slice(3, end).trim();
	const body = text.slice(end + 4).trim();
	const meta: Record<string, string> = {};
	for (const line of yaml.split(/\r?\n/)) {
		const m = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
		if (!m) continue;
		meta[m[1]] = m[2].replace(/^['"]|['"]$/g, '').trim();
	}
	return { meta, body };
}

async function readAgentFile(filePath: string, fallbackName: string): Promise<CustomAgent | undefined> {
	try {
		const raw = await fs.readFile(filePath, 'utf8');
		const parsed = parseFrontmatter(raw);
		const name = (parsed.meta.name || fallbackName).trim().toLowerCase();
		if (!name) return undefined;
		return {
			name,
			description: parsed.meta.description || name,
			prompt: parsed.body,
			filePath,
		};
	} catch {
		return undefined;
	}
}

async function listAgentDir(dir: string): Promise<CustomAgent[]> {
	let entries: string[] = [];
	try {
		entries = await fs.readdir(dir);
	} catch {
		return [];
	}
	const out: CustomAgent[] = [];
	for (const name of entries) {
		if (!name.toLowerCase().endsWith('.md')) continue;
		const agent = await readAgentFile(path.join(dir, name), name.replace(/\.md$/i, ''));
		if (agent) out.push(agent);
	}
	return out;
}

export async function loadCustomAgents(workspaceRoot?: string): Promise<CustomAgent[]> {
	const dirs = [agentsDir()];
	if (workspaceRoot) dirs.push(path.join(workspaceRoot, '.CodeForge', 'agents'));
	const seen = new Set<string>();
	const out: CustomAgent[] = [];
	for (const dir of dirs) {
		for (const agent of await listAgentDir(dir)) {
			if (seen.has(agent.name)) continue;
			seen.add(agent.name);
			out.push(agent);
		}
	}
	return out;
}

export async function findCustomAgent(
	mode: string,
	workspaceRoot?: string
): Promise<CustomAgent | undefined> {
	const want = mode.trim().toLowerCase();
	if (!want) return undefined;
	const agents = await loadCustomAgents(workspaceRoot);
	return agents.find(a => a.name === want);
}

export function homeAgentsDir(): string {
	return path.join(homeRoot(), 'agents');
}

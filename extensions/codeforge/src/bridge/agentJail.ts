/**
 * Hard filesystem limit for an agent whose workspace is a tenant folder.
 * Allow-all and outside-workspace settings do not open paths outside this root.
 */

import * as os from 'os';
import * as path from 'path';
import { isInsideScratch } from './scratchDir';
import { isPathInsideWorkspace } from './shellPrep';

let agentRoot: string | undefined;

export function setAgentRoot(root: string | undefined): void {
	agentRoot = root?.trim() ? path.resolve(root.trim()) : undefined;
}

export function getAgentRootOverride(): string | undefined {
	return agentRoot;
}

export function resolveAgentAbsolute(jailRoot: string, filePath: string): string {
	const raw = String(filePath || '').trim() || '.';
	return path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(jailRoot, raw);
}

export function isInsideAgentJail(jailRoot: string, absPath: string): boolean {
	if (isPathInsideWorkspace(jailRoot, absPath)) return true;
	return isInsideScratch(absPath);
}

/** MCP SERVER.md and tool JSON live under the CodeForge home, outside the tenant. Reads are allowed. */
export function mcpDescriptorsRoot(): string {
	const home = process.env.CODEFORGE_HOME?.trim() || path.join(os.homedir(), '.CodeForge');
	return path.resolve(home, 'ai', 'mcps');
}

export function isReadableAgentPath(jailRoot: string, absPath: string): boolean {
	if (isInsideAgentJail(jailRoot, absPath)) return true;
	return isPathInsideWorkspace(mcpDescriptorsRoot(), absPath);
}

export function assertInsideAgentJail(jailRoot: string | undefined, filePath: string): void {
	if (!jailRoot) return;
	const abs = resolveAgentAbsolute(jailRoot, filePath);
	if (isInsideAgentJail(jailRoot, abs)) return;
	throw new Error(
		`Denied: ${filePath} is outside the tenant folder ${jailRoot}. The agent can only use that folder.`
	);
}

export function assertReadableAgentPath(jailRoot: string | undefined, filePath: string): void {
	if (!jailRoot) return;
	const abs = resolveAgentAbsolute(jailRoot, filePath);
	if (isReadableAgentPath(jailRoot, abs)) return;
	throw new Error(
		`Denied: ${filePath} is outside the tenant folder ${jailRoot}. The agent can only use that folder.`
	);
}

/** Refuse a shell command that names a parent escape or an absolute path outside the jail. */
export function shellJailRefusal(command: string, jailRoot: string | undefined): string | undefined {
	if (!jailRoot) return undefined;
	const text = String(command || '');
	if (/(?:^|[\s"'=])\.\.(?:[\\/]|$)/.test(text) || /(?:^|[\s"'=])\.\.$/.test(text)) {
		return `Not run: the command leaves the tenant folder ${jailRoot}.`;
	}
	const allowed = (process.env.MSF_AGENT_SHELL_ALLOW ?? '')
		.split(path.delimiter)
		.map(p => p.trim())
		.filter(Boolean)
		.map(p => path.resolve(p));
	const paths = text.match(/(?:[A-Za-z]:[\\/][^\s"']+|\\\\[^\s"']+)/g) ?? [];
	for (const raw of paths) {
		const abs = path.resolve(raw);
		if (allowed.some(a => a.toLowerCase() === abs.toLowerCase())) continue;
		if (!isInsideAgentJail(jailRoot, abs)) {
			return `Not run: ${raw} is outside the tenant folder ${jailRoot}.`;
		}
	}
	return undefined;
}

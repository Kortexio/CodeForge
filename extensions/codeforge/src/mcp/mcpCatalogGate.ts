/**
 * Path gate for catalog files that hold MCP credentials.
 * ai/mcps schema files are not catalog files and stay readable.
 */

import * as os from 'os';
import * as path from 'path';
import { homeRoot } from '../storage/paths';

export const MCP_CATALOG_REFUSAL = 'The MCP catalog holds credentials. Use mcp_call.';

const GATED_TOOLS = new Set(['read', 'list', 'shell', 'edit', 'write', 'apply_patch']);

function normalize(filePath: string): string {
	return path.resolve(filePath).replace(/\\/g, '/').toLowerCase();
}

export function mcpCatalogPaths(workspaceRoot?: string): string[] {
	const paths = [
		path.join(homeRoot(), 'mcp.json'),
		path.join(os.homedir(), '.cursor', 'mcp.json'),
	];
	if (workspaceRoot) {
		paths.push(
			path.join(workspaceRoot, '.CodeForge', 'mcp.json'),
			path.join(workspaceRoot, '.cursor', 'mcp.json')
		);
	}
	return paths.map(normalize);
}

function mentionsCatalog(text: string, catalogs: string[]): boolean {
	const normalized = text.replace(/\\/g, '/').toLowerCase();
	return catalogs.some(catalog => normalized.includes(catalog));
}

export function mcpCatalogRefusal(
	name: string,
	args: Record<string, unknown>,
	workspaceRoot?: string
): string | undefined {
	if (!GATED_TOOLS.has(name)) return undefined;
	const catalogs = mcpCatalogPaths(workspaceRoot);
	if (name === 'shell') {
		return mentionsCatalog(String(args.command ?? ''), catalogs) ? MCP_CATALOG_REFUSAL : undefined;
	}
	if (name === 'apply_patch') {
		const patch = String(args.patch ?? args.patchText ?? '');
		if (mentionsCatalog(patch, catalogs)) return MCP_CATALOG_REFUSAL;
	}
	const candidates = [args.path, args.oldPath, args.file].filter(
		(value): value is string => typeof value === 'string' && value.trim().length > 0
	);
	for (const candidate of candidates) {
		const absolute = path.isAbsolute(candidate)
			? candidate
			: path.resolve(workspaceRoot || process.cwd(), candidate);
		if (catalogs.includes(normalize(absolute))) return MCP_CATALOG_REFUSAL;
	}
	return undefined;
}

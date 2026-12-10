/**
 * MCP servers belong to the workspace unless the user catalog is opted in.
 * Another app's global ~/.cursor/mcp.json is never a source.
 */
import * as os from 'os';
import * as path from 'path';
import { resolveMcpJsonPaths } from '../../extensions/codeforge/src/mcp/mcpJsonFile';

describe('mcp project scope', () => {
	const root = path.join('C:', 'work', 'Teste');

	it('loads only the workspace files by default', () => {
		const paths = resolveMcpJsonPaths(root);
		expect(paths).toEqual([
			path.join(root, '.cursor', 'mcp.json'),
			path.join(root, '.CodeForge', 'mcp.json'),
		]);
		expect(paths.some(p => p.includes(`${path.sep}.cursor${path.sep}mcp.json`) && !p.startsWith(root))).toBe(
			false
		);
	});

	it('adds the CodeForge user catalog only when opted in', () => {
		const paths = resolveMcpJsonPaths(root, { includeUser: true });
		expect(paths[0]).toBe(path.join(os.homedir(), '.CodeForge', 'mcp.json'));
		expect(paths).toContain(path.join(root, '.cursor', 'mcp.json'));
		expect(paths.some(p => p === path.join(os.homedir(), '.cursor', 'mcp.json'))).toBe(false);
	});
});

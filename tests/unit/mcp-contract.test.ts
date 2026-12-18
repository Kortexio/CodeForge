import * as os from 'os';
import * as path from 'path';
import { formatMcpHint } from '../../extensions/codeforge/src/agent/environmentContext';
import { filterToolsByProfile } from '../../extensions/codeforge/src/agent/toolPermissions';
import { mcpCatalogRefusal } from '../../extensions/codeforge/src/mcp/mcpCatalogGate';
import {
	applyMcpSessionHeader,
	fingerprintMap,
	isHttpInitializeFallback,
	isStdioInitializeTimeout,
	mcpCallSkipsApproval,
	mcpServerFingerprint,
	parseSseJsonRpc,
	sameServerFingerprints,
	selectMcpTool,
	shouldRetryStdioFraming,
	unresolvedMcpPlaceholder,
} from '../../extensions/codeforge/src/mcp/mcpContract';
import {
	includeUserCatalog,
	mcpServersMissingFromList,
	parseCursorMcpSnippet,
	resolveMcpJsonPaths,
} from '../../extensions/codeforge/src/mcp/mcpJsonFile';
import { keepStoredRecord, keepStoredSecret, MASKED_SECRET } from '../../extensions/codeforge/src/settings/aiSecrets';
import type { McpServerConfig } from '../../extensions/codeforge/src/settings/aiSettingsStore';

function server(partial: Partial<McpServerConfig> & Pick<McpServerConfig, 'id'>): McpServerConfig {
	return {
		name: partial.id,
		enabled: true,
		transport: 'stdio',
		command: 'node',
		args: ['server.js'],
		...partial,
	};
}

describe('MCP catalog default', () => {
	const root = path.join('C:', 'work', 'Teste');

	it('loads the user catalog unless the setting is stored false', () => {
		expect(includeUserCatalog(undefined)).toBe(true);
		expect(includeUserCatalog(true)).toBe(true);
		expect(includeUserCatalog(false)).toBe(false);
	});

	it('copies only mcp.json servers that are not already in the settings list', () => {
		const existing = [server({ id: 'atlassian-rovo', name: 'Atlassian' })];
		const incoming = [
			server({ id: 'atlassian-rovo', name: 'Atlassian' }),
			server({ id: 'aws-mcp', name: 'aws-mcp' }),
		];
		expect(mcpServersMissingFromList(existing, incoming).map(item => item.id)).toEqual(['aws-mcp']);
	});

	it('keeps resolveMcpJsonPaths workspace-only when the option is omitted', () => {
		expect(resolveMcpJsonPaths(root)).toEqual([
			path.join(root, '.cursor', 'mcp.json'),
			path.join(root, '.CodeForge', 'mcp.json'),
		]);
		const opted = resolveMcpJsonPaths(root, { includeUser: includeUserCatalog(undefined) });
		expect(opted[0]).toBe(path.join(os.homedir(), '.CodeForge', 'mcp.json'));
		expect(opted.some(file => file === path.join(os.homedir(), '.cursor', 'mcp.json'))).toBe(false);
	});
});

describe('MCP fingerprint', () => {
	it('ignores a numCtx-style field that is not part of the server', () => {
		const zuora = server({ id: 'zuora', env: { ZUORA_BASE_URL: 'https://example.test' } });
		const again = server({ id: 'zuora', env: { ZUORA_BASE_URL: 'https://example.test' } });
		const changed = server({ id: 'zuora', command: 'other' });
		expect(sameServerFingerprints(fingerprintMap([zuora]), fingerprintMap([again]))).toBe(true);
		expect(mcpServerFingerprint(zuora)).toBe(mcpServerFingerprint(again));
		expect(sameServerFingerprints(fingerprintMap([zuora]), fingerprintMap([changed]))).toBe(false);
	});
});

describe('MCP hint', () => {
	it('stops the model when nothing is connected', () => {
		const hint = formatMcpHint([]);
		expect(hint).toContain('Do not read mcp.json');
		expect(hint).toContain('Do not write a client');
		expect(hint).not.toContain('Read the tool schema');
	});

	it('points at SERVER.md instead of dumping tool names', () => {
		const hint = formatMcpHint(
			[
				{ serverName: 'Zuora', fullName: 'Zuora__query_objects' },
				{ serverName: 'Zuora', fullName: 'Zuora__list_accounts' },
			],
			'C:/home/ai/mcps'
		);
		expect(hint).toContain('Zuora: 2 tool(s)');
		expect(hint).toContain('SERVER.md');
		expect(hint).toContain('server__tool');
		expect(hint).not.toContain('query_objects');
	});
});

describe('MCP tool names', () => {
	const tools = [
		{ fullName: 'DAF__query_objects', name: 'query_objects' },
		{ fullName: 'LELY__query_objects', name: 'query_objects' },
	];

	it('rejects a short name shared by two servers', () => {
		expect(selectMcpTool(tools, 'query_objects').ambiguous).toEqual([
			'DAF__query_objects',
			'LELY__query_objects',
		]);
		expect(selectMcpTool(tools, 'query_objects').tool).toBeUndefined();
	});

	it('accepts the full name', () => {
		expect(selectMcpTool(tools, 'LELY__query_objects').tool?.fullName).toBe('LELY__query_objects');
	});
});

describe('MCP catalog path gate', () => {
	const root = path.join('C:', 'work', 'Repo');

	it('refuses edit and read of mcp.json and leaves schema files alone', () => {
		expect(
			mcpCatalogRefusal('edit', { path: path.join(root, '.CodeForge', 'mcp.json') }, root)
		).toContain('Use mcp_call');
		expect(
			mcpCatalogRefusal('read', { path: path.join(os.homedir(), '.cursor', 'mcp.json') }, root)
		).toContain('Use mcp_call');
		expect(
			mcpCatalogRefusal('shell', { command: `Get-Content ${path.join(root, '.cursor', 'mcp.json')}` }, root)
		).toContain('Use mcp_call');
		expect(
			mcpCatalogRefusal('read', { path: path.join(os.homedir(), '.CodeForge', 'ai', 'mcps', 'Zuora', 'SERVER.md') }, root)
		).toBeUndefined();
	});
});

describe('MCP framing and HTTP session', () => {
	it('retries only when the failure is a JSON parse error', () => {
		expect(shouldRetryStdioFraming('Unexpected token C in JSON', '')).toBe(true);
		expect(shouldRetryStdioFraming('MCP timeout: initialize', 'is not valid JSON')).toBe(true);
		expect(shouldRetryStdioFraming('MCP timeout: initialize', 'still downloading')).toBe(false);
		expect(isStdioInitializeTimeout('MCP timeout: initialize')).toBe(true);
	});

	it('reads an SSE data line and an empty notification is not a JSON body', () => {
		const body = 'data: {"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"search"}]}}\n\n';
		expect(parseSseJsonRpc(body, 2)?.result).toEqual({ tools: [{ name: 'search' }] });
		expect(isHttpInitializeFallback(404, 'missing')).toBe(true);
		expect(isHttpInitializeFallback(200, 'Method not found')).toBe(true);
		expect(isHttpInitializeFallback(500, 'boom')).toBe(false);
	});

	it('sends the session id returned by initialize', () => {
		expect(applyMcpSessionHeader({ Accept: 'application/json' }, 'sess-1')).toEqual({
			Accept: 'application/json',
			'Mcp-Session-Id': 'sess-1',
		});
	});
});

describe('MCP unresolved env and masked secrets', () => {
	it('does not treat a leftover placeholder as ready to spawn', () => {
		const parsed = parseCursorMcpSnippet(
			JSON.stringify({
				mcpServers: {
					Mollie: {
						command: 'npx',
						args: ['mcp-remote', 'https://mcp.example.test', '--header', 'Authorization: Bearer ${CODEFORGE_TEST_MISSING_MCP_TOKEN}'],
					},
				},
			})
		);
		expect(unresolvedMcpPlaceholder(parsed[0])).toBe('CODEFORGE_TEST_MISSING_MCP_TOKEN');
	});

	it('keeps a stored secret when the panel sends the mask', () => {
		expect(keepStoredSecret(MASKED_SECRET, 'real-secret')).toBe('real-secret');
		expect(keepStoredRecord({ ZUORA_CLIENT_SECRET: MASKED_SECRET }, { ZUORA_CLIENT_SECRET: 'stored' })).toEqual({
			ZUORA_CLIENT_SECRET: 'stored',
		});
	});

	it('copies Cursor auth into env when those keys are absent', () => {
		const parsed = parseCursorMcpSnippet(
			JSON.stringify({
				mcpServers: {
					demo: {
						command: 'node',
						args: ['server.js'],
						auth: { CLIENT_ID: 'id-1', CLIENT_SECRET: 'sec-1' },
					},
				},
			})
		);
		expect(parsed[0].env?.CLIENT_ID).toBe('id-1');
		expect(parsed[0].env?.CLIENT_SECRET).toBe('sec-1');
	});
});

describe('MCP modes', () => {
	const names = ['read', 'write', 'mcp_call', 'think', 'update_status'];

	it('exposes mcp_call in Ask when servers are connected', () => {
		expect(filterToolsByProfile(names, 'ask', { mcpAvailable: true }).has('mcp_call')).toBe(true);
		expect(filterToolsByProfile(names, 'ask').has('mcp_call')).toBe(false);
		expect(filterToolsByProfile(names, 'plan', { mcpAvailable: true }).has('mcp_call')).toBe(true);
		expect(filterToolsByProfile(names, 'explore', { mcpAvailable: true }).has('mcp_call')).toBe(true);
		expect(filterToolsByProfile(names, 'coach', { mcpAvailable: true }).has('mcp_call')).toBe(false);
	});

	it('skips approval only for the tool whose schema says readOnlyHint', () => {
		const tools = [
			{ fullName: 'Learn__search', name: 'search', readOnlyHint: true },
			{ fullName: 'Zuora__create', name: 'create', readOnlyHint: false },
		];
		expect(mcpCallSkipsApproval('mcp_call', { tool: 'Learn__search' }, tools)).toBe(true);
		expect(mcpCallSkipsApproval('mcp_call', { tool: 'Zuora__create' }, tools)).toBe(false);
		expect(mcpCallSkipsApproval('shell', { tool: 'Learn__search' }, tools)).toBe(false);
	});
});

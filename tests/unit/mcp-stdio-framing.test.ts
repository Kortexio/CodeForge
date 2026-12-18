import { detectStdioFraming } from '../../extensions/codeforge/src/mcp/mcpClient';

describe('MCP stdio framing', () => {
	it('speaks newline JSON to zuora-mcp and mcp-remote', () => {
		expect(
			detectStdioFraming({
				id: 'zuora',
				name: 'Zuora',
				transport: 'stdio',
				command: 'C:\\Program Files\\nodejs\\node.exe',
				args: ['C:\\Users\\vitor\\.CodeForge\\zuora-mcp-runtime\\node_modules\\zuora-mcp\\dist\\index.cjs'],
				enabled: true,
			})
		).toBe('ndjson');
		expect(
			detectStdioFraming({
				id: 'atlassian',
				name: 'Atlassian',
				transport: 'stdio',
				command: 'npx',
				args: ['-y', 'mcp-remote@latest', 'https://mcp.atlassian.com/v2/mcp'],
				enabled: true,
			})
		).toBe('ndjson');
	});

	it('keeps Content-Length for SDK servers', () => {
		expect(
			detectStdioFraming({
				id: 'azure',
				name: 'Azure',
				transport: 'stdio',
				command: 'npx',
				args: ['-y', '@azure/mcp@latest', 'server', 'start'],
				enabled: true,
			})
		).toBe('content-length');
	});
});

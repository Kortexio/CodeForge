/**
 * Classify MCP connect failures for lastRefreshSummary (agent-readable).
 */

export type McpFailureClass = 'timeout' | 'exit' | '401' | 'other';

export function classifyMcpFailureMessage(msg: string): McpFailureClass {
	const m = String(msg || '');
	if (/\b401\b|unauthorized|authentication/i.test(m)) return '401';
	if (/timeout|ETIMEDOUT|timed?\s*out/i.test(m)) return 'timeout';
	if (/\bexit(?:ed|ing)?\b|\bcode\s+\d+|EPIPE|ENOENT/i.test(m)) return 'exit';
	return 'other';
}

/** One failure line: "name: timeout — detail" (keeps kind: mcp_failed on the summary). */
export function formatMcpFailureEntry(serverName: string, msg: string): string {
	const cls = classifyMcpFailureMessage(msg);
	const detail = msg.trim().slice(0, 200);
	if (cls === 'other') return `${serverName}: ${detail}`;
	return `${serverName}: ${cls} — ${detail}`;
}

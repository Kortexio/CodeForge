/**
 * Pure MCP contract helpers. The client and the extension call these;
 * unit tests cover them without spawning a server.
 */

import type { McpServerConfig } from '../settings/aiSettingsStore';

export interface McpHintTool {
	serverName: string;
	fullName: string;
}

export interface McpToolIdentity {
	fullName: string;
	name: string;
	readOnlyHint?: boolean;
}

const UNRESOLVED = /\$\{(?:env:)?([A-Za-z_][A-Za-z0-9_]*)\}/g;

export function mcpServerFingerprint(server: McpServerConfig): string {
	const sortRecord = (record: Record<string, string> | undefined) => {
		const entries = Object.entries(record ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
		return entries;
	};
	return JSON.stringify({
		id: server.id,
		enabled: server.enabled,
		transport: server.transport ?? '',
		command: server.command ?? '',
		args: server.args ?? [],
		url: server.url ?? '',
		env: sortRecord(server.env),
		headers: sortRecord(server.headers),
		apiKey: server.apiKey ?? '',
	});
}

export function sameServerFingerprints(
	left: Map<string, string>,
	right: Map<string, string>
): boolean {
	if (left.size !== right.size) return false;
	for (const [id, fingerprint] of left) {
		if (right.get(id) !== fingerprint) return false;
	}
	return true;
}

export function fingerprintMap(servers: McpServerConfig[]): Map<string, string> {
	const out = new Map<string, string>();
	for (const server of servers) out.set(server.id, mcpServerFingerprint(server));
	return out;
}

/** First unresolved ${VAR} or ${env:VAR} in the spawn surface, if any. */
export function unresolvedMcpPlaceholder(server: McpServerConfig): string | undefined {
	const parts = [
		server.command ?? '',
		...(server.args ?? []),
		server.url ?? '',
		...Object.values(server.env ?? {}),
		...Object.values(server.headers ?? {}),
	];
	for (const part of parts) {
		UNRESOLVED.lastIndex = 0;
		const match = UNRESOLVED.exec(part);
		if (match) return match[1];
	}
	return undefined;
}

export function shouldRetryStdioFraming(errorMessage: string, stderr: string): boolean {
	const blob = `${errorMessage}\n${stderr}`;
	const jsonError = /Unexpected token|is not valid JSON/i.test(blob);
	if (!jsonError) return false;
	return true;
}

export function isStdioInitializeTimeout(errorMessage: string): boolean {
	return /MCP timeout|ETIMEDOUT|timed?\s*out/i.test(errorMessage);
}

export interface JsonRpcBody {
	id?: number | string;
	result?: unknown;
	error?: { message?: string; code?: number };
}

/** Parse an SSE body and return the JSON-RPC object for expectId, or the last one. */
export function parseSseJsonRpc(body: string, expectId?: number): JsonRpcBody | undefined {
	const messages: JsonRpcBody[] = [];
	for (const line of body.split(/\r?\n/)) {
		if (!line.startsWith('data:')) continue;
		const payload = line.slice(5).trim();
		if (!payload || payload === '[DONE]') continue;
		try {
			messages.push(JSON.parse(payload) as JsonRpcBody);
		} catch {
			/* keep scanning */
		}
	}
	if (!messages.length) return undefined;
	if (expectId !== undefined) {
		return messages.find(message => Number(message.id) === expectId) ?? messages[messages.length - 1];
	}
	return messages[messages.length - 1];
}

export function isHttpInitializeFallback(status: number, message: string): boolean {
	return status === 404 || /method not found/i.test(message);
}

export function selectMcpTool<T extends { fullName: string; name: string }>(
	tools: T[],
	requested: string
): { tool?: T; ambiguous?: string[] } {
	const byFull = tools.filter(tool => tool.fullName === requested);
	const matches = byFull.length ? byFull : tools.filter(tool => tool.name === requested);
	if (matches.length > 1) return { ambiguous: matches.map(tool => tool.fullName) };
	return { tool: matches[0] };
}

export function applyMcpSessionHeader(
	headers: Record<string, string>,
	sessionId: string | undefined
): Record<string, string> {
	if (!sessionId) return headers;
	return { ...headers, 'Mcp-Session-Id': sessionId };
}

export function mcpCallSkipsApproval(
	name: string,
	args: { tool?: unknown },
	tools: McpToolIdentity[]
): boolean {
	if (name !== 'mcp_call') return false;
	const wanted = String(args.tool ?? '');
	if (!wanted) return false;
	const byFull = tools.filter(tool => tool.fullName === wanted);
	const matches = byFull.length ? byFull : tools.filter(tool => tool.name === wanted);
	return matches.length === 1 && matches[0].readOnlyHint === true;
}

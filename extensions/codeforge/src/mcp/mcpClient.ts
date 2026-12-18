/**
 * MCP client with stdio framing (Content-Length + NDJSON) + HTTP JSON-RPC.
 *
 * mcp-remote (Atlassian Rovo) and zuora-mcp speak newline-delimited JSON on stdio.
 * Official SDK servers (@azure/mcp, @azure-devops/mcp, …) use Content-Length.
 */

import * as vscode from 'vscode';
import * as path from 'path';
import { spawn, execFileSync, ChildProcessWithoutNullStreams } from 'child_process';
import { accessSync, constants } from 'fs';
import { McpServerConfig } from '../settings/aiSettingsStore';
import { parseEnvFile } from './mcpJsonFile';
import { formatMcpResult } from './mcpResultFormat';
import { formatMcpFailureEntry } from './mcpFailureKind';
import { publishMcpDescriptors } from '../agent/mcpDescriptors';
import {
	applyMcpSessionHeader,
	isHttpInitializeFallback,
	mcpServerFingerprint,
	parseSseJsonRpc,
	selectMcpTool,
	shouldRetryStdioFraming,
	unresolvedMcpPlaceholder,
	type JsonRpcBody,
} from './mcpContract';

const MCP_HTTP_TIMEOUT_MS = 30_000;
const MCP_NPX_INITIALIZE_MS = 90_000;
const MCP_REMOTE_READY_MS = 180_000;
const MCP_CONNECT_CONCURRENCY = 4;

export interface McpToolDef {
	serverId: string;
	serverName: string;
	name: string;
	fullName: string;
	description?: string;
	inputSchema?: Record<string, unknown>;
	readOnlyHint?: boolean;
}

interface JsonRpcResponse {
	jsonrpc?: string;
	id?: number | string;
	result?: unknown;
	error?: { message?: string; code?: number };
}

type StdioFraming = 'content-length' | 'ndjson';

export class McpClientManager {
	private processes = new Map<string, ChildProcessWithoutNullStreams>();
	private framing = new Map<string, StdioFraming>();
	private nextId = 1;
	private pending = new Map<
		number,
		{
			serverId: string;
			resolve: (v: unknown) => void;
			reject: (e: Error) => void;
		}
	>();
	private buffers = new Map<string, Buffer>();
	private tools: McpToolDef[] = [];
	private httpMeta = new Map<string, McpServerConfig>();
	private readonly output: vscode.OutputChannel;
	/** Last refresh summary for UI / commands */
	lastRefreshSummary = '';
	private refreshGen = 0;
	private refreshLock: Promise<void> = Promise.resolve();
	/** Servers from AI Settings / mcp.json merge. */
	private settingsServers: McpServerConfig[] = [];
	/** Extra servers contributed by extensions (keyed by owner, e.g. active Zuora tenant). */
	private readonly contributions = new Map<string, McpServerConfig[]>();
	private serverFingerprints = new Map<string, string>();
	private liveConfigs = new Map<string, McpServerConfig>();
	private httpSessions = new Map<string, string>();
	private stderrTail = new Map<string, string>();
	private readonly closingProcs = new Set<ChildProcessWithoutNullStreams>();
	private unexpectedExits = new Map<string, number>();
	private readonly readyServers = new Set<string>();
	private disposed = false;

	constructor(output: vscode.OutputChannel) {
		this.output = output;
	}

	listTools(): McpToolDef[] {
		return [...this.tools];
	}

	showOutput(preserveFocus = false): void {
		this.output.show(preserveFocus);
	}

	getHttpServer(serverId: string): McpServerConfig | undefined {
		return this.httpMeta.get(serverId);
	}

	/** Remember settings/file MCP and reconnect, keeping extension contributions. */
	async refresh(servers: McpServerConfig[], opts?: { force?: boolean }): Promise<void> {
		this.settingsServers = servers;
		return this.connectAll(this.mergedServers(), opts?.force === true);
	}

	/**
	 * Register MCP servers owned by an extension (replaced as a set).
	 * Pass [] to remove that owner's servers. Reconnects immediately.
	 */
	async setContribution(owner: string, servers: McpServerConfig[]): Promise<void> {
		const usable = servers.filter(s => (s.command ?? '').trim() || (s.url ?? '').trim());
		// Tenant-exclusive owners keep an empty list so merge does not fall back to Cursor globals.
		if (usable.length === 0 && !this.isTenantExclusiveOwner(owner)) {
			this.contributions.delete(owner);
		} else {
			this.contributions.set(owner, usable);
		}
		return this.connectAll(this.mergedServers());
	}

	/**
	 * Product tenant owners (`triagehub:…`, `managed-services:…`, `codeforge-zuora:…`)
	 * replace Settings/Cursor MCP so the agent only sees that tenant's servers.
	 */
	private static readonly TENANT_OWNER_PREFIXES = [
		'triagehub:',
		'managed-services:',
		'codeforge-zuora:',
	];

	private isTenantExclusiveOwner(owner: string): boolean {
		return McpClientManager.TENANT_OWNER_PREFIXES.some(p => owner.startsWith(p));
	}

	private mergedServers(): McpServerConfig[] {
		const exclusive = new Map<string, McpServerConfig>();
		let hasExclusiveOwner = false;
		for (const [owner, list] of this.contributions) {
			if (!this.isTenantExclusiveOwner(owner)) continue;
			hasExclusiveOwner = true;
			for (const s of list) exclusive.set(s.id, s);
		}
		// Active product tenant contribution replaces Cursor/Settings MCP even when empty.
		if (hasExclusiveOwner) {
			return [...exclusive.values()];
		}
		const seen = new Set(this.settingsServers.map(s => s.id));
		const extra: McpServerConfig[] = [];
		for (const list of this.contributions.values()) {
			for (const s of list) {
				if (seen.has(s.id)) continue;
				seen.add(s.id);
				extra.push(s);
			}
		}
		return [...this.settingsServers, ...extra];
	}

	private async connectAll(servers: McpServerConfig[], force = false): Promise<void> {
		const run = async () => {
			const gen = ++this.refreshGen;
			const snap = {
				tools: [...this.tools],
				processes: new Map(this.processes),
				framing: new Map(this.framing),
				httpMeta: new Map(this.httpMeta),
				buffers: new Map(this.buffers),
				fingerprints: new Map(this.serverFingerprints),
				sessions: new Map(this.httpSessions),
				configs: new Map(this.liveConfigs),
			};

			const enabled = servers.filter(
				s => s.enabled && ((s.command ?? '').trim() || (s.url ?? '').trim())
			);
			for (const s of servers) {
				if (s.enabled && !(s.command ?? '').trim() && !(s.url ?? '').trim()) {
					this.output.appendLine(`[mcp] skip ${s.name || s.id}: empty command/url`);
				}
			}

			const failures: string[] = [];
			const ordered = [...enabled].sort((a, b) => {
				const score = (s: McpServerConfig) =>
					/mcp-remote|atlassian/i.test([s.command, s.name, ...(s.args ?? [])].join(' '))
						? 0
						: 1;
				return score(a) - score(b);
			});

			this.processes = new Map();
			this.framing = new Map();
			this.buffers = new Map();
			this.httpMeta = new Map();
			this.httpSessions = new Map();
			this.serverFingerprints = new Map();
			this.liveConfigs = new Map();
			this.tools = [];

			const killProc = (proc: ChildProcessWithoutNullStreams) => {
				this.closingProcs.add(proc);
				try {
					proc.kill();
				} catch {
					/* ignore */
				}
			};

			const restoreSnap = () => {
				for (const proc of this.processes.values()) killProc(proc);
				this.processes = snap.processes;
				this.framing = snap.framing;
				this.httpMeta = snap.httpMeta;
				this.buffers = snap.buffers;
				this.httpSessions = snap.sessions;
				this.serverFingerprints = snap.fingerprints;
				this.liveConfigs = snap.configs;
				this.tools = snap.tools;
			};

			const reused = new Set<string>();
			const pending: McpServerConfig[] = [];
			for (const server of ordered) {
				const placeholder = unresolvedMcpPlaceholder(server);
				if (placeholder) {
					const msg = `unresolved env ${placeholder}`;
					this.output.appendLine(`[mcp] failed ${server.name}: ${msg}\nkind: mcp_failed`);
					failures.push(formatMcpFailureEntry(server.name, msg));
					continue;
				}
				const fingerprint = mcpServerFingerprint(server);
				const previous = snap.processes.get(server.id);
				const previousHttp = snap.httpMeta.get(server.id);
				const alive = (!!previous && !previous.killed) || !!previousHttp;
				if (!force && alive && snap.fingerprints.get(server.id) === fingerprint) {
					if (previous) {
						this.processes.set(server.id, previous);
						snap.processes.delete(server.id);
						const framing = snap.framing.get(server.id);
						if (framing) this.framing.set(server.id, framing);
						const buffer = snap.buffers.get(server.id);
						if (buffer) this.buffers.set(server.id, buffer);
					}
					if (previousHttp) {
						this.httpMeta.set(server.id, previousHttp);
						snap.httpMeta.delete(server.id);
						const session = snap.sessions.get(server.id);
						if (session) this.httpSessions.set(server.id, session);
					}
					this.serverFingerprints.set(server.id, fingerprint);
					this.liveConfigs.set(server.id, server);
					for (const tool of snap.tools) {
						if (tool.serverId === server.id) this.tools.push(tool);
					}
					reused.add(server.id);
					continue;
				}
				pending.push(server);
			}

			let cursor = 0;
			const connectOne = async (server: McpServerConfig) => {
				if (gen !== this.refreshGen) return;
				const transport =
					server.transport ??
					(server.url ? 'http' : server.command ? 'stdio' : undefined);
				try {
					if (transport === 'stdio' && server.command) {
						await this.connectStdio(server);
					} else if ((transport === 'http' || server.url) && server.url) {
						await this.connectHttp(server);
					} else {
						this.output.appendLine(`[mcp] skip ${server.name}: no transport`);
					}
					this.serverFingerprints.set(server.id, mcpServerFingerprint(server));
					this.liveConfigs.set(server.id, server);
					this.unexpectedExits.delete(server.id);
				} catch (err) {
					const msg = err instanceof Error ? err.message : String(err);
					this.output.appendLine(`[mcp] failed ${server.name}: ${msg}\nkind: mcp_failed`);
					failures.push(formatMcpFailureEntry(server.name, msg));
					const proc = this.processes.get(server.id);
					if (proc) {
						killProc(proc);
						this.processes.delete(server.id);
						this.framing.delete(server.id);
					}
				}
			};
			const workers = Array.from(
				{ length: Math.min(MCP_CONNECT_CONCURRENCY, pending.length) },
				async () => {
					for (;;) {
						const index = cursor;
						cursor += 1;
						if (index >= pending.length || gen !== this.refreshGen) return;
						await connectOne(pending[index]);
					}
				}
			);
			await Promise.all(workers);

			if (gen !== this.refreshGen) {
				restoreSnap();
				return;
			}

			if (
				this.tools.length === 0 &&
				snap.tools.length > 0 &&
				enabled.length > 0 &&
				reused.size === 0
			) {
				restoreSnap();
				this.lastRefreshSummary = `Kept ${snap.tools.length} previous tool(s); refresh loaded 0. ${failures.join(' | ')}`;
				this.output.appendLine(`[mcp] ${this.lastRefreshSummary}`);
				return;
			}

			for (const proc of snap.processes.values()) killProc(proc);
			void this.publishTools();
			this.lastRefreshSummary =
				failures.length === 0
					? `Loaded ${this.tools.length} tool(s) from ${enabled.length} server(s).`
					: `Loaded ${this.tools.length} tool(s). Failures: ${failures.join(' | ')}\nkind: mcp_failed`;
			this.output.appendLine(`[mcp] ${this.lastRefreshSummary}`);
		};

		this.refreshLock = this.refreshLock.then(run, run);
		await this.refreshLock;
	}

	private publishTools(): void {
		void publishMcpDescriptors(
			this.tools.map(tool => ({
				server: tool.serverName,
				name: tool.name,
				description: tool.description,
				inputSchema: tool.inputSchema,
			}))
		).catch(() => undefined);
	}

	async callTool(fullName: string, args: Record<string, unknown>): Promise<string> {
		const selected = selectMcpTool(this.tools, fullName);
		if (selected.ambiguous) {
			throw new Error(
				`Ambiguous MCP tool "${fullName}". Use one of: ${selected.ambiguous.join(', ')}`
			);
		}
		const tool = selected.tool;
		if (!tool) {
			const available = this.tools.map(t => t.fullName).slice(0, 40);
			const hint = available.length
				? ` Available: ${available.join(', ')}${this.tools.length > 40 ? '…' : ''}`
				: ' No MCP tools loaded — run CodeForge: Refresh MCP Servers (check Output → CodeForge MCP).';
			throw new Error(`Unknown MCP tool: ${fullName}.${hint}`);
		}
		if (this.processes.has(tool.serverId)) {
			const result = await this.rpc(tool.serverId, 'tools/call', {
				name: tool.name,
				arguments: args,
			});
			return formatMcpResult(result);
		}
		const http = this.httpMeta.get(tool.serverId);
		if (http?.url) {
			return this.invokeHttp(http, tool.name, args);
		}
		throw new Error(`MCP server ${tool.serverName} is not connected`);
	}

	private httpHeaders(server: McpServerConfig): Record<string, string> {
		const headers: Record<string, string> = {
			'Content-Type': 'application/json',
			Accept: 'application/json, text/event-stream',
			...(server.headers ?? {}),
		};
		if (server.apiKey && !headers.Authorization && !headers.authorization) {
			headers.Authorization = `Bearer ${server.apiKey}`;
		}
		return headers;
	}

	async invokeHttp(
		server: McpServerConfig,
		name: string,
		args: Record<string, unknown>
	): Promise<string> {
		const data = await this.postHttp(server, 'tools/call', { name, arguments: args });
		if (data.error) {
			throw new Error(data.error.message ?? 'MCP error');
		}
		return formatMcpResult(data.result);
	}

	dispose(): Promise<void> {
		this.disposed = true;
		for (const proc of this.processes.values()) {
			this.closingProcs.add(proc);
			try {
				proc.kill();
			} catch {
				/* ignore */
			}
		}
		this.processes.clear();
		this.framing.clear();
		this.pending.clear();
		this.buffers.clear();
		this.tools = [];
		this.httpMeta.clear();
		this.httpSessions.clear();
		this.liveConfigs.clear();
		return Promise.resolve();
	}

	private async connectStdio(server: McpServerConfig, framingOverride?: StdioFraming): Promise<void> {
		const placeholder = unresolvedMcpPlaceholder(server);
		if (placeholder) throw new Error(`unresolved env ${placeholder}`);
		const framing = framingOverride ?? detectStdioFraming(server);
		try {
			await this.openStdio(server, framing);
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			const stderr = this.stderrTail.get(server.id) ?? '';
			if (framingOverride || !shouldRetryStdioFraming(message, stderr)) throw err;
			const proc = this.processes.get(server.id);
			if (proc) {
				this.closingProcs.add(proc);
				try {
					proc.kill();
				} catch {
					/* ignore */
				}
				this.processes.delete(server.id);
			}
			const next: StdioFraming = framing === 'ndjson' ? 'content-length' : 'ndjson';
			this.output.appendLine(`[mcp] ${server.name}: framing retry as ${next}`);
			await this.openStdio(server, next);
		}
	}

	private async openStdio(server: McpServerConfig, framing: StdioFraming): Promise<void> {
		const { command, args } = resolveStdioSpawn(server);
		this.output.appendLine(`[mcp] starting ${server.name} (${framing})`);
		this.stderrTail.set(server.id, '');

		const readyHint = /mcp-remote/i.test([server.command, ...(server.args ?? [])].join(' '));
		const npx = /^npx(\.cmd)?$/i.test((server.command ?? '').trim());
		const readyPromise = readyHint || npx ? deferred<void>() : undefined;
		const fileEnv = loadStdioEnvFile(server);
		const proc = spawn(command, args, {
			env: { ...process.env, ...fileEnv, ...(server.env ?? {}) },
			shell: false,
			windowsHide: true,
			stdio: ['pipe', 'pipe', 'pipe'],
		});
		this.processes.set(server.id, proc);
		this.framing.set(server.id, framing);
		this.buffers.set(server.id, Buffer.alloc(0));
		this.liveConfigs.set(server.id, server);

		proc.stdout.on('data', (chunk: Buffer) => {
			this.onData(server.id, chunk);
		});
		proc.stderr.on('data', (chunk: Buffer) => {
			const text = chunk.toString('utf8');
			const prev = this.stderrTail.get(server.id) ?? '';
			this.stderrTail.set(server.id, (prev + text).slice(-4000));
			const trimmed = text.trim();
			if (trimmed) {
				this.output.appendLine(`[mcp:${server.name}] ${trimmed.slice(0, 500)}`);
			}
			const login = /https?:\/\/\S+/.exec(text);
			if (login && readyHint) {
				this.output.appendLine(`[mcp:${server.name}] login: ${login[0]}`);
			}
			if (
				readyPromise &&
				/Local STDIO server running|Proxy established successfully|stdio transport started|Server started|Starting .+ MCP Server|server is running/i.test(
					text
				)
			) {
				readyPromise.resolve();
			}
		});
		proc.on('error', err => {
			this.output.appendLine(`[mcp:${server.name}] spawn error: ${err.message}`);
		});
		proc.on('exit', code => {
			this.onStdioExit(server, proc, code);
		});

		if (readyPromise && readyHint) {
			await Promise.race([
				readyPromise.promise,
				sleep(MCP_REMOTE_READY_MS).then(() => {
					throw new Error(
						'Timed out waiting for mcp-remote (OAuth / proxy). Complete browser login if prompted, then Refresh MCP again.'
					);
				}),
			]);
		} else if (readyPromise && npx) {
			await Promise.race([readyPromise.promise, sleep(MCP_NPX_INITIALIZE_MS)]);
		} else {
			await sleep(400);
		}

		await this.rpc(server.id, 'initialize', {
			protocolVersion: '2024-11-05',
			capabilities: {},
			clientInfo: { name: 'codeforge', version: '0.1.0' },
		});
		await this.rpc(server.id, 'notifications/initialized', {});
		const listed = (await this.rpc(server.id, 'tools/list', {})) as {
			tools?: Array<{
				name: string;
				description?: string;
				inputSchema?: Record<string, unknown>;
				annotations?: { readOnlyHint?: boolean };
			}>;
		};
		this.rememberTools(server, listed.tools ?? []);
		this.readyServers.add(server.id);
		this.output.appendLine(`[mcp] ${server.name}: ${(listed.tools ?? []).length} tool(s)`);
	}

	private onStdioExit(
		server: McpServerConfig,
		proc: ChildProcessWithoutNullStreams,
		code: number | null
	): void {
		this.output.appendLine(`[mcp:${server.name}] exited ${code}`);
		const intentional = this.closingProcs.has(proc);
		if (intentional) this.closingProcs.delete(proc);
		if (this.processes.get(server.id) !== proc) return;
		this.processes.delete(server.id);
		this.framing.delete(server.id);
		this.buffers.delete(server.id);
		this.rejectPendingForServer(server.id, `MCP server ${server.name} exited (${code ?? '?'})`);
		if (intentional || this.disposed || !this.readyServers.has(server.id)) return;
		this.readyServers.delete(server.id);
		this.tools = this.tools.filter(tool => tool.serverId !== server.id);
		this.publishTools();
		const attempts = (this.unexpectedExits.get(server.id) ?? 0) + 1;
		this.unexpectedExits.set(server.id, attempts);
		if (attempts > 1) {
			this.output.appendLine(`[mcp] ${server.name}: exit — stayed down until Refresh`);
			return;
		}
		const cfg = this.liveConfigs.get(server.id);
		if (!cfg) return;
		void this.connectStdio(cfg).catch(err => {
			const msg = err instanceof Error ? err.message : String(err);
			this.output.appendLine(`[mcp] failed ${server.name}: ${msg}\nkind: mcp_failed`);
		});
	}

	private rememberTools(
		server: McpServerConfig,
		listed: Array<{
			name: string;
			description?: string;
			inputSchema?: Record<string, unknown>;
			annotations?: { readOnlyHint?: boolean };
		}>
	): void {
		this.tools = this.tools.filter(tool => tool.serverId !== server.id);
		for (const tool of listed) {
			this.tools.push({
				serverId: server.id,
				serverName: server.name,
				name: tool.name,
				fullName: `${sanitizeName(server.name)}__${tool.name}`,
				description: tool.description,
				inputSchema: tool.inputSchema,
				readOnlyHint: tool.annotations?.readOnlyHint === true,
			});
		}
	}

	private async connectHttp(server: McpServerConfig): Promise<void> {
		const placeholder = unresolvedMcpPlaceholder(server);
		if (placeholder) throw new Error(`unresolved env ${placeholder}`);
		const initBody = {
			protocolVersion: '2024-11-05',
			capabilities: {},
			clientInfo: { name: 'codeforge', version: '0.1.0' },
		};
		let listed: JsonRpcBody;
		try {
			await this.postHttp(server, 'initialize', initBody);
			await this.postHttp(server, 'notifications/initialized', {});
			listed = await this.postHttp(server, 'tools/list', {});
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			const status = /^MCP HTTP (\d+)/.exec(message);
			if (!isHttpInitializeFallback(status ? Number(status[1]) : 0, message)) throw err;
			this.httpSessions.delete(server.id);
			listed = await this.postHttp(server, 'tools/list', {});
		}
		if (listed.error) throw new Error(listed.error.message ?? 'MCP list error');
		const result = listed.result as {
			tools?: Array<{
				name: string;
				description?: string;
				inputSchema?: Record<string, unknown>;
				annotations?: { readOnlyHint?: boolean };
			}>;
		};
		this.rememberTools(server, result?.tools ?? []);
		this.readyServers.add(server.id);
		this.httpMeta.set(server.id, server);
		this.output.appendLine(
			`[mcp] ${server.name}: ${(result?.tools ?? []).length} tool(s) (http)`
		);
	}

	private async postHttp(
		server: McpServerConfig,
		method: string,
		params: unknown
	): Promise<JsonRpcBody> {
		const url = server.url;
		if (!url) throw new Error(`MCP server ${server.name} has no url`);
		const id = this.nextId++;
		const isNotification = method.startsWith('notifications/');
		const payload = isNotification
			? { jsonrpc: '2.0', method, params }
			: { jsonrpc: '2.0', id, method, params };
		const headers = applyMcpSessionHeader(
			this.httpHeaders(server),
			this.httpSessions.get(server.id)
		);
		const ctrl = new AbortController();
		const timer = setTimeout(() => ctrl.abort(), MCP_HTTP_TIMEOUT_MS);
		let res: Response;
		try {
			res = await fetch(url, {
				method: 'POST',
				headers,
				body: JSON.stringify(payload),
				signal: ctrl.signal,
			});
		} catch (err) {
			if (ctrl.signal.aborted) throw new Error(`MCP HTTP timeout calling ${server.name}`);
			throw err;
		} finally {
			clearTimeout(timer);
		}
		const sessionHeader = res.headers.get('mcp-session-id');
		if (sessionHeader) this.httpSessions.set(server.id, sessionHeader);
		const text = await res.text();
		if (!text.trim() && (res.status === 200 || res.status === 202 || res.status === 204)) {
			return {};
		}
		if (!res.ok) {
			throw new Error(`MCP HTTP ${res.status}: ${text.slice(0, 300)}`);
		}
		const contentType = res.headers.get('content-type') ?? '';
		if (contentType.includes('text/event-stream')) {
			const parsed = parseSseJsonRpc(text, isNotification ? undefined : id);
			if (!parsed) throw new Error(`MCP HTTP SSE had no JSON-RPC payload from ${server.name}`);
			return parsed;
		}
		return JSON.parse(text) as JsonRpcBody;
	}

	private onData(serverId: string, chunk: Buffer): void {
		const prev = this.buffers.get(serverId) ?? Buffer.alloc(0);
		let buf = Buffer.concat([prev, chunk]);
		const framing = this.framing.get(serverId) ?? 'content-length';

		if (framing === 'ndjson') {
			for (;;) {
				const nl = buf.indexOf(0x0a);
				if (nl < 0) {
					this.buffers.set(serverId, buf);
					return;
				}
				const line = buf.subarray(0, nl).toString('utf8').replace(/\r$/, '').trim();
				buf = buf.subarray(nl + 1);
				if (line.startsWith('{')) {
					this.handleMessage(line);
				}
			}
		}

		for (;;) {
			const headerEnd = indexOfDoubleCrlf(buf);
			if (headerEnd < 0) {
				// Fallback: NDJSON line (some servers mix)
				const nl = buf.indexOf(0x0a);
				if (nl < 0) {
					this.buffers.set(serverId, buf);
					return;
				}
				const line = buf.subarray(0, nl).toString('utf8').trim();
				buf = buf.subarray(nl + 1);
				if (line.startsWith('{')) {
					this.handleMessage(line);
				}
				continue;
			}
			const header = buf.subarray(0, headerEnd).toString('utf8');
			const match = /Content-Length:\s*(\d+)/i.exec(header);
			if (!match) {
				const nl = buf.indexOf(0x0a);
				if (nl < 0) {
					this.buffers.set(serverId, buf);
					return;
				}
				const line = buf.subarray(0, nl).toString('utf8').trim();
				buf = buf.subarray(nl + 1);
				if (line.startsWith('{')) {
					this.handleMessage(line);
				}
				continue;
			}
			const length = Number(match[1]);
			const bodyStart = headerEnd + 4;
			if (buf.length < bodyStart + length) {
				this.buffers.set(serverId, buf);
				return;
			}
			const body = buf.subarray(bodyStart, bodyStart + length).toString('utf8');
			buf = buf.subarray(bodyStart + length);
			this.handleMessage(body);
		}
	}

	private rejectPendingForServer(serverId: string, message: string): void {
		const err = new Error(message);
		for (const [id, p] of this.pending) {
			if (p.serverId !== serverId) continue;
			this.pending.delete(id);
			p.reject(err);
		}
	}

	private handleMessage(raw: string): void {
		try {
			const msg = JSON.parse(raw) as JsonRpcResponse;
			if (msg.id === undefined) return;
			const id = Number(msg.id);
			const p = this.pending.get(id);
			if (!p) return;
			this.pending.delete(id);
			if (msg.error) {
				p.reject(new Error(msg.error.message ?? 'RPC error'));
			} else {
				p.resolve(msg.result);
			}
		} catch (err) {
			this.output.appendLine(`[mcp] bad message: ${String(err)}`);
		}
	}

	private rpc(
		serverId: string,
		method: string,
		params: unknown,
		timeoutMs?: number
	): Promise<unknown> {
		const proc = this.processes.get(serverId);
		if (!proc) {
			return Promise.reject(new Error('MCP process not running'));
		}
		const id = this.nextId++;
		const isNotification = method.startsWith('notifications/');
		const payloadObj = isNotification
			? { jsonrpc: '2.0', method, params }
			: { jsonrpc: '2.0', id, method, params };
		const payload = JSON.stringify(payloadObj);
		const framing = this.framing.get(serverId) ?? 'content-length';
		const frame =
			framing === 'ndjson'
				? `${payload}\n`
				: `Content-Length: ${Buffer.byteLength(payload, 'utf8')}\r\n\r\n${payload}`;

		return new Promise((resolve, reject) => {
			if (isNotification) {
				proc.stdin.write(frame);
				resolve({});
				return;
			}
			this.pending.set(id, { serverId, resolve, reject });
			proc.stdin.write(frame);
			const timeout =
				timeoutMs ?? (framing === 'ndjson' ? 45_000 : 15_000);
			setTimeout(() => {
				const p = this.pending.get(id);
				if (p) {
					this.pending.delete(id);
					reject(new Error(`MCP timeout: ${method}`));
				}
			}, timeout);
		});
	}
}

export function detectStdioFraming(server: McpServerConfig): StdioFraming {
	const blob = [server.command, ...(server.args ?? [])].join(' ');
	// These parse one JSON object per stdin line. Content-Length is a syntax error for them.
	if (/mcp-remote|zuora-mcp/i.test(blob)) return 'ndjson';
	return 'content-length';
}

/**
 * Avoid `shell: true` on Windows — stdin often never reaches the MCP process.
 * Prefer `node npx-cli.js …` when the command is npx.
 * Important: in the VS Code / Electron extension host, `process.execPath` is the
 * editor binary — not Node — so we resolve a real `node` from PATH.
 */
function resolveStdioSpawn(server: McpServerConfig): { command: string; args: string[] } {
	const cmd = (server.command ?? '').trim();
	const args = [...(server.args ?? [])];
	if (/^npx(\.cmd)?$/i.test(cmd)) {
		const nodePath = findNodeExecutable();
		const npxCli = path.join(path.dirname(nodePath), 'node_modules', 'npm', 'bin', 'npx-cli.js');
		return { command: nodePath, args: [npxCli, ...args] };
	}
	return { command: cmd, args };
}

function findNodeExecutable(): string {
	// Real Node (not Electron / CodeForgeZ.exe).
	if (/[/\\]node(\.exe)?$/i.test(process.execPath)) {
		return process.execPath;
	}
	try {
		if (process.platform === 'win32') {
			const out = execFileSync('where.exe', ['node'], {
				encoding: 'utf8',
				windowsHide: true,
			});
			const first = out
				.split(/\r?\n/)
				.map(s => s.trim())
				.find(s => /node\.exe$/i.test(s) && !/electron/i.test(s));
			if (first) return first;
		} else {
			const out = execFileSync('which', ['node'], { encoding: 'utf8' }).trim();
			if (out) return out;
		}
	} catch {
		/* fall through */
	}
	const programFiles = process.env['ProgramFiles'] || 'C:\\Program Files';
	const candidates = [
		path.join(programFiles, 'nodejs', 'node.exe'),
		path.join(process.env['ProgramFiles(x86)'] || '', 'nodejs', 'node.exe'),
		'/usr/local/bin/node',
		'/usr/bin/node',
	];
	for (const c of candidates) {
		try {
			accessSync(c, constants.X_OK);
			return c;
		} catch {
			/* try next */
		}
	}
	// Last resort — may still fail in Electron host.
	return process.platform === 'win32' ? 'node.exe' : 'node';
}

function loadStdioEnvFile(server: McpServerConfig): Record<string, string> {
	const envFile = server.envFile?.trim();
	if (!envFile) return {};
	try {
		return parseEnvFile(envFile);
	} catch {
		return {};
	}
}

function sleep(ms: number): Promise<void> {
	return new Promise(resolve => setTimeout(resolve, ms));
}

function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void; reject: (e: Error) => void } {
	let resolve!: (v: T) => void;
	let reject!: (e: Error) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

function indexOfDoubleCrlf(buf: Buffer): number {
	for (let i = 0; i < buf.length - 3; i++) {
		if (buf[i] === 13 && buf[i + 1] === 10 && buf[i + 2] === 13 && buf[i + 3] === 10) {
			return i;
		}
	}
	return -1;
}

function sanitizeName(name: string): string {
	return name.replace(/[^a-zA-Z0-9_-]/g, '_');
}

let sharedMcp: McpClientManager | undefined;

export function initMcp(output: vscode.OutputChannel): McpClientManager {
	sharedMcp = new McpClientManager(output);
	return sharedMcp;
}

export function getMcp(): McpClientManager | undefined {
	return sharedMcp;
}

/**
 * Cross-turn tool protocol: assemble, normalize, and fit to the prompt budget.
 * Pure — no vscode.
 */

import { clipData, clipToolOutput } from './clip';
import {
	normalizeToolProtocolHistory,
	softCompactToolResults,
	type ToolHistoryMessage,
} from './toolHistory';

export interface ProtocolToolCall {
	id: string;
	type: 'function';
	function: { name: string; arguments: string };
}

/** One stored protocol row for a user turn. */
export interface ProtocolEntry {
	turn: number;
	role: 'assistant' | 'tool';
	content: string;
	toolCallId?: string;
	name?: string;
	toolCalls?: ProtocolToolCall[];
}

export interface VisibleHistoryMessage {
	role: 'user' | 'assistant';
	content: string;
}

export type ProtocolHistoryMessage = ToolHistoryMessage;

const IMAGE_TOKEN_ESTIMATE = 1024;

export function protocolTurns(entries: ProtocolEntry[] | undefined): Set<number> {
	const turns = new Set<number>();
	for (const entry of entries ?? []) {
		if (Number.isFinite(entry.turn)) turns.add(entry.turn);
	}
	return turns;
}

export function protocolThroughTurns(entries: ProtocolEntry[] | undefined, userTurnsKept: number): ProtocolEntry[] {
	return (entries ?? []).filter(entry => entry.turn < userTurnsKept);
}

function protocolMessage(entry: ProtocolEntry): ProtocolHistoryMessage {
	if (entry.role === 'tool') {
		return {
			role: 'tool',
			content: entry.content,
			tool_call_id: entry.toolCallId,
			name: entry.name,
		};
	}
	const message: ProtocolHistoryMessage = {
		role: 'assistant',
		content: entry.content,
	};
	if (entry.toolCalls?.length) message.tool_calls = entry.toolCalls;
	return message;
}

/**
 * Interleave stored tool protocol after each user request and before that turn's final reply.
 * Visible history is the chat text. Protocol rows are the tool calls of the same turn index.
 */
export function assembleProtocolHistory(
	visible: VisibleHistoryMessage[],
	protocol: ProtocolEntry[] | undefined
): ProtocolHistoryMessage[] {
	const byTurn = new Map<number, ProtocolEntry[]>();
	for (const entry of protocol ?? []) {
		const list = byTurn.get(entry.turn) ?? [];
		list.push(entry);
		byTurn.set(entry.turn, list);
	}
	const out: ProtocolHistoryMessage[] = [];
	let turn = -1;
	for (const message of visible) {
		if (message.role === 'user') {
			turn += 1;
			out.push({ role: 'user', content: message.content });
			for (const entry of byTurn.get(turn) ?? []) out.push(protocolMessage(entry));
			continue;
		}
		out.push({ role: 'assistant', content: message.content });
	}
	normalizeToolProtocolHistory(out);
	return out;
}

/** Text the compaction prompt may see. Tool rows and tool-call assistants stay out. */
export function textHistoryForCompaction(
	history: ProtocolHistoryMessage[]
): Array<{ role: 'user' | 'assistant'; content: string }> {
	const out: Array<{ role: 'user' | 'assistant'; content: string }> = [];
	for (const message of history) {
		if (message.role !== 'user' && message.role !== 'assistant') continue;
		if (message.role === 'assistant' && message.tool_calls?.length) continue;
		const content = typeof message.content === 'string' ? message.content : '';
		out.push({ role: message.role, content });
	}
	return out;
}

export function estimateHistoryTokens(messages: ProtocolHistoryMessage[], toolSchemaChars = 0): number {
	let chars = toolSchemaChars;
	let images = 0;
	for (const message of messages) {
		if (Array.isArray(message.content)) {
			for (const part of message.content) {
				if (part.type === 'image_url') images += 1;
				else chars += part.text?.length ?? 0;
			}
			chars += JSON.stringify({ ...message, content: undefined }).length;
		} else {
			chars += JSON.stringify(message).length;
		}
	}
	return Math.ceil(chars / 4) + images * IMAGE_TOKEN_ESTIMATE;
}

function plain(content: ProtocolHistoryMessage['content']): string {
	if (typeof content === 'string') return content;
	if (Array.isArray(content)) return content.map(part => part.text ?? '').join('');
	return '';
}

/** Index of the last completed user turn. The final message is the current user request. */
export function lastCompletedTurnStart(messages: ProtocolHistoryMessage[]): number {
	let lastUser = -1;
	let previousUser = -1;
	for (let i = 0; i < messages.length; i++) {
		if (messages[i].role !== 'user') continue;
		previousUser = lastUser;
		lastUser = i;
	}
	return previousUser;
}

function toolCountFrom(messages: ProtocolHistoryMessage[], from: number): number {
	let count = 0;
	for (let i = Math.max(0, from); i < messages.length; i++) {
		if (messages[i].role === 'tool') count += 1;
	}
	return count;
}

function shrinkTools(
	messages: ProtocolHistoryMessage[],
	from: number,
	to: number,
	maxChars: number
): ProtocolHistoryMessage[] {
	return messages.map((message, index) => {
		if (index < from || index >= to || message.role !== 'tool') return message;
		const text = plain(message.content);
		if (text.length <= maxChars) return message;
		return {
			...message,
			content: clipToolOutput(message.name || '', text, maxChars),
		};
	});
}

function digestOlder(messages: ProtocolHistoryMessage[], keepFrom: number): string {
	return messages
		.slice(messages[0]?.role === 'system' ? 1 : 0, keepFrom)
		.map(message => {
			const text = plain(message.content);
			if (message.role === 'tool') {
				return `tool:${message.name || '?'}: ${clipToolOutput(message.name || '', text, 240)}`;
			}
			if (message.role === 'assistant' && message.tool_calls?.length) {
				return `assistant tools: ${message.tool_calls.map(call => call.function.name).join(', ')}`;
			}
			return `${message.role}: ${clipData(text, 400)}`;
		})
		.join('\n');
}

function compactBefore(messages: ProtocolHistoryMessage[], keepFrom: number): ProtocolHistoryMessage[] {
	if (keepFrom <= 1) return messages;
	const system = messages[0]?.role === 'system' ? messages[0] : { role: 'system' as const, content: '' };
	const head = messages.slice(messages[0]?.role === 'system' ? 1 : 0, keepFrom);
	const tail = messages.slice(keepFrom);
	if (head.length < 2 || tail[0]?.role !== 'user') return messages;
	const digest = digestOlder(messages, keepFrom);
	const next: ProtocolHistoryMessage[] = [
		system,
		{
			role: 'user',
			content: `Summary of older turns (tool results abbreviated):\n${clipData(digest, 6000)}`,
		},
		...tail,
	];
	normalizeToolProtocolHistory(next);
	return next;
}

export interface FitHistoryOptions {
	promptBudget: number;
	toolCap: number;
	toolSchemaChars?: number;
}

export interface FitHistoryResult {
	messages: ProtocolHistoryMessage[];
	/** Digest of turns folded away so the caller can store it as the rolling summary. */
	compactedDigest?: string;
}

/**
 * Fit an assembled request to the prompt budget.
 * Recorded tool text stays while the request fits. Older results shrink first.
 * The last completed turn stays unless that turn alone does not fit.
 */
export function fitHistoryToPromptBudget(
	messages: ProtocolHistoryMessage[],
	opts: FitHistoryOptions
): FitHistoryResult {
	const schema = opts.toolSchemaChars ?? 0;
	const over = (rows: ProtocolHistoryMessage[]) => estimateHistoryTokens(rows, schema) > opts.promptBudget;
	let next = messages.map(message => ({ ...message }));
	if (!over(next)) return { messages: next };

	const lastStart = lastCompletedTurnStart(next);
	const keepRecent = lastStart > 0 ? toolCountFrom(next, lastStart) : 0;
	let cap = Math.max(400, Math.floor(opts.toolCap * 0.55));
	while (over(next) && cap >= 400) {
		const before = next;
		next = softCompactToolResults(next, cap, keepRecent) as ProtocolHistoryMessage[];
		const unchanged = next.every(
			(message, index) => plain(message.content) === plain(before[index]?.content)
		);
		cap = Math.floor(cap * 0.7);
		if (unchanged && cap < 400) break;
	}

	if (over(next) && lastStart > 0) {
		const system = next[0]?.role === 'system' ? [next[0]] : [];
		const lastAlone = [...system, ...next.slice(lastStart)];
		if (over(lastAlone)) {
			next = shrinkTools(next, lastStart, next.length, opts.toolCap);
		}
	}

	let compactedDigest: string | undefined;
	if (over(next) && lastStart > 1) {
		compactedDigest = clipData(digestOlder(next, lastStart), 6000);
		next = compactBefore(next, lastStart);
	}

	if (over(next) && lastStart > 0) {
		next = shrinkTools(next, lastStart, next.length, Math.max(400, Math.floor(opts.toolCap * 0.55)));
	}
	return compactedDigest ? { messages: next, compactedDigest } : { messages: next };
}

export function tracesForPriorContext<T extends { turn?: number }>(
	traces: T[],
	protocol: ProtocolEntry[] | undefined
): T[] {
	const covered = protocolTurns(protocol);
	if (!covered.size) return traces;
	return traces.filter(trace => trace.turn === undefined || !covered.has(trace.turn));
}

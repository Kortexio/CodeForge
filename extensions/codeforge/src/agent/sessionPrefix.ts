/**
 * Session-stable prompt prefix: frozen system + tools, append-only history,
 * and the compacted prompt stored for the next turn.
 */

import type { ProtocolHistoryMessage } from './protocolHistory';

export type PrefixMode = 'ask' | 'plan' | 'explore' | 'coach' | 'agent';

export interface SessionPromptPrefix {
	mode: PrefixMode;
	model: string;
	system: string;
	toolNames: string[];
	skillCatalog: string;
}

export interface PrefixMessage {
	role: string;
	content?: unknown;
	tool_call_id?: string;
	name?: string;
	tool_calls?: unknown;
	reasoning_content?: string;
}

export function prefixMode(opts: {
	askMode?: boolean;
	planMode?: boolean;
	exploreOnly?: boolean;
	coachMode?: boolean;
}): PrefixMode {
	if (opts.coachMode) return 'coach';
	if (opts.exploreOnly) return 'explore';
	if (opts.askMode) return 'ask';
	if (opts.planMode) return 'plan';
	return 'agent';
}

export function prefixMatches(
	stored: SessionPromptPrefix | undefined,
	mode: PrefixMode,
	model: string
): stored is SessionPromptPrefix {
	return !!stored && stored.mode === mode && stored.model === model && stored.system.length > 0;
}

export function formatVariableTail(parts: Array<string | undefined>): string {
	return parts
		.map(part => (part ?? '').trim())
		.filter(Boolean)
		.join('\n\n');
}

export function stripThinkSwitchTag(text: string): string {
	return text.replace(/(?:\s|\n)*\/(?:no_)?think\s*$/i, '').trimEnd();
}

/** Persist /no_think or /think on a user message the first time it is sent. */
export function stampThinkTagOnLastUser<T extends { role: string; content?: unknown }>(
	messages: T[],
	disableThinking: boolean
): T[] {
	const tag = disableThinking ? '/no_think' : '/think';
	const opposite = disableThinking ? '/think' : '/no_think';
	let idx = -1;
	for (let i = messages.length - 1; i >= 0; i--) {
		if (messages[i].role === 'user' && typeof messages[i].content === 'string') {
			idx = i;
			break;
		}
	}
	if (idx < 0) return messages;
	const body = String(messages[idx].content);
	if (body.includes(tag)) return messages;
	const cleaned = body.replace(new RegExp(`(?:\\s|\\n)*${opposite}\\s*$`), '').trimEnd();
	const next = messages.map(message => ({ ...message }));
	next[idx] = { ...next[idx], content: `${cleaned}\n${tag}` };
	return next;
}

export function historyWithoutSystem<T extends { role: string }>(messages: T[]): T[] {
	return messages.filter(message => message.role !== 'system').map(message => ({ ...message }));
}

export function promptHistoryFromUnknown(raw: unknown): PrefixMessage[] | undefined {
	if (!Array.isArray(raw) || !raw.length) return undefined;
	const out: PrefixMessage[] = [];
	for (const row of raw) {
		if (!row || typeof row !== 'object') return undefined;
		const role = (row as { role?: unknown }).role;
		if (role !== 'user' && role !== 'assistant' && role !== 'tool') return undefined;
		out.push(row as PrefixMessage);
	}
	return out;
}

export function asProtocolHistory(rows: PrefixMessage[]): ProtocolHistoryMessage[] {
	return rows.map(row => {
		const message = { ...(row as ProtocolHistoryMessage) };
		message.role = row.role as ProtocolHistoryMessage['role'];
		message.content = typeof row.content === 'string' ? row.content : JSON.stringify(row.content ?? '');
		return message;
	});
}

/** Last user request stays word for word after compact; recent tail stays intact. */
export function compactTailStart(messages: Array<{ role: string }>, preferFrom: number): number {
	let start = Math.max(1, Math.min(preferFrom, messages.length));
	while (start > 1 && messages[start]?.role === 'tool') start -= 1;
	if (start > 1 && messages[start - 1]?.role === 'assistant') start -= 1;
	let lastUser = -1;
	for (let i = messages.length - 1; i >= 1; i--) {
		if (messages[i].role === 'user') {
			lastUser = i;
			break;
		}
	}
	if (lastUser >= 1) start = Math.min(start, lastUser);
	return Math.max(1, start);
}

export function rebuildAfterCompact<T extends { role: string; content?: unknown }>(
	system: T,
	summaryUser: T,
	previous: T[],
	keepFrom: number
): T[] {
	const tail = previous.slice(keepFrom).filter(message => message.role !== 'system');
	return [system, summaryUser, ...tail];
}

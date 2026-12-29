/**
 * Build the outbound payload so round N+1 starts with the same bytes as round N.
 */

import { createHash } from 'crypto';
import { stripReasoningFromMessages, stripThinkBlocks } from './llmThinking';

export interface OutboundMessage {
	role: string;
	content?: unknown;
	tool_call_id?: string;
	name?: string;
	tool_calls?: unknown;
	reasoning?: string | null;
	reasoning_content?: string | null;
	thinking?: string | null;
}

/**
 * Sanitize for the wire without rewriting messages already sent.
 * Reasoning already present on assistant rows stays for the rest of this turn.
 */
export function outboundMessages<T extends OutboundMessage>(messages: T[], keepReasoning: boolean): T[] {
	const strippedThink = messages.map(message => {
		const next: OutboundMessage = { ...message };
		if (typeof next.content === 'string') {
			next.content = stripThinkBlocks(next.content);
		}
		return next as T;
	});
	if (!keepReasoning) {
		return stripReasoningFromMessages(strippedThink, { keepCurrentTurn: false });
	}
	return strippedThink.map(message => {
		const next: OutboundMessage = { ...message };
		const kept =
			message.role === 'assistant'
				? String(message.reasoning_content || message.reasoning || message.thinking || '')
				: '';
		delete next.reasoning;
		delete next.thinking;
		if (kept) next.reasoning_content = kept;
		else delete next.reasoning_content;
		return next as T;
	});
}

export function prefixBytes(messages: OutboundMessage[], tools: unknown): string {
	return JSON.stringify({ messages, tools });
}

/** Wire snapshot of one request: tools plus each outbound message, already sanitized. */
export interface OutboundPrefixSnapshot {
	digest: string;
	toolsJson: string;
	messageJson: string[];
}

export function snapshotOutboundPrefix(messages: unknown, tools: unknown): OutboundPrefixSnapshot {
	const messageList = Array.isArray(messages) ? messages : [];
	const messageJson = messageList.map(message => JSON.stringify(message));
	const toolsJson = JSON.stringify(tools ?? null);
	const digest = createHash('sha256')
		.update(JSON.stringify({ messages: messageList, tools: tools ?? null }))
		.digest('hex');
	return { digest, toolsJson, messageJson };
}

/**
 * True when the previous request is an exact prefix of this one: same tools, and every
 * earlier message is unchanged. Compact, a rewritten system prompt, or a tool-list change
 * returns false.
 */
export function outboundPrefixContinues(
	previous: OutboundPrefixSnapshot,
	current: OutboundPrefixSnapshot
): boolean {
	if (previous.toolsJson !== current.toolsJson) return false;
	if (current.messageJson.length < previous.messageJson.length) return false;
	for (let i = 0; i < previous.messageJson.length; i++) {
		if (previous.messageJson[i] !== current.messageJson[i]) return false;
	}
	return true;
}

/**
 * Older builds stored a steer as an extra user message. That shifted every
 * later tool trace and protocol row by one turn. Fold those extras only when
 * a tool trace proves the extra user message was the steer, then map the old
 * turn indexes back onto the turn they belong to.
 *
 * A later real question can also sit next to a user message when the previous
 * turn never saved its assistant reply. That question stays a user message.
 */

export interface LegacySteerNote {
	turn: number;
	text: string;
	timestamp: string;
}

export interface LegacyTurnHint {
	turn?: number;
	timestamp?: string;
}

export interface LegacySteerFold<T extends { role: string; content: string; timestamp: string }> {
	messages: T[];
	oldToNew: Map<number, number>;
	steers: LegacySteerNote[];
	lastTurn: number;
	/** Stored message index for each kept message, in kept order. */
	keptIndexes: number[];
}

function hintTime(hint: LegacyTurnHint): number {
	const at = Date.parse(hint.timestamp ?? '');
	return Number.isFinite(at) ? at : NaN;
}

function nextUserTimestamp(
	messages: Array<{ role: string; timestamp: string }>,
	fromIndex: number
): string | undefined {
	for (let i = fromIndex + 1; i < messages.length; i++) {
		if (messages[i]?.role === 'user') return messages[i].timestamp;
	}
	return undefined;
}

/** True when a tool trace for this turn was recorded after the extra user message and before the next user turn. */
export function isLegacySteerMessage(
	oldTurn: number,
	steerTimestamp: string,
	nextUserTs: string | undefined,
	hints: LegacyTurnHint[]
): boolean {
	const steerAt = Date.parse(steerTimestamp);
	const nextAt = nextUserTs ? Date.parse(nextUserTs) : Number.POSITIVE_INFINITY;
	return hints.some(hint => {
		if (hint.turn !== oldTurn) return false;
		const at = hintTime(hint);
		if (!Number.isFinite(at)) return false;
		if (Number.isFinite(steerAt) && at < steerAt) return false;
		if (Number.isFinite(nextAt) && at >= nextAt) return false;
		return true;
	});
}

export function foldLegacySteerMessages<T extends { role: string; content: string; timestamp: string }>(
	messages: T[],
	hints: LegacyTurnHint[] = []
): LegacySteerFold<T> {
	const kept: T[] = [];
	const keptIndexes: number[] = [];
	const steers: LegacySteerNote[] = [];
	const oldToNew = new Map<number, number>();
	let oldTurn = -1;
	let newTurn = -1;
	for (let index = 0; index < messages.length; index++) {
		const message = messages[index];
		if (message.role !== 'user') {
			kept.push(message);
			keptIndexes.push(index);
			continue;
		}
		oldTurn += 1;
		const previous = kept[kept.length - 1];
		if (
			previous?.role === 'user' &&
			isLegacySteerMessage(oldTurn, message.timestamp, nextUserTimestamp(messages, index), hints)
		) {
			const turn = Math.max(0, newTurn);
			oldToNew.set(oldTurn, turn);
			steers.push({ turn, text: message.content, timestamp: message.timestamp });
			continue;
		}
		newTurn += 1;
		oldToNew.set(oldTurn, newTurn);
		kept.push(message);
		keptIndexes.push(index);
	}
	return { messages: kept, oldToNew, steers, lastTurn: Math.max(0, newTurn), keptIndexes };
}

/** Map a visible chat index back to the stored session index after legacy steers are folded. */
export function storedIndexForVisibleMessage<T extends { role: string; content: string; timestamp: string }>(
	messages: T[],
	visibleIndex: number,
	hints: LegacyTurnHint[] = []
): number {
	const folded = foldLegacySteerMessages(messages, hints);
	const stored = folded.keptIndexes[visibleIndex];
	return stored === undefined ? visibleIndex : stored;
}

export function remapLegacyTurn<T extends { turn?: number }>(item: T, oldToNew: Map<number, number>): T {
	if (item.turn === undefined) return item;
	const next = oldToNew.get(item.turn);
	if (next === undefined || next === item.turn) return item;
	return { ...item, turn: next };
}

export function remapLegacyTurns<T extends { turn?: number }>(items: T[], oldToNew: Map<number, number>): T[] {
	return items.map(item => remapLegacyTurn(item, oldToNew));
}

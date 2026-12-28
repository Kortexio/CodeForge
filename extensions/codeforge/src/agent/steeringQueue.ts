/**
 * Messages typed while the agent is running (Cursor / Codex):
 * Steer is injected before the next model request in this turn.
 * Follow-up, and any steer the turn never consumed, starts the next turn in the same chat.
 * A user message is not a subagent.
 */

export type QueueKind = 'steer' | 'followup';

export interface QueuedTurn {
	id: string;
	text: string;
	kind: QueueKind;
	mode?: string;
}

export class SteeringQueue {
	items: QueuedTurn[] = [];

	push(kind: QueueKind, text: string, id = `${Date.now()}-${this.items.length}`, mode?: string): QueuedTurn | undefined {
		const trimmed = text.trim();
		if (!trimmed) return undefined;
		const item = { id, text: trimmed, kind, mode };
		this.items.push(item);
		return item;
	}

	remove(id: string): void {
		this.items = this.items.filter(item => item.id !== id);
	}

	clear(): void {
		this.items = [];
	}

	hasSteering(): boolean {
		return this.items.some(item => item.kind === 'steer');
	}

	/** Take every steering note, leaving follow-ups in place. */
	drainSteering(): string[] {
		const notes = this.items.filter(item => item.kind === 'steer').map(item => item.text);
		this.items = this.items.filter(item => item.kind !== 'steer');
		return notes;
	}

	/** Next follow-up, if the agent has stopped. Steering is not returned here. */
	shiftFollowUp(): QueuedTurn | undefined {
		const index = this.items.findIndex(item => item.kind === 'followup');
		if (index < 0) return undefined;
		const [next] = this.items.splice(index, 1);
		return next;
	}

	/**
	 * Turn ended. A steer that missed the last model round becomes the next turn
	 * in this chat (ahead of follow-ups). Nothing the user typed is dropped.
	 */
	takeNextAfterTurn(): QueuedTurn | undefined {
		const steers = this.items.filter(item => item.kind === 'steer');
		const rest = this.items.filter(item => item.kind !== 'steer');
		this.items = [
			...steers.map(item => ({ ...item, kind: 'followup' as const })),
			...rest,
		];
		return this.shiftFollowUp();
	}
}

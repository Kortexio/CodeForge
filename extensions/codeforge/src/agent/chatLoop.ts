/**
 * Parse /loop arguments for the IDE session timer.
 * Intervals: 30s, 5m, 1h. `/loop stop` clears the timer.
 */

export interface ChatLoopSpec {
	stop: boolean;
	intervalMs?: number;
	prompt?: string;
}

const UNIT_MS: Record<string, number> = {
	s: 1000,
	m: 60_000,
	h: 3_600_000,
};

export function parseLoopArgs(args: string): ChatLoopSpec | { error: string } {
	const raw = String(args ?? '').trim();
	if (!raw) {
		return { error: 'Usage: /loop <interval> <prompt>  e.g. /loop 5m run the tests. /loop stop ends it.' };
	}
	if (/^stop$/i.test(raw)) return { stop: true };
	const match = /^(\d+)\s*([smh])\s+(.+)$/i.exec(raw);
	if (!match) {
		return { error: 'Usage: /loop <interval> <prompt>  e.g. /loop 5m run the tests. /loop stop ends it.' };
	}
	const n = Number(match[1]);
	const unit = match[2].toLowerCase();
	const prompt = match[3].trim();
	if (!Number.isFinite(n) || n <= 0) {
		return { error: 'Loop interval must be a positive number.' };
	}
	if (!prompt) {
		return { error: 'Loop prompt is required.' };
	}
	const intervalMs = n * UNIT_MS[unit];
	if (intervalMs < 15_000) {
		return { error: 'Loop interval must be at least 15s.' };
	}
	return { stop: false, intervalMs, prompt };
}

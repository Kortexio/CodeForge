/**
 * Detects tool-loop stalls from identical call+result streaks (and related counters).
 * Pure — no vscode.
 *
 * No explore-step soft/hard caps: like Cursor/Claude Code, reads are unlimited within the
 * turn step budget. Stall = identical repeats, the same failure line in a row, or browser UI unchanged.
 */

import { extractBuildErrorLines } from './buildSignals';

export const EXPLORE_TOOL_NAMES = [
	'read',
	'list',
	'search',
	'retrieve',
	'symbols',
	'definition',
	'references',
] as const;

export function isExploreToolName(name: string): boolean {
	return (EXPLORE_TOOL_NAMES as readonly string[]).includes(name);
}

/**
 * Tools that count as real progress for write/oracle gates elsewhere.
 * skill / update_status / await_shell alone must NOT reset progress streaks.
 */
export const EFFECTFUL_TOOL_NAMES = [
	'edit',
	'write',
	'apply_patch',
	'delete',
	'rename',
	'shell',
	'dotnet',
	'browser_navigate',
	'browser_click',
	'browser_type',
	'browser_key',
	'browser_mouse',
	'browser_snapshot',
	'browser_screenshot',
] as const;

export function isEffectfulToolName(name: string): boolean {
	return (EFFECTFUL_TOOL_NAMES as readonly string[]).includes(name);
}

/** First error line of a failed tool result with paths, times and standalone numbers masked. */
export function failureSignature(output: string): { key: string; line: string } | undefined {
	const text = String(output ?? '');
	const line =
		extractBuildErrorLines(text, 1)[0] ??
		text
			.split(/\r?\n/)
			.map(l => l.trim())
			.find(Boolean);
	if (!line) return undefined;
	const key = line
		.replace(/[A-Za-z]:[\\/][^\s:'"()]+/g, '<path>')
		.replace(/(?:\.{1,2}[\\/])?(?:[\w.-]+[\\/])+[\w.-]+/g, '<path>')
		.replace(/\b\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?\b/g, '<time>')
		.replace(/\b\d+(?:\.\d+)?\b/g, '<n>')
		.replace(/\s+/g, ' ')
		.trim()
		.toLowerCase()
		.slice(0, 200);
	return key ? { key, line: line.slice(0, 200) } : undefined;
}

export interface LoopDetector {
	recordCall(fingerprint: string, resultHash: string): { note?: string };
	/** A failed tool call. The same masked error line in a row is a stall, whatever the command. */
	recordFailure(output: string): void;
	/** A successful edit, write or apply_patch ends the failure streak. */
	recordSuccessfulWrite(): void;
	endStep(): void;
	shouldStop(): boolean;
	cause(): string;
	setUnchangedStreak(n: number): void;
	getUnchangedStreak(): number;
	/** Consecutive steps where every call repeated a prior fingerprint+result. */
	getConsecutiveIdenticalSteps(): number;
	/** Which stall is active, if shouldStop() is true. */
	stallKind(): 'identical' | 'failure' | 'unchanged' | null;
	/** Clear the identical-call streak so one recovery round can run. */
	resetIdenticalStreak(): void;
}

/** Simple stable hash of tool result text (for identity, not security). */
export function hashResult(text: string): string {
	let h = 2166136261;
	const s = String(text ?? '');
	for (let i = 0; i < s.length; i++) {
		h ^= s.charCodeAt(i);
		h = Math.imul(h, 16777619);
	}
	return (h >>> 0).toString(16).padStart(8, '0');
}

/** Soft identical / closed-explore streak before one recovery. Floor 2. */
export function resolveStallThreshold(n?: number): number {
	return Math.max(2, Math.floor(n ?? 3));
}

/** Hard ceiling before stuck-wrap. At least the soft stall threshold. */
export function resolveConsecutiveMistakeLimit(n?: number, stallThreshold?: number): number {
	const soft = resolveStallThreshold(stallThreshold);
	return Math.max(soft, Math.floor(n ?? 6));
}

export function createLoopDetector(opts?: {
	stallThreshold?: number;
	consecutiveMistakeLimit?: number;
}): LoopDetector {
	const stallThreshold = resolveStallThreshold(opts?.stallThreshold);
	const mistakeLimit = resolveConsecutiveMistakeLimit(
		opts?.consecutiveMistakeLimit,
		stallThreshold
	);
	const failureThreshold = mistakeLimit;
	let currentStep = 1;
	let consecutiveIdenticalSteps = 0;
	let unchangedStreak = 0;
	let failureKey = '';
	let failureLine = '';
	let failureStreak = 0;
	/** fingerprint\0resultHash → step number when first seen */
	const firstSeen = new Map<string, number>();
	let stepCalls: Array<{ isRepeat: boolean }> = [];

	return {
		recordCall(fingerprint: string, resultHash: string): { note?: string } {
			const key = `${fingerprint}\0${resultHash}`;
			const prior = firstSeen.get(key);
			if (prior !== undefined) {
				stepCalls.push({ isRepeat: true });
				return { note: `(identical call and result to step ${prior})` };
			}
			firstSeen.set(key, currentStep);
			stepCalls.push({ isRepeat: false });
			return {};
		},

		recordFailure(output: string): void {
			const sig = failureSignature(output);
			if (!sig) return;
			if (sig.key === failureKey) {
				failureStreak += 1;
			} else {
				failureKey = sig.key;
				failureStreak = 1;
			}
			failureLine = sig.line;
		},

		recordSuccessfulWrite(): void {
			failureKey = '';
			failureLine = '';
			failureStreak = 0;
		},

		endStep(): void {
			if (stepCalls.length > 0 && stepCalls.every(c => c.isRepeat)) {
				consecutiveIdenticalSteps += 1;
			} else {
				consecutiveIdenticalSteps = 0;
			}
			stepCalls = [];
			currentStep += 1;
		},

		shouldStop(): boolean {
			return (
				consecutiveIdenticalSteps >= mistakeLimit ||
				failureStreak >= failureThreshold ||
				unchangedStreak >= 3
			);
		},

		cause(): string {
			if (consecutiveIdenticalSteps >= mistakeLimit) {
				return `identical tool calls and results for ${mistakeLimit} consecutive steps`;
			}
			if (failureStreak >= failureThreshold) {
				return `the same failure ${failureStreak} times in a row with no successful edit in between: ${failureLine}`;
			}
			if (unchangedStreak >= 3) {
				return 'browser UI UNCHANGED for 3 consecutive actions';
			}
			return 'tools stuck without progress';
		},

		setUnchangedStreak(n: number): void {
			unchangedStreak = Math.max(0, n);
		},

		getUnchangedStreak(): number {
			return unchangedStreak;
		},

		getConsecutiveIdenticalSteps(): number {
			return consecutiveIdenticalSteps;
		},

		stallKind(): 'identical' | 'failure' | 'unchanged' | null {
			if (consecutiveIdenticalSteps >= mistakeLimit) return 'identical';
			if (failureStreak >= failureThreshold) return 'failure';
			if (unchangedStreak >= 3) return 'unchanged';
			return null;
		},

		resetIdenticalStreak(): void {
			consecutiveIdenticalSteps = 0;
			stepCalls = [];
		},
	};
}

/** Soft identical streak reached (recovery), before the hard mistake limit. */
export function shouldRecoverIdenticalStall(input: {
	identicalSteps: number;
	stallThreshold: number;
	mistakeLimit: number;
}): boolean {
	return (
		input.identicalSteps >= input.stallThreshold &&
		input.identicalSteps < input.mistakeLimit
	);
}

function isClosedExploreAction(label: string): boolean {
	if (
		label.includes('advised (already-in-context)') ||
		label.includes('advised (path-repeat)') ||
		label.includes('advised (query-repeat)')
	) {
		return true;
	}
	const name = label.split(/\s+/)[0] ?? '';
	return (
		isExploreToolName(name) &&
		(label.includes('blocked (') || label.includes('advised ('))
	);
}

function isThinkAction(label: string): boolean {
	return label === 'think' || /^think\b/.test(label);
}

/**
 * A model round that made no progress: no tools, only think, already-refused
 * explore, or browser actions whose page did not change.
 */
export function isNoEffectRound(input: {
	toolNames: string[];
	closedExploreOnly: boolean;
	hadUiChange: boolean;
	hadUiUnchanged: boolean;
	/** Batch action labels (e.g. `think`, `read advised (already-in-context)`). */
	actionLabels?: string[];
}): boolean {
	if (input.toolNames.length === 0) return true;
	if (input.toolNames.every(name => name === 'think')) return true;
	if (input.closedExploreOnly) return true;
	const labels = input.actionLabels ?? [];
	if (
		labels.length > 0 &&
		labels.every(label => isThinkAction(label) || isClosedExploreAction(label))
	) {
		return true;
	}
	const onlyBrowserOrThink = input.toolNames.every(
		name => name === 'think' || name.startsWith('browser_')
	);
	if (onlyBrowserOrThink && input.hadUiUnchanged && !input.hadUiChange) return true;
	return false;
}

/** Two no-effect rounds in a row: end the turn (Ask/Explore/Plan, or after recovery failed). */
export function shouldStopNoEffect(noEffectRounds: number): boolean {
	return noEffectRounds >= 2;
}

/**
 * Agent implement: first no-effect streak keeps tools on (explore dropped) instead of wrapping.
 */
export function shouldRecoverNoEffect(input: {
	noEffectRounds: number;
	recovered: boolean;
}): boolean {
	return !input.recovered && input.noEffectRounds >= 2;
}

/** After that recovery, one more no-effect round wraps stuck. */
export function shouldStopNoEffectAfterRecovery(input: {
	noEffectRounds: number;
	recovered: boolean;
}): boolean {
	return input.recovered && input.noEffectRounds >= 1;
}

/** Copy of the active set with read/list/search/… removed so the next round can only mutate. */
export function dropExploreTools(names: Iterable<string>): Set<string> {
	const next = new Set(names);
	for (const n of EXPLORE_TOOL_NAMES) next.delete(n);
	return next;
}

/**
 * Structural finish gate: exploration-only runs cannot close as "done"
 * (weak models otherwise stop at a bug list). Not intent sniffing on user text.
 */

import { isSystemTool, systemToolApproval } from '../system/actions';

/** Tools that change the workspace, run mutating commands, or act on the browser UI. */
export const EFFECTFUL_TOOLS = new Set([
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
	'browser_hover',
	'browser_key',
	'browser_mouse',
	'computer_click',
	'computer_type',
	'computer_key',
	'computer_drag',
	'computer_hotkey',
	'web_download',
]);

/** Shell/dotnet commands that only inspect — not effectful for the finish gate. */
const READ_ONLY_SHELL_RE =
	/^\s*(?:(?:cd|chdir|pushd|popd)\s+[^\|&;]+(?:\s*&&\s*)?)*(?:dir|ls|ll|type|cat|Get-Content|Get-ChildItem|gc|gl|pwd|echo|where|which|git\s+(?:status|log|diff|show|branch|remote|rev-parse)|rg|grep|findstr|find)\b/i;

export function isReadOnlyShellCommand(command: string): boolean {
	const c = String(command || '').trim();
	if (!c) return false;
	if (/[|;&]/.test(c.replace(/&&/g, ''))) {
		// Allow only && chains of read-only parts
		const parts = c.split(/\s*&&\s*/);
		return parts.every(p => READ_ONLY_SHELL_RE.test(p.trim()) && !/[|;&]/.test(p));
	}
	return READ_ONLY_SHELL_RE.test(c);
}

/** Profile list when set, otherwise the built-in set. An empty declared list is ignored. */
export function resolveEffectfulTools(declared?: readonly string[]): Set<string> {
	return new Set(declared?.length ? declared : EFFECTFUL_TOOLS);
}

export function isEffectfulTool(
	name: string,
	command?: string,
	declared?: ReadonlySet<string>,
	args?: Record<string, unknown>
): boolean {
	if (isSystemTool(name)) {
		return name !== 'ask_user' && name !== 'notify_user' && systemToolApproval(name, args ?? {}).needed;
	}
	const set = declared ?? EFFECTFUL_TOOLS;
	if (name === 'shell' || name === 'dotnet') {
		if (!set.has(name)) return false;
		if (command !== undefined && isReadOnlyShellCommand(command)) return false;
		return true;
	}
	return set.has(name);
}

export type DiagFinishGateInput = {
	planMode?: boolean;
	askMode?: boolean;
	/** Find-in-repo mode: same finish policy as ask (no effectful demand). */
	exploreOnly?: boolean;
	coachMode?: boolean;
	statusQuestion?: boolean;
	/** Model claimed blocked: <reason>. */
	blocked?: boolean;
	/** Successful effectful tools this runAgentWithTools invocation. */
	effectfulCount: number;
	/** Any tool executed this run (including explore-only). */
	anyToolCount: number;
	/** How many times we already refused diagnose-only finish this run. */
	diagFinishNudges: number;
	/** Max refuses before accepting prose finish. */
	maxDiagFinishNudges?: number;
	/**
	 * Implementation sub-run (orchestrator item): a reply with no tool at all is not a finish
	 * either — there is no question to answer, only work to do.
	 */
	requireEffect?: boolean;
	/**
	 * A person reads the reply and can send the next turn (IDE chat). Headless runs
	 * (bench, CI) have nobody to say "go on", so only they keep the diagnose-only refusal.
	 */
	humanInLoop?: boolean;
};

/**
 * True when the harness should refuse prose finish and demand an effectful tool
 * (or blocked:) instead of accepting a diagnosis-only wrap-up.
 */
export function shouldRefuseDiagFinish(input: DiagFinishGateInput): boolean {
	if (input.humanInLoop && !input.requireEffect) return false;
	if (
		input.planMode ||
		input.askMode ||
		input.exploreOnly ||
		input.coachMode ||
		input.statusQuestion
	) {
		return false;
	}
	if (input.blocked) return false;
	if (input.effectfulCount > 0) return false;
	if (input.anyToolCount < 1 && !input.requireEffect) return false;
	const max = input.maxDiagFinishNudges ?? 2;
	if (input.diagFinishNudges >= max) return false;
	return true;
}

export type PlanFinishGateInput = {
	planMode?: boolean;
	askMode?: boolean;
	exploreOnly?: boolean;
	coachMode?: boolean;
	statusQuestion?: boolean;
	blocked?: boolean;
	/** ask_user was answered in this turn: the person already steered it. */
	askedUser?: boolean;
	/** Open items left in the current saved plan. */
	pendingItems: number;
	/** An item status changed or a plan path was written in this turn. */
	planWorkThisTurn: boolean;
	/** How many times this refusal already fired in this turn. */
	planFinishNudges: number;
};

/**
 * Refuse finish while the turn worked on a saved plan and items remain open.
 * One reminder per step (caller increments planFinishNudges); no single-refusal cap.
 * The plan is the authorization for all its items, so the next one starts without asking.
 */
export function shouldRefusePlanFinish(input: PlanFinishGateInput): boolean {
	if (input.planMode || input.askMode || input.exploreOnly || input.coachMode || input.statusQuestion) {
		return false;
	}
	if (input.blocked || input.askedUser) return false;
	if (!input.planWorkThisTurn) return false;
	if (input.pendingItems < 1) return false;
	return true;
}

export type TodoFinishGateInput = {
	planMode?: boolean;
	askMode?: boolean;
	exploreOnly?: boolean;
	coachMode?: boolean;
	statusQuestion?: boolean;
	blocked?: boolean;
	askedUser?: boolean;
	/** Pending or in-progress checklist rows. */
	pendingTodos: number;
	/** A file was written or todo_write ran in this turn. */
	todoWorkThisTurn: boolean;
	/** Shared with the plan gate so the two never stack. */
	nudges: number;
};

/**
 * Refuse finish while the checklist still has open rows after work.
 * Shared nudge counter with the plan gate so the two never stack in one step.
 * Does not look at humanInLoop: the IDE must not finish a turn that left items open.
 */
export function shouldRefuseTodoFinish(input: TodoFinishGateInput): boolean {
	if (input.planMode || input.askMode || input.exploreOnly || input.coachMode || input.statusQuestion) {
		return false;
	}
	if (input.blocked || input.askedUser) return false;
	if (!input.todoWorkThisTurn) return false;
	if (input.pendingTodos < 1) return false;
	return true;
}

export type CompletionFinishGateInput = {
	/** Top-level Agent build only (depth === 0 and not Ask/Explore/Plan/Coach/status). */
	requireCompletionTool: boolean;
	/** Model claimed blocked: <reason>. */
	blocked?: boolean;
	/** ask_user was answered in this turn. */
	askedUser?: boolean;
	/** Successful effectful writes/edits this turn. */
	effectfulWriteCount: number;
	/** Open plan items (pending). */
	pendingPlanItems: number;
	/** Open checklist rows (pending or in_progress). */
	pendingTodos: number;
	/** Files changed and oracle is not yet green (and not an intentional none). */
	verificationOutstanding: boolean;
	/** submit_and_exit ran successfully in this batch. */
	submitted?: boolean;
};

/**
 * True when a top-level Agent turn still has open obligation and must not
 * finish on prose (or a batch without submit_and_exit).
 * Independent of shouldRefuseDiagFinish / humanInLoop.
 */
export function hasOpenCompletionObligation(input: CompletionFinishGateInput): boolean {
	if (!input.requireCompletionTool) return false;
	if (input.blocked || input.askedUser) return false;
	if (input.submitted) return false;
	return (
		input.effectfulWriteCount > 0 ||
		input.pendingPlanItems > 0 ||
		input.pendingTodos > 0 ||
		input.verificationOutstanding
	);
}

/** Refuse prose finish when an open obligation remains. */
export function shouldRefuseCompletionFinish(input: CompletionFinishGateInput): boolean {
	return hasOpenCompletionObligation(input);
}

export type SubmitExitDecision =
	| { action: 'done'; summary: string }
	| { action: 'continue'; detail: string }
	| { action: 'blocked'; reason: string };

/**
 * Decide whether submit_and_exit closes the turn.
 * verified:true needs oracle green, intentional none, or no writes to verify.
 * Local browser After-state console/pageerror (Copilot/Cursor verify criteria) also blocks.
 */
export function decideSubmitAndExit(input: {
	summary: string;
	verified: boolean;
	changedFiles: boolean;
	oracleGreen: boolean;
	oracleNone: boolean;
	hasVerifyCommands: boolean;
	/** When false (Oracle-after-writes off), verified submit may finish without commands. */
	requireVerification?: boolean;
	/** Last local in-IDE After-state errors (pageerror, console error, requestfailed). */
	blockingRuntimeIssues?: string[];
}): SubmitExitDecision {
	const summary = String(input.summary || '').trim() || '(no summary)';
	if (!input.verified) {
		return {
			action: 'continue',
			detail: 'verified=false — keep working until requirements are met, then call submit_and_exit with verified=true',
		};
	}
	if (!input.changedFiles) {
		return { action: 'done', summary };
	}
	const runtimeIssues = (input.blockingRuntimeIssues ?? []).filter(Boolean);
	if (runtimeIssues.length) {
		const listed = runtimeIssues.slice(0, 8).join('\n');
		return {
			action: 'continue',
			detail: `verified=true but the browser After-state has local app errors:\n${listed}`,
		};
	}
	if (input.oracleNone) {
		return { action: 'done', summary };
	}
	if (input.requireVerification === false) {
		return { action: 'done', summary };
	}
	if (!input.hasVerifyCommands) {
		return {
			action: 'continue',
			detail: 'files changed and no verification command is recorded — call set_verify_command first',
		};
	}
	if (!input.oracleGreen) {
		return {
			action: 'continue',
			detail: 'verified=true but build/test is not green',
		};
	}
	return { action: 'done', summary };
}

export type SpecSelfCheckInput = {
	planMode?: boolean;
	askMode?: boolean;
	exploreOnly?: boolean;
	coachMode?: boolean;
	statusQuestion?: boolean;
	blocked?: boolean;
	/** Build/test verified green this run (oracle or test command). */
	verifiedGreen: boolean;
	/** Production source files written/edited. */
	writtenSourceCount: number;
	/** Spec/docs paths read this run. */
	readSpecCount: number;
	/** Test files written/edited. */
	writtenTestCount: number;
	/** How many times this one-shot already fired. */
	specCheckNudges: number;
	/** From ModelProfile.finish (default true). */
	specSelfCheckEnabled?: boolean;
	/** From ModelProfile.finish (default 1). */
	specSelfCheckMaxNudges?: number;
	/** IDE chat: the person reads the reply; no coaching turn before finish. */
	humanInLoop?: boolean;
};

/**
 * One-shot structural reminder after production edits when a spec was read
 * or no tests were touched. Path/oracle state only — not reply-text sniffing.
 */
export function shouldRequestSpecSelfCheck(input: SpecSelfCheckInput): boolean {
	if (
		input.planMode ||
		input.askMode ||
		input.exploreOnly ||
		input.coachMode ||
		input.statusQuestion
	) {
		return false;
	}
	if (input.blocked) return false;
	if (input.humanInLoop) return false;
	if (input.specSelfCheckEnabled === false) return false;
	if (!input.verifiedGreen) return false;
	const max = input.specSelfCheckMaxNudges ?? 1;
	if (input.specCheckNudges >= max) return false;
	if (input.writtenSourceCount < 1) return false;
	// Require a read spec AND no test-file edits — avoids speculative "fixes" on scaffold/card runs
	// that never touched docs, while still catching T2-style "src only after reading docs".
	return input.readSpecCount > 0 && input.writtenTestCount === 0;
}

/** Browser observe / act tools that prove the UI was exercised. */
export const RUNTIME_OBSERVE_TOOLS = new Set([
	'browser_navigate',
	'browser_snapshot',
	'browser_screenshot',
	'browser_click',
	'browser_type',
	'browser_hover',
	'browser_key',
	'browser_mouse',
	'browser_tabs',
]);

export function isRuntimeObserveTool(name: string): boolean {
	return RUNTIME_OBSERVE_TOOLS.has(name);
}

/**
 * True when a shell/dotnet command is the recorded verification (does not count
 * as runtime launch/observe).
 */
export function isOracleBuildOrTestCommand(
	command: string,
	oracleCommands?: string[]
): boolean {
	const c = String(command || '').trim();
	if (!c) return false;
	const norm = c.replace(/\s+/g, ' ');
	if (oracleCommands?.length) {
		for (const oc of oracleCommands) {
			const o = String(oc || '').replace(/\s+/g, ' ').trim();
			if (!o) continue;
			// Require the full oracle command as the whole command (or with trailing args only).
			if (norm === o || norm.startsWith(`${o} `)) {
				return true;
			}
		}
	}
	return false;
}

/**
 * Whether a successful tool call counts toward runtime verification.
 * Browser observe tools always count; shell/dotnet only when not build/test.
 */
export function countsAsRuntimeObserve(
	name: string,
	command?: string,
	oracleCommands?: string[],
	browserToolsOn?: boolean
): boolean {
	if (browserToolsOn) return isRuntimeObserveTool(name);
	if (isRuntimeObserveTool(name)) return true;
	if (name === 'shell' || name === 'dotnet') {
		const cmd = String(command || '');
		if (isReadOnlyShellCommand(cmd)) return false;
		return !isOracleBuildOrTestCommand(cmd, oracleCommands);
	}
	return false;
}

export type RuntimeVerifyInput = {
	planMode?: boolean;
	askMode?: boolean;
	exploreOnly?: boolean;
	coachMode?: boolean;
	statusQuestion?: boolean;
	blocked?: boolean;
	/**
	 * True when build/test is green, or there is no oracle for this workspace
	 * (same idea as requiring green before other finish extras).
	 */
	verifiedGreen: boolean;
	writtenSourceCount: number;
	/** Successful runtime observe tools (browser or non-oracle shell) this run. */
	runtimeObserveCount: number;
	runtimeVerifyNudges: number;
	/** Default 1 (one-shot). */
	runtimeVerifyMaxNudges?: number;
	/** Default true. */
	runtimeVerifyEnabled?: boolean;
	/** IDE chat: the person reads the reply; no coaching turn before finish. */
	humanInLoop?: boolean;
	/** In-IDE browser is on the tool surface. Shell start does not count as observe. */
	browserToolsOn?: boolean;
};

/**
 * One-shot: after source edits, refuse prose finish until the model launches/observes
 * the running app (browser or non-oracle shell). Path/tool counts only.
 */
export function shouldRequestRuntimeVerify(input: RuntimeVerifyInput): boolean {
	if (
		input.planMode ||
		input.askMode ||
		input.exploreOnly ||
		input.coachMode ||
		input.statusQuestion
	) {
		return false;
	}
	if (input.blocked) return false;
	if (input.humanInLoop && !input.browserToolsOn) return false;
	if (input.runtimeVerifyEnabled === false) return false;
	if (!input.verifiedGreen) return false;
	if (input.writtenSourceCount < 1) return false;
	if (input.runtimeObserveCount > 0) return false;
	const max = input.runtimeVerifyMaxNudges ?? 1;
	if (input.runtimeVerifyNudges >= max) return false;
	return true;
}

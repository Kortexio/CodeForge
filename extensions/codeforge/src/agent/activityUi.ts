/**
 * Chat-timeline helpers for agent progress. UI-only — never written into the model prompt.
 */

/** Workspace-relative path when the tool touched a file (for openPath). */
export function toolActivityPath(
	args: Record<string, unknown>
): string | undefined {
	const pathLike = args.path ?? args.oldPath ?? args.newPath;
	if (pathLike == null) return undefined;
	const raw = String(pathLike).replace(/\s+/g, ' ').trim();
	return raw || undefined;
}

/** Basename / short pattern / first command token for a tool row label. */
export function toolActivityTarget(
	name: string,
	args: Record<string, unknown>
): string | undefined {
	const filePath = toolActivityPath(args);
	if (filePath) {
		return filePath.split(/[/\\]/).pop() || filePath;
	}
	if (args.pattern != null && String(args.pattern).trim()) {
		const p = String(args.pattern).replace(/\s+/g, ' ').trim();
		return p.length > 48 ? `${p.slice(0, 45)}…` : p;
	}
	if (args.query != null && String(args.query).trim()) {
		const q = String(args.query).replace(/\s+/g, ' ').trim();
		return q.length > 48 ? `${q.slice(0, 45)}…` : q;
	}
	if ((name === 'shell' || name === 'dotnet') && args.command != null) {
		const cmd = String(args.command).replace(/\s+/g, ' ').trim();
		const first = cmd.split(/\s+/)[0] || cmd;
		return first.length > 48 ? `${first.slice(0, 45)}…` : first;
	}
	return undefined;
}

/** Protocol / harness noise that must not become a timeline row (host + webview). */
export function isProtocolNoiseLabel(label: string): boolean {
	const t = String(label || '').trim();
	if (!t) return true;
	if (
		/^(hook|Lesson|LLM |Repaired|Retry|Nuked|Switched|Parsed|Truncated|Build-fix|Prior context|Turn summary|Stopped)/i.test(
			t
		)
	) {
		return true;
	}
	if (/^contextBudget\b/i.test(t)) return true;
	if (/\bindexed\b/i.test(t)) return true;
	return false;
}

/** Live / timeline label while an LLM compact is in flight (Codex/Cline). */
export const COMPACTION_STARTED_LABEL = 'Compacting context';

/** Visible divider after mid/hard compact finishes. Soft trim stays silent. */
export const COMPACTION_DONE_LABEL = 'Context compacted';

/**
 * Keep concrete tool verbs + targets. Shorten paths to basename.
 * Cap is applied by the caller.
 */
export function shortenLiveStatusLabel(text: string): string {
	let cleaned = String(text || '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!cleaned) return '';
	if (/^Thinking/i.test(cleaned)) return 'Thinking';
	if (/^Working/i.test(cleaned) || /^Continuing/i.test(cleaned)) return 'Planning next moves';
	if (/^Planning\b/i.test(cleaned) && !/\S+\.\S+/.test(cleaned)) return 'Planning next moves';
	if (/^Oracle:/i.test(cleaned) || /Checking build/i.test(cleaned)) return 'Checking build';
	if (/^Compacting/i.test(cleaned) || /^Hard compact/i.test(cleaned) || /^Mid compact/i.test(cleaned)) {
		return COMPACTION_STARTED_LABEL;
	}
	if (/^Context compacted/i.test(cleaned) || /^Building structured checkpoint/i.test(cleaned)) {
		return COMPACTION_DONE_LABEL;
	}
	if (/^Loading context/i.test(cleaned) || /^Lean context/i.test(cleaned)) {
		return cleaned.length > 80 ? cleaned.slice(0, 77) + '…' : cleaned;
	}
	if (/^Gathering/i.test(cleaned)) {
		return cleaned.length > 80 ? cleaned.slice(0, 77) + '…' : cleaned;
	}

	const pathVerb = cleaned.match(
		/^(Reading|Listing|Writing|Editing|Deleting|Renaming|Inspecting)\s+(.+)$/i
	);
	if (pathVerb) {
		const verb = pathVerb[1]!;
		const rest = pathVerb[2]!.trim();
		const base = rest.split(/[/\\]/).pop() || rest;
		return `${verb} ${base}`;
	}

	// Grepping / Searching / Running — keep the target as emitted.
	if (/^(Grepping|Searching|Running)\b/i.test(cleaned)) {
		return cleaned;
	}

	if (/^Updating status/i.test(cleaned)) return 'Updating status';
	if (/^\[(subagent|coach)\]/i.test(cleaned)) {
		cleaned = cleaned.replace(/^\[(subagent|coach)\]\s*/i, '').trim() || cleaned;
	}
	return cleaned;
}

/**
 * Harness bookkeeping (phase, context loading, thinking spinner, checkpoints) folds into one
 * closed group per turn. Compaction is a market-style visible divider (not folded). Tool rows,
 * thought rows, user-facing prose, and any event the loop marks `attention` stay visible.
 * Decided by event kind and flag only, never by label text.
 */
export function isHarnessActivity(ev: { kind: string; attention?: boolean }): boolean {
	if (ev.kind === 'tool' || ev.kind === 'thought' || ev.kind === 'prose') return false;
	if (ev.kind === 'compact') return false;
	if (ev.kind === 'checkpoint') return ev.attention !== true;
	return ev.kind === 'context' || ev.kind === 'thinking' || ev.kind === 'protocol';
}

/** Normalize compact activity labels to the Codex/Cline wording. */
export function compactionActivityLabel(toolStatus?: string, label?: string): string {
	const raw = String(label || '').trim();
	if (toolStatus === 'running' || /^Compacting|^Hard compact|^Mid compact/i.test(raw)) {
		return COMPACTION_STARTED_LABEL;
	}
	return COMPACTION_DONE_LABEL;
}

export function phaseActivityId(kind: 'thinking' | 'compact' | 'context', toolCallId?: string): string {
	return toolCallId || `phase:${kind}`;
}

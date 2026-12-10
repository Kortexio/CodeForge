/**
 * Structured LLM compaction template (opencode-inspired).
 * Pure helpers — the agent loop owns the LLM call.
 */

export const SUMMARY_TEMPLATE = `You MUST use this format for your response (you may omit sections that aren't applicable). Do not include the tags in your response.

## Objective
- [one or two brief sentences describing what the user is trying to accomplish]

## Requirements
- [constraints, preferences, requirements, and scope boundaries stated by the user, or "(none)"]

## Decisions
- [decisions already made and why, or "(none)"]

## Work State
Break the objective into smaller goals and report which are completed, which are being worked on, and which are blocked.
### Completed
- [goals that have been completed; otherwise "(none)"]

### Active
- [goals currently being worked on; otherwise "(none)"]

### Blocked
- [anything blocking progress, and why; otherwise "(none)"]

## Next Move
1. [ordered list of next actions, or "(none)"]

## Relevant Files
List the files and directories, other than the current working directory, that another agent would need to open to continue this work. Include at most 15, most important first. Do not list every file that was read or changed. Include paths outside the current working directory when relevant. If none, write "(none)".
- \`[file or directory path]\`: [brief reason it matters]

## Important Context
- [facts the next agent cannot continue without and cannot easily find on its own; or "(none)"]
`;

export const SUMMARY_RULES = `Rules:
- Keep each section concise. Use terse, single-line bullets, not prose paragraphs or nested lists.
- Prefer short references over detailed restatement. It is fine to leave out information the next agent can recover from the code or the files listed above.
- Preserve exact file paths, symbols, commands, error strings, URLs, and identifiers.
- Carry forward only user questions or requests that remain unanswered or require further action. Do not repeat ones that newer history has answered or resolved. Preserve exact wording when carrying one forward.
- Preserve consequential workflow state, including whether changes are uncommitted, committed, pushed, under review, or merged.
- Do not mention the summary process or that context was compacted.`;

export function buildCompactionPrompt(opts: {
	update: boolean;
	planHint?: string;
}): string {
	const shared = [
		'Summarize only what the user and the assistant said and did. Leave out repository conventions and environment setup the next agent receives separately.',
		SUMMARY_TEMPLATE,
		SUMMARY_RULES,
		'Do not continue the task or call tools.',
		'Return only the structured summary in the requested format. Do not include a preamble, explanation, or other commentary.',
		opts.planHint ? `Internal plan focus (model-only): ${opts.planHint}` : '',
	].filter(Boolean);
	if (!opts.update) {
		return [
			'You MUST summarize the conversation above into a structured summary that will be given to another agent to resume the work.',
			...shared,
		].join('\n\n');
	}
	return [
		'Update the existing checkpoint in the conversation above into one consolidated summary.',
		'Newer history always takes precedence over the existing checkpoint. Preserve previous information unless newer history clearly contradicts, supersedes, resolves, or makes it stale.',
		'Incorporate newer requirements, decisions, progress, and context. Reconcile Work State and Next Move: move completed work out of Active, remove resolved blockers and answered questions, and preserve unresolved or pending work.',
		...shared,
	].join('\n\n');
}

export const COMPACTION_NUDGE =
	'The previous response did not fill in the required summary template. Do not call tools. Return the summary as text using the exact section headings from the template.';

const REQUIRED_HEADINGS = ['Objective', 'Work State', 'Next Move'] as const;
const CHECKPOINT_HEADINGS =
	'Objective|Requirements|Decisions|Work State|Next Move|Relevant Files|Important Context';

/** A line that is only a checkpoint heading (`## Objective`, `Objective`, `**Work State**`). */
function checkpointHeadingName(line: string): string {
	const m = String(line ?? '')
		.trim()
		.match(new RegExp(`^#{0,3}[ \\t]*(?:\\*\\*)?(${CHECKPOINT_HEADINGS})(?:\\*\\*)?[ \\t]*:?[ \\t]*$`, 'i'));
	if (!m) return '';
	const raw = m[1];
	if (/^work\s+state$/i.test(raw)) return 'Work State';
	if (/^next\s+move$/i.test(raw)) return 'Next Move';
	if (/^relevant\s+files$/i.test(raw)) return 'Relevant Files';
	if (/^important\s+context$/i.test(raw)) return 'Important Context';
	return raw.charAt(0).toUpperCase() + raw.slice(1).toLowerCase();
}

function headingRe(heading: string, flags = 'im'): RegExp {
	return new RegExp(`(?:^|\\n)#{0,3}[ \\t]*(?:\\*\\*)?${heading}\\b`, flags);
}

export function looksLikeStructuredSummary(text: string): boolean {
	const names = new Set<string>();
	for (const line of String(text ?? '').split(/\r?\n/)) {
		const n = checkpointHeadingName(line);
		if (n) names.add(n);
	}
	if (REQUIRED_HEADINGS.every(h => names.has(h))) return true;
	const scored = ['Objective', 'Requirements', 'Decisions', 'Work State', 'Next Move', 'Relevant Files'];
	return scored.filter(h => names.has(h)).length >= 3;
}

/**
 * Drop the Objective / Work State / Next Move dump from anything the person sees.
 * Self-contained so the chat webview can embed it. Compact still stores the full text.
 */
export function stripCheckpointForChat(raw: string): string {
	const keys = 'Objective|Requirements|Decisions|Work State|Next Move|Relevant Files|Important Context';
	const headingName = (line: string): string => {
		const m = String(line ?? '')
			.trim()
			.match(new RegExp(`^#{0,3}[ \\t]*(?:\\*\\*)?(${keys})(?:\\*\\*)?[ \\t]*:?[ \\t]*$`, 'i'));
		if (!m) return '';
		const h = m[1];
		if (/^work\s+state$/i.test(h)) return 'Work State';
		if (/^next\s+move$/i.test(h)) return 'Next Move';
		if (/^relevant\s+files$/i.test(h)) return 'Relevant Files';
		if (/^important\s+context$/i.test(h)) return 'Important Context';
		return h.charAt(0).toUpperCase() + h.slice(1).toLowerCase();
	};
	const text = String(raw ?? '');
	if (!text.trim()) return text;
	const lines = text.split(/\r?\n/);
	const names = new Set<string>();
	let firstObjective = -1;
	for (let i = 0; i < lines.length; i++) {
		const n = headingName(lines[i]);
		if (!n) continue;
		names.add(n);
		if (n === 'Objective' && firstObjective < 0) firstObjective = i;
	}
	if (firstObjective === 0 && names.has('Objective') && names.size === 1) return '';
	const dump =
		(names.has('Objective') && names.has('Work State') && names.has('Next Move')) ||
		['Objective', 'Requirements', 'Decisions', 'Work State', 'Next Move', 'Relevant Files'].filter(
			h => names.has(h)
		).length >= 3;
	if (!dump) return text;
	if (firstObjective <= 0) return '';
	return lines.slice(0, firstObjective).join('\n').trim();
}

/** First content line under one of our own template headings. */
export function sectionFirstLine(text: string, heading: string): string {
	const match = headingRe(heading).exec(text);
	if (!match) return '';
	const rest = text.slice(match.index + match[0].length);
	const next = rest.search(/^#{0,2}[ \t]*[A-Z][A-Za-z ]+$/m);
	const body = (next < 0 ? rest : rest.slice(0, next)).trim();
	const line = body.split(/\r?\n/).map(l => l.trim()).find(Boolean) || '';
	return line.replace(/^[-*\d.)]+\s*/, '').trim();
}

/** Objective + Next Move, stored on the session for history search. */
export function tldrFromSummary(text: string): string {
	if (!looksLikeStructuredSummary(text)) return '';
	return [
		`Objective: ${sectionFirstLine(text, 'Objective') || '(none)'}`,
		`Next Move: ${sectionFirstLine(text, 'Next Move') || '(none)'}`,
	].join('\n');
}

/**
 * Split our summary template from the visible reply.
 * Rendering and storage only — the agent loop does not branch on this.
 */
export function splitStructuredSummary(text: string): { prose: string; checkpoint?: string } {
	const raw = String(text ?? '');
	if (!looksLikeStructuredSummary(raw)) return { prose: raw };
	const match = headingRe('Objective').exec(raw);
	const start = match ? (raw[match.index] === '\n' ? match.index + 1 : match.index) : 0;
	return { prose: stripCheckpointForChat(raw), checkpoint: raw.slice(start).trim() };
}

/** Harness-written verification / open-work facts (not filled by the model summary). */
export type VerificationLedger = {
	lastVerifyCommand?: string;
	lastVerifyError?: string;
	openPlanIds?: string[];
	openTodoIds?: string[];
};

export function formatVerificationLedger(ledger?: VerificationLedger): string {
	if (!ledger) return '';
	const lines: string[] = [];
	const cmd = ledger.lastVerifyCommand?.trim();
	if (cmd) lines.push(`- Last verify command: ${cmd}`);
	const err = ledger.lastVerifyError?.trim();
	if (err) lines.push(`- Last verify error: ${err}`);
	const plans = (ledger.openPlanIds ?? []).map(s => String(s).trim()).filter(Boolean);
	if (plans.length) lines.push(`- Open plan items: ${plans.join(', ')}`);
	const todos = (ledger.openTodoIds ?? []).map(s => String(s).trim()).filter(Boolean);
	if (todos.length) lines.push(`- Open checklist items: ${todos.join(', ')}`);
	return lines.length ? lines.join('\n') : '';
}

export function formatCheckpointUserMessage(
	summary: string,
	readLedger?: string,
	transcriptFile?: string,
	verificationLedger?: VerificationLedger | string
): string {
	const ledger = readLedger?.trim()
		? `\n\n### FILES ALREADY READ\n${readLedger.trim()}`
		: '';
	const verifyBody =
		typeof verificationLedger === 'string'
			? verificationLedger.trim()
			: formatVerificationLedger(verificationLedger);
	const verify = verifyBody ? `\n\n### VERIFICATION AND OPEN WORK\n${verifyBody}` : '';
	const transcript = transcriptFile
		? `\n\n### Transcript\nFull transcript: ${transcriptFile}\nSearch it when compaction dropped a detail: the exact user wording, file paths, errors, and decisions.\nUse search on that file with a keyword first, then read a small window around the hit. Do not read the whole file.\nA line with "type":"rewind" means every event before it, from that message index onward, was undone.`
		: '';
	return `### Checkpoint (compacted context)\n${summary.trim()}${ledger}${verify}${transcript}`;
}

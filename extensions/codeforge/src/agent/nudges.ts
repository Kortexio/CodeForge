/**
 * Harness messages for protocol events (truncation, budget, oracle) — not intent coaching.
 * Pure (no vscode) so they are unit-testable.
 */

import type { MutationSurface } from './applyPatch';
import type { ContractClass } from './modelProfile';

/** Completion hit max_tokens before a tool call was complete (a technical event). Weak edit/write. */
export const LENGTH_CAP_NOTE = [
	'Your last reply hit the output token limit (stop reason: length).',
	'Do not apologize or repeat yourself. Break the remaining work into smaller pieces.',
	'Continue with ONE tool call only:',
	'- For a new large file: write a minimal compilable skeleton (<60 lines), then add pieces with edit.',
	'- For project scaffolding, prefer the project\'s own CLI generator over hand-writing large config files.',
	'- Keep tool arguments short; never paste a whole large file in one write/edit.',
].join('\n');

/** Length cap while mutate surface is patch-only (no edit tool). */
export const LENGTH_CAP_NOTE_PATCH = [
	'Your last reply hit the output token limit (stop reason: length).',
	'Do not apologize or repeat yourself. Break the remaining work into smaller pieces.',
	'Continue with ONE apply_patch call only, with a short focused hunk (not a whole-file dump).',
].join('\n');

/** Length cap for strong contract class. */
export const LENGTH_CAP_NOTE_STRONG = [
	'Your last reply hit the output token limit (stop reason: length).',
	'Do not apologize or repeat yourself.',
	'Continue with ONE focused tool call: prefer apply_patch (when exposed) for multi-hunk work, or one edit/write with a substantial contiguous span — not line-by-line.',
].join('\n');

/** Length cap while finishing in prose (no tool call in progress). */
export const LENGTH_CAP_SUMMARY_NOTE = [
	'Your last reply hit the output token limit (stop reason: length).',
	'Reply with a short final summary only (≤15 lines). Do not paste large code blocks or long tables.',
	'If work remains, call one small tool instead of writing a long explanation.',
].join('\n');

/**
 * Keep tool definitions on the wire (prefix-cache friendly) but forbid further calls.
 * Used when the step budget is exhausted (not for stuck-tool loops — see stuckWrapPrompt).
 */
export const MAX_STEPS_PROMPT = [
	'CRITICAL — MAXIMUM STEPS REACHED',
	'',
	'The step budget for this turn is exhausted. Tools are disabled until the next user message. Respond with text only.',
	'',
	'STRICT REQUIREMENTS:',
	'1. Do NOT make any tool calls',
	'2. State clearly that the step budget for this turn was reached',
	'3. Summarize what was actually done (files written/edited, commands run) — do not invent applied patches',
	'4. List remaining work as concrete next steps (file + change), not as unapplied code blocks',
	'5. Do not ask the user to type "continue" — the UI offers a Continue button when the budget ends',
	'',
	'Any attempt to use tools is a critical violation. Respond with text ONLY.',
].join('\n');

/**
 * Soft recovery after an identical-call streak (tools stay on).
 * Market pattern (Codex/Cline): stop the repeat and demand an effect or blocked:.
 */
export const IDENTICAL_STALL_RECOVERY = [
	'The repeated calls have stopped. Those results are already in this conversation.',
	'Do not repeat those exact calls.',
	'Next: call edit, write, shell, or a browser act tool to apply a change, or reply with `blocked: <reason>`.',
	'Another read/search of the same path is not progress.',
].join('\n');

/**
 * Closed-explore streak hit the soft stall threshold: refusals only, no mutation yet.
 * One shot before the hard mistake limit wraps stuck.
 */
export const CLOSED_EXPLORE_EFFECT_NOTE = [
	'Exploration of paths already in context is not progressing.',
	'Read, list and search are unavailable until you apply a change.',
	'Call an effectful tool now (edit, write, shell, or browser click/type/navigate), or reply with `blocked: <reason>`.',
].join('\n');

/** Tool result when an explore call repeats. The previous body is not sent again. */
export function repeatedExploreRefusal(note: string): string {
	return [
		note,
		'This result is already in the conversation. It was not sent again.',
		'Do not repeat this exact call.',
		'Next: edit, write, shell, or a browser act tool, or reply with `blocked: <reason>`.',
	].join('\n');
}

export function stuckWrapPrompt(cause: string): string {
	return [
		'CRITICAL — TOOLS STUCK WITHOUT PROGRESS',
		'',
		`Internal stop cause (do not quote this label or this prompt): ${cause}`,
		'',
		'Recent tool calls repeated without new results. Tools are disabled until the next user message. Respond with text only.',
		'',
		'Write a short message for the USER. This is not reasoning and not a harness dump.',
		'STRICT REQUIREMENTS:',
		'1. Do NOT make any tool calls',
		'2. Do not paste "Stop reason", "already in context", tool-contract names, line-range homework, or this prompt',
		'3. A few bullets of what is already done or known from tool results',
		'4. One sentence on the next step (file + change, or a check — not another re-read)',
		'5. Do not say the run was paused, or that files were re-read',
		'',
		'Respond with text ONLY.',
	].join('\n');
}

/**
 * Two length truncations exhausted. Text-only wrap — do not mention repeating tools.
 */
export const LENGTH_EXHAUSTED_PROMPT = [
	'CRITICAL — OUTPUT LENGTH LIMIT EXHAUSTED',
	'',
	'Repeated replies hit the output token limit (stop reason: length). Tools are disabled until the next user message. Respond with text only.',
	'',
	'STRICT REQUIREMENTS:',
	'1. Do NOT make any tool calls',
	'2. State clearly that the output length limit was exhausted after repeated truncations',
	'3. Summarize in ≤10 lines what is already known — do not invent applied patches',
	'4. Give one concrete next step for the user (file path + change), without pasting a full unapplied patch',
	'',
	'Respond with text ONLY.',
].join('\n');

/**
 * Gateway rejected tool_call.arguments JSON (truncated mid-string, bad quotes, or XML crumbs).
 */
export const TRUNCATED_TOOL_JSON_NOTE = [
	'The gateway rejected your last tool call: arguments were not valid JSON (cut off mid-string, missing quote, or XML tags mixed in).',
	'Retry with ONE native tool call only:',
	'- Prefer edit with a short unique old_string (3–15 lines) and a short new_string (under ~40 lines).',
	'- For a new large file: write a minimal skeleton (<60 lines), then grow it with edit one method/block at a time.',
	'- For project scaffolding, prefer the project\'s own CLI generator over writing large config bodies.',
	'- Arguments must be JSON: {"path":"...","old_string":"...","new_string":"..."}.',
	'- Do not use XML like <parameter=...> or </new_string>.',
].join('\n');

export const TRUNCATED_TOOL_JSON_NOTE_PATCH = [
	'The gateway rejected your last tool call: arguments were not valid JSON (cut off mid-string, missing quote, or XML tags mixed in).',
	'Retry with ONE apply_patch call only: a short focused hunk, valid JSON wrapping the patch string if required by the gateway.',
	'Do not call edit — that tool is not available on this run.',
].join('\n');

export const TRUNCATED_TOOL_JSON_NOTE_STRONG = [
	'The gateway rejected your last tool call: arguments were not valid JSON (cut off mid-string, missing quote, or XML tags mixed in).',
	'Retry with ONE native tool call: prefer apply_patch (when exposed) or one edit with a unique contiguous function/block span — not a one-line old_string.',
	'Arguments must be valid JSON. Do not use XML like <parameter=...> or </new_string>.',
].join('\n');

export const TRUNCATED_TOOL_JSON_FINAL_NOTE = [
	'Still getting invalid tool JSON from the gateway.',
	'Read the target file again, then apply one tiny edit (one function or one listener block only).',
	'If creating projects, use the project\'s own CLI generator for scaffolding instead of large write payloads.',
	'If you cannot patch safely, reply with a short summary of what is broken and the exact lines to change.',
].join('\n');

export const TRUNCATED_TOOL_JSON_FINAL_NOTE_PATCH = [
	'Still getting invalid tool JSON from the gateway.',
	'Retry one short apply_patch hunk only. Do not call edit.',
	'If you cannot patch safely, reply with a short summary of what is broken and the exact lines to change.',
].join('\n');

export const TRUNCATED_TOOL_JSON_FINAL_NOTE_STRONG = [
	'Still getting invalid tool JSON from the gateway.',
	'Read the target again, then one apply_patch or one substantial contiguous edit — not line-by-line.',
	'If you cannot patch safely, reply with a short summary of what is broken and the exact change.',
].join('\n');

/** Pick length-cap recovery text from contract class + mutate surface. */
export function lengthCapNote(
	contractClass: ContractClass,
	surface: MutationSurface
): string {
	if (surface === 'patch-only') return LENGTH_CAP_NOTE_PATCH;
	if (contractClass === 'strong') return LENGTH_CAP_NOTE_STRONG;
	return LENGTH_CAP_NOTE;
}

/** Pick truncated-tool-JSON recovery text. */
export function truncatedToolJsonNote(
	contractClass: ContractClass,
	surface: MutationSurface,
	final: boolean
): string {
	if (surface === 'patch-only') {
		return final ? TRUNCATED_TOOL_JSON_FINAL_NOTE_PATCH : TRUNCATED_TOOL_JSON_NOTE_PATCH;
	}
	if (contractClass === 'strong') {
		return final ? TRUNCATED_TOOL_JSON_FINAL_NOTE_STRONG : TRUNCATED_TOOL_JSON_NOTE_STRONG;
	}
	return final ? TRUNCATED_TOOL_JSON_FINAL_NOTE : TRUNCATED_TOOL_JSON_NOTE;
}

/**
 * Structural one-shot: production code changed after reading a spec (or without touching tests).
 * Built from path sets only — not intent sniffing on reply text.
 */
export function specSelfCheckNote(opts: {
	sourcePaths: string[];
	specPaths: string[];
	testPaths: string[];
	/** Harness-owned probe directory (outside the workspace, removed when the run ends). */
	scratchDir?: string;
}): string {
	const sources = opts.sourcePaths.slice(0, 12).join(', ') || '(none)';
	const specs = opts.specPaths.slice(0, 8).join(', ') || '(none)';
	const tests = opts.testPaths.slice(0, 8).join(', ') || '(none)';
	const probeRules = opts.scratchDir
		? [
				'Prefer a one-off shell command for these checks. Do not create, edit or delete any file under a test directory (tests/, test/, __tests__/, or the test project) for these checks.',
				`If you need a script or project, use the scratch directory ${opts.scratchDir}: it is outside the workspace, writes there need no approval, and the harness removes it when this run ends, so there is nothing to clean up.`,
				'Cover every boundary of every rule in ONE probe: a single scratch program that prints each case (input, expected, actual). Write its files in one response and run it once; do not create one project per rule. For a compiled project, one scratch project that references the changed project is enough. Do not add a project or test file inside the workspace.',
			]
		: [
				'Prefer a one-off shell command for these checks. Do not create, edit or delete any file under a test directory (tests/, test/, __tests__/, or the test project) for these checks. If you need a temporary file or project, put it outside the workspace (OS temp dir) and delete it before finishing.',
				'If the code cannot be executed with a one-off command (e.g. a compiled project), do not scaffold a new project or test file: the existing test suite is the executable check, and each boundary condition in the source (comparison operator, inclusive/exclusive, date vs date-time) must be re-checked against the spec wording.',
			];
	return [
		'SPEC EDGE-CASE CHECK (one-shot)',
		`Source files changed: ${sources}`,
		`Spec/docs read this turn: ${specs}`,
		`Test files touched: ${tests}`,
		'Before finishing: re-read the listed spec/docs and check each stated rule against the code.',
		'Reading the code is not proof. For every rule with a limit (inclusive/exclusive bounds, dates or times, caps, rounding), execute the code at the exact boundary value and compare the output with the spec.',
		...probeRules,
		'Date-only values (e.g. "2020-01-01") parse to midnight; a rule "valid up to and including that date" must still hold later on the same day.',
		'Do not invent requirements that are not written in those specs.',
		'If a boundary check fails, call edit on the source, then re-run the test suite.',
		'If every boundary check matches the written specs, reply with a short summary.',
	].join('\n');
}

/** Empty reply before any work was done (sent at most twice). */
export const EMPTY_TURN_NOTE =
	'The reply was empty. Continue with the next tool call, or reply with a summary if the task is done.';

/** Model echoed the old fake assistant acknowledgement instead of doing the task. */
export const ACK_ECHO_NOTE = [
	'That sentence is not a result. Do not repeat it.',
	'Continue the latest request with one tool call.',
].join('\n');

/**
 * Protocol: exploration-only tools then prose finish is not done (sent at most twice).
 * Structural — based on tool counts, not user-phrase matchers.
 */
export const DIAG_ONLY_FINISH_NOTE = [
	'Implementation turn is not done after exploration-only tools (read/search/list/…).',
	'Call an effectful tool now (edit, write, shell, or browser click/type/navigate) to apply a change, or reply with `blocked: <reason>` if you cannot.',
	'A bug list or plan alone does not finish the task.',
].join('\n');

/**
 * Protocol: Agent turn still has open obligation (writes / plan / checklist / unverified).
 * Prose or a batch without submit_and_exit does not finish.
 */
export const COMPLETION_TOOL_REMINDER = [
	'This Agent turn is not complete.',
	'Open work remains (writes, plan items, checklist rows, or verification).',
	'Continue with tools, or call submit_and_exit with summary and verified=true only when tool output shows the requirement is met.',
	'If you cannot finish, reply with `blocked: <reason>`.',
].join('\n');

/** Protocol: submit_and_exit claimed verified without evidence. */
export function submitUnverifiedNote(detail: string): string {
	return [
		`submit_and_exit was refused: ${detail}`,
		'Fix the verification failure with tools, or call submit_and_exit again with verified=false and keep working, or reply with `blocked: <reason>`.',
	].join('\n');
}

/** Protocol: the turn wrote code or updated the checklist and tried to stop with rows still open. */
export function todoKeepGoingNote(next: { id: string; content: string }, pendingItems: number): string {
	return [
		`The checklist still has ${pendingItems} open item(s). Next: [${next.id}] ${next.content}`,
		'Start that item now with tools, in this turn; do not ask for confirmation.',
		'When every row is done and verified, call submit_and_exit. If it cannot be done, reply with `blocked: <reason>`.',
	].join('\n');
}

/** Protocol: the turn worked on a saved plan and tried to stop with items still open. */
export function planKeepGoingNote(next: { id: string; title: string }, pendingItems: number): string {
	return [
		`The saved plan still has ${pendingItems} open item(s). Next item: [${next.id}] ${next.title}`,
		'The plan already authorizes every item on it. Start the next item now with tools, in this turn; do not ask for confirmation.',
		'If that item is already done, tick it with wiki_write id=task-plan (`- [x]`). When every item is done and verified, call submit_and_exit. If it cannot be done, reply with `blocked: <reason>`.',
	].join('\n');
}

/**
 * One-shot: build/test green is not enough for runnable apps — launch and observe.
 * Structural (tool counts) — not reply-text sniffing.
 */
export function runtimeVerifyNote(opts?: {
	sourcePaths?: string[];
	scratchDir?: string;
	browserToolsOn?: boolean;
	devServerUrl?: string;
}): string {
	const sources = (opts?.sourcePaths ?? []).slice(0, 12).join(', ') || '(changed sources)';
	const scratch = opts?.scratchDir;
	if (opts?.browserToolsOn) {
		const url = opts.devServerUrl?.trim();
		const library = scratch
			? `- If the change is library code: call the changed functions directly from one scratch program in ${scratch}, using the project's own language and runtime, with the examples and boundary values from the request or spec. Write its files in one response and run it once. Compare the output with the expected values.`
			: '- If the change is library code: call the changed functions directly from a one-off script or REPL session in the OS temp dir, using the project\'s own language and runtime, with the examples and boundary values from the request or spec. Compare the output with the expected values.';
		return [
			'RUNTIME VERIFY (one-shot)',
			`Source files changed: ${sources}`,
			'The verification command passing is not enough.',
			url
				? `- If this is a UI: call browser_navigate on ${url}, then read the After-state.`
				: '- If this is a UI: call browser_navigate on the dev server URL or the URL printed by the start command, then read the After-state.',
			'Do not ask the user to open the URL. Playwright is bundled with CodeForge; do not add it to the workspace. For a canvas or WebGL page, call browser_screenshot — the text snapshot does not contain the frame.',
			'A shell start command is not this check.',
			library,
			'Do not count the recorded verification command as this check — it already ran.',
			'If the page or the output is wrong, fix the source and run the check again.',
			'Then reply with a short summary.',
		].join('\n');
	}
	return [
		'RUNTIME VERIFY (one-shot)',
		`Source files changed: ${sources}`,
		'The verification command passing is not enough: it only checks what the existing tests cover. Run the changed code once and observe the result.',
		'- If the project is an app (web, desktop, CLI, service): start it with its own run/start command, or open it in the browser, and observe the changed behavior (browser snapshot/screenshot, process output).',
		scratch
			? `- If the change is library code: call the changed functions directly from one scratch program in ${scratch}, using the project's own language and runtime, with the examples and boundary values from the request or spec. Write its files in one response and run it once. Compare the output with the expected values.`
			: '- If the change is library code: call the changed functions directly from a one-off script or REPL session in the OS temp dir, using the project\'s own language and runtime, with the examples and boundary values from the request or spec. Compare the output with the expected values.',
		'Do not count the recorded verification command as this check — it already ran.',
		scratch
			? 'The scratch directory is outside the workspace and the harness removes it when this run ends. Do not create or edit test files for this check.'
			: 'Keep temporary files outside the workspace and delete them afterwards. Do not create or edit test files for this check.',
		'If the run throws or shows a wrong value, fix the source and run it again.',
		'If nothing can be run here (missing runtime, no display), say so in the summary.',
		'Then reply with a short summary.',
	].join('\n');
}

/**
 * Finish refused: files changed and the workspace has no recorded verification command.
 * The agent finds it — the harness knows no language or build tool.
 */
/** Finish refused: oracle.json says `none`, but build markers are on disk now. */
export const STALE_NONE_NOTE = [
	'Not finished: .CodeForge/oracle.json says this workspace has no build or test, but build files are on disk now.',
	'That record is stale. Do not repeat it, and do not rewrite the reason.',
	'Call set_verify_command with the commands, run in order from the workspace root, that build and test it. The harness runs them now and after later changes; exit code 0 is green.',
].join('\n');

export const NO_VERIFICATION_NOTE = [
	'Not finished: files changed, and this workspace has no recorded verification command, so nothing has checked the change.',
	'Find how this project is built and tested: look at the README, CI configuration, build or manifest files, task runners and existing test folders.',
	'Then call set_verify_command with the commands, run in order from the workspace root, that build and test it. The harness runs them now and after later changes; exit code 0 is green.',
	'If the project really has no build or test, call set_verify_command with `none` and the reason.',
].join('\n');

/** Finish refused: the oracle is red. `oracleText` is the formatted oracle result. */
export function oracleRejectNote(oracleText: string): string {
	return [
		oracleText,
		'',
		'The task is not done while build/test is red. Fix the errors above, or reply with `blocked: <reason>` if you cannot.',
	].join('\n');
}

/** Written to the transcript log (not the chat reply, not the model). */
export function finalReplyNote(kind: 'still-red' | 'unverified' | 'none', detail?: string): string {
	if (kind === 'still-red') return `\n\n---\nOracle: build/test is still red (${detail ?? 'build/test'}).`;
	if (kind === 'none') return `\n\n---\nNote: this workspace has no automated verification (${detail ?? 'no reason recorded'}).`;
	return '\n\n---\nNote: no build/test was verified after the last changes.';
}

/** Empty / placeholder blocked reasons the model invents — not real blockers. */
const EMPTY_BLOCKED_REASONS = new Set([
	'none',
	'nothing',
	'n/a',
	'na',
	'-',
	'—',
	'.',
	'no',
	'ok',
	'null',
	'undefined',
]);

/** The model explicitly declares it cannot finish (`blocked: <reason>`). */
export function parseBlockedClaim(text: string): string | undefined {
	const m = /(?:^|\n)\s*(?:\*\*)?(?:blocked|bloqueado)(?:\*\*)?\s*:\s*(.+)/i.exec(String(text || ''));
	if (!m) return undefined;
	const reason = m[1].trim().slice(0, 400);
	const normalized = reason.replace(/[*_`]+/g, '').trim().toLowerCase();
	if (!normalized || EMPTY_BLOCKED_REASONS.has(normalized)) return undefined;
	return reason;
}

/**
 * A blocked finish that punts a canvas/WebGL page to the user after browser_screenshot
 * already ran. The accessibility tree names the canvas and stays unchanged; the pixels
 * are in the screenshot.
 */
export function isCanvasScreenshotPunt(reason: string): boolean {
	const t = reason.toLowerCase();
	const canvas = /canvas|webgl|three\.?js/.test(t);
	const punt =
		/open the url|abra (?:a |o )?url|seu navegador|your browser|cannot capture|can't capture|não consegu|nao consegu|unable to (?:capture|see|verify)|verifica\w* visual/.test(
			t
		);
	return canvas && punt;
}

export const CANVAS_SCREENSHOT_BLOCKED_NOTE = [
	'browser_screenshot already captured this turn.',
	'The tool result includes the visual frame: pixel size and a luminance grid. Canvas, WebGL and 2D canvas pixels are in that image.',
	'The text snapshot only names the canvas element and stays the same when the frame changes.',
	'That is not blocked. Do not ask the user to open the URL. Finish from the visual frame.',
].join(' ');

/** The model told the user to click or focus the canvas instead of calling browser_key. */
export function isUserInputPunt(text: string): boolean {
	const t = text.toLowerCase();
	const target = /canvas|webgl|foco|focus/.test(t);
	const punt =
		/precisa clicar|precisa de clique|need(?:s)? to click|click the canvas|clique no canvas|usuário precisa|usuario precisa|user (?:must|needs to)|problema de ux|ux problem/.test(
			t
		);
	return target && punt;
}

const COORD_RE = /\(\d+(?:\.\d+)?,\s*\d+(?:\.\d+)?\)/g;

/** Luminance grid body from a browser_screenshot result, when present. */
export function luminanceGrid(toolOutput: string): string | undefined {
	const m = toolOutput.match(/Luminance grid[^\n]*\n((?:[.:\-=+*#%@]+\n?){4,8})/);
	return m?.[1].trim();
}

/**
 * A finish that states a measurement or a visual change the tool results do not show.
 * Returns the harness note, or undefined when the reply stays inside the evidence.
 */
export function unsupportedEvidenceNote(
	reply: string,
	toolEvidence: string,
	grids?: { previous?: string; latest?: string }
): string | undefined {
	const evidence = toolEvidence.replace(/\s+/g, '');
	const invented = (reply.match(COORD_RE) ?? []).filter(raw => !evidence.includes(raw.replace(/\s+/g, '')));
	const motion = /se moveu|moved from|personagem|wasd funciona|gameplay funcionando/i.test(reply);
	const sameFrame =
		Boolean(grids?.previous) && Boolean(grids?.latest) && grids?.previous === grids?.latest;
	if (!invented.length && !(motion && sameFrame)) return undefined;
	const lines = [
		'The reply states a result that no tool output in this turn shows.',
		invented.length ? `These coordinates are not in a tool result: ${invented.join(', ')}.` : '',
		sameFrame && motion
			? 'The last two screenshot luminance grids are the same, so the frame did not change.'
			: '',
		'State only figures and changes that appear in a tool result. Call the tool again if the fact is missing.',
	];
	return lines.filter(Boolean).join(' ');
}

export const CANVAS_INPUT_NOTE = [
	'browser_key clicks the canvas, then holds the key for 400ms so the game loop sees it.',
	'An instant tap does not move a character. Do not tell the user to click the canvas. This is not a UX problem for them.',
	'Call browser_key for the movement key, then browser_screenshot, and compare the frame.',
].join(' ');

export const CANVAS_SCREENSHOT_REQUIRED_NOTE = [
	'The text snapshot does not contain canvas pixels. browser_screenshot does. CodeForge Playwright captures the painted frame.',
	'Call browser_screenshot now. The result includes the visual frame (size and luminance grid).',
	'Do not tell the user to open the URL. Do not say the tools cannot capture a canvas.',
].join(' ');


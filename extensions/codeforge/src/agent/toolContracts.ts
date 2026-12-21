/**
 * Tool + system contracts sent to the model (English).
 * Behavior comes from these schemas/prompts — not from chat-phrase crutches.
 */

import type { ContractClass } from './modelProfile';

export type ToolContractPromptKnobs = {
	renameSearchRule?: boolean;
	shellCmdExeHints?: boolean;
	/** Effective I/O class for this run. Default weak. */
	contractClass?: ContractClass;
};

/** @deprecated Prefer buildToolSystemContract(activeNames). Kept for callers that need the full text. */
export const TOOL_SYSTEM_CONTRACT = buildToolSystemContract(undefined);

/**
 * System tool contract mentioning only tools that are active this run.
 * Pass undefined/empty to include every optional section (legacy full surface).
 */
export function buildToolSystemContract(
	activeNames?: Iterable<string>,
	prompt?: ToolContractPromptKnobs
): string {
	const active = activeNames ? new Set(activeNames) : undefined;
	const has = (...names: string[]) => !active || names.some(n => active.has(n));
	const renameRule = prompt?.renameSearchRule !== false;
	const shellHints = prompt?.shellCmdExeHints !== false;
	const strong = prompt?.contractClass === 'strong';

	const lines: string[] = [
		'### Tool contract',
		'Call tools to inspect and change the workspace. Chat text alone never updates files.',
	];

	const mutations: string[] = [];
	if (has('edit')) mutations.push(strong ? 'edit (block/function spans)' : 'edit (surgical)');
	if (has('write')) mutations.push('write (create/full replace)');
	if (has('apply_patch')) mutations.push('apply_patch (when exposed)');
	if (mutations.length) {
		lines.push(`Mutations: ${mutations.join(', ')}.`);
	}
	if (has('edit') || has('apply_patch')) {
		lines.push(
			strong
				? 'Before edit/apply_patch: read the target this turn; copy a unique contiguous span (prefer a whole function or block) without line-number prefixes. Prefer apply_patch when exposed for multi-hunk or multi-file changes.'
				: 'Before edit/apply_patch: read the target span this turn; copy old_string from that result (omit "  N|" prefixes). Never invent old_string from memory.'
		);
	}
	if (has('edit') || has('write') || has('apply_patch')) {
		lines.push(
			'If a mutate tool reports already applied / identical / nothing to change — stop retrying that change and continue elsewhere or summarize.'
		);
	}
	if ((has('edit') && has('write')) || has('apply_patch')) {
		lines.push(
			strong
				? 'When a step needs several independent changes (new files, or non-overlapping spans), issue all those edit/write/apply_patch calls in the same response. Prefer one apply_patch with multiple hunks when that tool is exposed.'
				: 'When a step needs several independent changes (new files, or edits to different spans of one file), issue all those edit/write calls in the same response. They run in the order given and each reports its own result; do not wait for a reply between them.'
		);
	}

	const explore: string[] = [];
	// Prefer retrieve / diagnostics / definition before open-ended search or list.
	if (has('retrieve')) explore.push('retrieve');
	if (has('diagnostics')) explore.push('diagnostics');
	if (has('symbols') || has('definition') || has('references')) {
		explore.push('symbols/definition/references');
	}
	if (has('read')) explore.push('read');
	if (has('search')) explore.push('search');
	if (has('list')) explore.push('list');
	if (explore.length) {
		lines.push(`Exploration: ${explore.join(', ')}.`);
	}
	if (has('retrieve') && has('read')) {
		lines.push(
			strong
				? 'Locate code with retrieve (or a known symbol), then read each path once. A file that fits comes back whole; do not page it. Batch independent reads of different paths in one step. Use search only with a concrete pattern already present in a tool result.'
				: 'Locate code with one retrieve on the symptom (or a known symbol), then read that path once, then mutate. Use search only with a concrete pattern already present in a tool result; do not walk the repo with serial greps.'
		);
	}
	if (has('retrieve') && has('read')) {
		lines.push('Issue independent retrieve/read calls together when useful.');
	}

	const commands: string[] = [];
	if (has('shell')) commands.push('shell (cmd.exe)');
	if (has('dotnet')) commands.push('dotnet');
	if (has('web_search') || has('web_fetch')) {
		commands.push('web_search/web_fetch for docs the repo does not contain');
	}
	if (has('await_shell')) commands.push('await_shell for background jobs');
	if (commands.length) {
		lines.push(`Commands: ${commands.join('; ')}.`);
	}

	if (has('browser_navigate', 'browser_snapshot', 'browser_click', 'browser_type')) {
		lines.push(
			'Browser: Playwright bundled with CodeForge (one Chromium for any workspace). browser_key sends Enter, Space, WASD and arrows. browser_mouse clicks viewport pixels. Use those for a canvas or WebGL game; browser_click and browser_type only hit HTML. Canvas pixels are in browser_screenshot, not in the text snapshot. Do not tell the user to open the URL. Do not add Playwright to the workspace. mcp_call is not the page driver. Use computer_* only for the OS desktop.'
		);
	}
	if (has('computer_click', 'computer_screenshot')) {
		lines.push(
			'Computer: virtual-screen pixels across monitors. It bypasses the shell sandbox and needs a grant for this turn. Screenshot and OCR are allowed during an approval dialog; input is not.'
		);
	}
	if (has('computer_ocr')) {
		lines.push(
			'To act on visible text, call computer_ocr with find, then click the returned cx,cy. Do not guess pixel positions from memory.'
		);
	}
	if (has('computer_find_image')) {
		lines.push(
			'To click a picture rather than text, call computer_find_image with a template image, then computer_click at the returned cx,cy. A score below the minimum is no match — do not click a guess.'
		);
	}
	if (has('process', 'system_monitor', 'registry', 'service', 'scheduled_task', 'package', 'windows_account')) {
		lines.push(
			'Windows: prefer process / system_monitor / registry / service / scheduled_task / package / windows_account over shell equivalents (tasklist, reg, sc, schtasks, winget, net user). Read actions run directly; changes show an approval dialog and report the state read back afterwards. An "Error:" result means the change did not take effect.'
		);
	}
	if (has('run_elevated')) {
		lines.push(
			'Access denied means the action needs Administrator: use run_elevated (the user confirms at the UAC prompt) — do not retry the same call.'
		);
	}
	if (has('ask_user')) {
		lines.push(
			'When a decision belongs to the user (destructive choice, ambiguous target, missing credential), call ask_user with options instead of guessing. A dismissed question is not consent.'
		);
	}

	lines.push('Prefer dedicated tools over shell for file and git operations.');
	if (has('think')) {
		lines.push('Call `think` before a non-obvious next action; it has no side effects.');
	}
	if (has('update_status')) {
		lines.push('Prefer update_status before a final wrap-up.');
	}
	if (has('submit_and_exit')) {
		lines.push(
			'When open work is finished and verified, call submit_and_exit (summary + verified). Prose alone does not end an Agent turn with writes, open plan items, or open checklist rows.'
		);
	}

	const effectful: string[] = [];
	if (has('edit')) effectful.push('edit');
	if (has('write')) effectful.push('write');
	if (has('shell')) effectful.push('shell');
	if (has('browser_click', 'browser_type', 'browser_navigate')) effectful.push('browser act');
	const effectPhrase = effectful.length
		? effectful.join('/')
		: 'an effectful tool';
	lines.push(
		`Implementation finish: exploration-only (read/search/list/…) is not done. After a short look, call ${effectPhrase} or reply \`blocked: <reason>\`. A bug list or plan is not a substitute for applying the change.`
	);
	lines.push(
		has('browser_navigate')
			? 'Runnable UI/apps: build/test green is not done — call browser_navigate and browser_screenshot before the final summary. CodeForge bundles Playwright for every workspace. A canvas, WebGL or 2D canvas frame is in that screenshot; the text snapshot only names the canvas and will look unchanged. Do not ask the user to open the URL. Do not reply blocked because the snapshot has no game pixels. Do not add Playwright to the workspace.'
			: 'Runnable UI/apps: build/test green is not done — launch the app (shell start/dev) and observe the process output before the final summary. Opening a window that still fails at runtime is not done.'
	);
	if (
		renameRule &&
		has('search') &&
		(has('edit') || has('write') || has('apply_patch'))
	) {
		lines.push(
			'Renaming or removing an identifier is done only when a search for the old name in the requested scope returns no hits — definitions, imports, call sites and object/export keys (`oldName: x.newName` still exposes oldName). Passing tests do not prove a rename. Keep the old name only if the task asks for an alias.'
		);
	}
	lines.push(
		'Final reply: short summary of what tools changed (or that nothing was needed) — not an unapplied patch pasted as the answer.'
	);

	return lines.join('\n');
}

const READ_WEAK =
	'Read a whole file (numbered lines). Omit startLine and limit: the file comes back in one call when it is at most 100000 characters. A larger file returns its size and no body — then call retrieve or search, or pass startLine and limit (≥80 lines) for one range. A 1-line or paging walk is ignored. Do not emit more than one read for the same path in one step. Do not read a path again after it was returned in full. Use before edit so old_string matches disk.';
const READ_STRONG =
	'Read a file (numbered lines). Omit startLine and limit. When the file is at most 100000 characters the whole body comes back in one call, even if a range was also passed. A larger file returns its size and no body — then pass startLine and limit (≥80 lines) for one range, or use retrieve/search first. Batch independent reads of different paths in one step. Re-read only when the file may have changed. Use before edit so old_string matches disk.';
const WRITE_WEAK =
	'Create a new file or replace an entire file body. Prefer a short body: for large new files write a minimal skeleton (<60 lines) then grow with edit. For small changes to an existing file use edit instead. After a short diagnosis, call write/edit to apply — do not stop at a bug list. Requires path and full content.';
const WRITE_STRONG =
	'Create a new file or replace an entire file body. When most of an existing file must change, write the full body in one call. For large new files a short skeleton then edit is fine, but you may write a complete file when it fits. After a short diagnosis, call write/edit/apply_patch to apply — do not stop at a bug list. Requires path and full content.';
const EDIT_WEAK = [
	'Surgical replace in an existing file (old_string → new_string).',
	'Contract: (1) read that path this turn around the change, (2) copy a short unique old_string from the read output without line-number prefixes, (3) set new_string to the replacement.',
	'After diagnosing a fix, call edit in this turn. Do not invent old_string. If the tool returns already applied, do not retry the same edit.',
].join(' ');
const EDIT_STRONG = [
	'Replace a contiguous span in an existing file (old_string → new_string).',
	'Contract: (1) read that path this turn, (2) copy a unique contiguous span — prefer a whole function or block, not a single line — without line-number prefixes, (3) set new_string to the replacement.',
	'Issue multiple non-overlapping edits in one response when needed. Prefer apply_patch when that tool is exposed for multi-hunk or multi-file work. Do not invent old_string. If already applied, do not retry.',
].join(' ');

/** Per-tool OpenAI function descriptions (and key parameter notes). Weak-tier defaults. */
export const TOOL_DESCRIPTIONS = {
	read: READ_WEAK,
	write: WRITE_WEAK,
	edit: EDIT_WEAK,
	apply_patch:
		'Apply a *** Begin Patch *** … *** End Patch *** block (when exposed). Prefer for multi-hunk or multi-file updates; keep patches focused. Requires patch (or patchText); optional path if the body omits Update File.',
	dotnet:
		'.NET CLI structured actions: new | sln_add | add_reference | add_package | build | test. Prefer this over raw shell for dotnet commands, and prefer new / sln_add / add_reference / add_package over hand-writing .csproj/.sln bodies. Requires action; other fields depend on action.',
	set_verify_command: [
		'Record how this workspace is verified: the shell commands that build and test it, run in order from the workspace root (saved to .CodeForge/oracle.json).',
		'Find them in the project first (README, CI config, build/manifest files, task runners). The harness runs them right away and returns the result. When the Oracle-after-writes guardrail is on, it reruns them after writes and before you finish. A command the shell cannot find is not recorded. Exit code 0 is green. If the project has no build or test at all, pass `none` with the reason instead of commands.',
	].join(' '),
	list: 'List one directory (non-recursive by default). path required. Set recursive true only for shallow trees; prefer a subfolder over the workspace root.',
	search:
		'Regex/text search across workspace files. pattern required; optional path to scope. Follow-up after retrieve, for a symbol, import, or error string already in a tool result. At most a few searches per path per turn. Do not grow a pattern with extra | terms, and do not serial-grep a file that was already read.',
	search_history:
		'Search earlier chats in this workspace. query required; optional limit. Returns the session, title, date, a snippet, and the transcript file. Use search on that file for a keyword before reading a small window. Do not read the whole transcript.',
	retrieve:
		'Semantic/lexical top-k code snippets for a natural-language query. Prefer for “where is X?” and for locating code from a tool-error symptom before search/list. query required; optional k (default 6).',
	delete: 'Delete a file at path. Irreversible in the workspace — use only when the task requires removal.',
	rename:
		'Rename or move a file (oldPath → newPath). Both paths required. Files only — to rename a symbol, edit each occurrence, then search the old name until no hits remain.',
	open: 'Reveal/open a file in the editor UI. Does not modify contents. path required.',
	shell: [
		'Run a cmd.exe command in the workspace (&& chaining OK; no PowerShell/Unix pipes).',
		'Use for builds/tests/dev servers. Prefer web_search/web_fetch for HTTP and dedicated tools for file/git ops.',
		'Long jobs: background=true then await_shell. command required.',
		'description is a short sentence of what the command does; the chat card shows it.',
	].join(' '),
	shellUnixHints:
		'cmd.exe has no Unix tools or heredocs: use del (not rm), type (not cat), findstr (not grep/tail/head), %TEMP% (not /tmp); create files with write, not `cat > file << EOF`; PowerShell cmdlets (Set-Content, Out-File) do not run here.',
	await_shell:
		'Wait/poll a background shell job. id required (from shell background). Optional pattern regex on output; optional block_until_ms.',
	web_search:
		'Search the public web (no API key) when the repo and the context packet do not support the fact. query required; optional max_results.',
	web_fetch:
		'Fetch an http(s) URL and return readable text. url required; optional max_chars. Localhost is allowed. file: and link-local metadata hosts are blocked.',
	todo_write:
		'Create or update a multi-step checklist for this session. todos array required (content; optional id/status). merge defaults true.',
	submit_and_exit:
		'Declare the Agent turn finished. summary required; verified true only when tool output shows the requirement is met (oracle green or recorded none, and the last local After-state has no console/page errors). Without this tool, an Agent turn with open work is not done.',
	git_add: 'Stage files (git add). Optional paths array; omit to stage all relevant changes.',
	git_commit: 'Create a git commit. message required. Prefer after git_add when staging is needed.',
	git_push:
		'Push the current branch (git push). Optional set_upstream, remote, branch.',
	gh_pr_create:
		'Create a GitHub pull request via gh. title and body required; optional base, draft.',
	edit_notebook:
		'Edit or insert a Jupyter .ipynb cell. path, cell_index, new_source required; optional cell_language, is_new_cell.',
	generate_image:
		'Generate an image from a prompt (local SVG or images API). Saves under .CodeForge/artifacts/images/. prompt required; optional filename.',
	canvas_write:
		'Write a canvas doc under .CodeForge/canvas/ (md or html) and open it beside the chat. Same id reopens and replaces that artifact. id, title, and content required; optional format (md|html).',
	voice_status: 'Report whether voice input is available (status only; does not record audio).',
	diagnostics:
		'Language-server errors and warnings for a file or the workspace. Optional path. Use this as proof of compile/type health alongside the oracle, not a phrase in the final summary.',
	symbols:
		'List document symbols (path) or search workspace symbols (query). Provide path and/or query.',
	references:
		'Find references at a 1-based line (and character) in a file. path and line required.',
	definition:
		'Go to definition at a 1-based line (and character) in a file. path and line required.',
	git_status: 'Show working-tree status (git status). No arguments.',
	git_diff: 'Show git diff. Optional path to scope to one file.',
	git_log: 'Show recent commits. Optional limit.',
	git_commit_msg: 'Suggest a commit message from current changes. No required args.',
	git_blame: 'Git blame for a file. path required; optional start/end line.',
	git_conflicts: 'List merge conflict paths in the workspace. No arguments.',
	wiki_read: 'Read a project wiki doc by id, or list ids if omitted.',
	wiki_write: 'Create/update a project wiki document. id and content (or fields) as required by the schema.',
	wiki_search: 'Search project wiki documents. query required.',
	wiki_fact: 'Add or supersede a project fact (key/value). key and value required; optional reason.',
	wiki_facts: 'List current project facts. No arguments.',
	update_status:
		'Save a handoff checkpoint before wrapping up: objective, stoppedAt, next (required); optional blockers, files.',
	think:
		'Record a short reasoning step before a non-obvious next action. thought required. No side effects — does not read or change files.',
	browser_navigate: [
		'Open a URL in the Playwright Chromium that ships with CodeForge. url required. Works in any workspace; do not install Playwright in the project.',
		'Result includes After page state — that state is the source of truth for click targets. Canvas pixels are in browser_screenshot.',
		'Do not ask the user to open the URL.',
	].join(' '),
	browser_snapshot: [
		'Text snapshot of the current page (URL, title, body text). Source of truth before deciding a click/type target.',
		'Prefer a fresh snapshot when the page may have changed. No arguments.',
	].join(' '),
	browser_click: [
		'Click a CSS selector. selector required.',
		'Result is not only “Clicked”: it includes whether the UI changed and the After page state.',
		'If UI UNCHANGED, do not repeat the same selector — fix the app or choose another action. Expected outcome = action + After state.',
	].join(' '),
	browser_type: [
		'Type into a CSS selector. selector and text required.',
		'Result includes UI change verdict and After page state (same observe-after-act contract as browser_click).',
	].join(' '),
	browser_hover: 'Hover a CSS selector or @ref. selector required.',
	browser_key: [
		'Send a key to the Playwright page. key required: Enter, Space, Escape, ArrowUp, ArrowDown, ArrowLeft, ArrowRight, or a character (w, a, s, d).',
		'Clicks the canvas first (focus and the user gesture). press holds the key for 400ms so a game loop that polls held keys can move. action: press (default) | down | up | hold. Optional times (max 30) and hold_ms (hold, default 200, max 3000).',
		'Do not ask the user to click the canvas. The text snapshot often stays the same. Call browser_screenshot to see the frame.',
	].join(' '),
	browser_mouse: [
		'Mouse on the Playwright page in viewport pixels. action: click | move | down | up | drag | wheel.',
		'click, move, down and up need x and y. drag also needs to_x and to_y. wheel uses dx and dy (optional x, y). Optional button: left | right | middle.',
		'Use this when the game is a canvas with no HTML button. Then call browser_screenshot.',
	].join(' '),
	browser_tabs:
		'Playwright tabs owned by CodeForge. action: list | new | switch | close. switch and close need id.',
	computer_screenshot:
		'Capture the Windows virtual screen (all monitors) to an artifact. Needs the turn grant. Not written to the wiki.',
	computer_click:
		'Click virtual-screen x,y on Windows. Optional button (left | right | middle, default left) and double (true for a double-click). Needs the turn grant. Refused while an approval dialog is open.',
	computer_move: 'Move the pointer to virtual-screen x,y. Needs the turn grant.',
	computer_type: 'Type text into the focused OS window via SendKeys. text required. Needs the turn grant.',
	computer_key:
		'Press a SendKeys token: {ENTER}, {TAB}, ^c (Ctrl+C), %{F4} (Alt+F4), +{TAB} (Shift+Tab). key required. For the Windows key use computer_hotkey. Needs the turn grant.',
	computer_scroll: 'Scroll the mouse wheel. dy is notches (positive up). Needs the turn grant.',
	computer_drag:
		'Press at x1,y1, move to x2,y2 and release (drag-and-drop, selections, sliders). Optional button (default left). Virtual-screen pixels. Needs the turn grant.',
	computer_hotkey:
		'Press a key chord such as ctrl+shift+esc, win+r, alt+tab, ctrl+s. keys required (names: ctrl, shift, alt, win, enter, esc, tab, space, f1-f24, arrows, letters, digits). Needs the turn grant.',
	computer_ocr:
		'Read text on screen with Windows OCR. Optional region x,y,width,height (default: all monitors). Optional find: returns only lines containing that text with a cx,cy click point. Coordinates are virtual-screen pixels for computer_click. Needs the turn grant.',
	computer_find_image:
		'Find a template image on the Windows virtual screen (pixel match). path is a PNG/BMP/JPG of the element. Optional region x,y,width,height and min_score (0-1, default 0.9). Returns the box and a cx,cy click point, or "No match" when the best score is below min_score. Needs the turn grant.',
	web_download:
		'Download an http(s) URL to a workspace file. url and path (workspace-relative) required; optional max_mb (default 200) and overwrite. Returns bytes and sha256 of the saved file.',
	process: [
		'Windows processes. action: list | kill | set_priority.',
		'list: optional name filter, sort (memory | cpu), limit. kill: pid, or name (all: true when several match); protected system processes and the CodeForge host are refused; the result lists what is still running.',
		'set_priority: pid and priority (Idle | BelowNormal | Normal | AboveNormal | High).',
	].join(' '),
	system_monitor: [
		'Live machine metrics and logs on Windows. action: snapshot | event_log.',
		'snapshot: CPU %, free memory, disks, uptime; optional samples (1-10) and interval_ms for a short series.',
		'event_log: log (default System; e.g. Application, Microsoft-Windows-PowerShell/Operational), optional level (critical | error | warning | information, or a list), since_minutes, provider, max.',
	].join(' '),
	clipboard: 'Read or replace the clipboard text. action: read | write (text required for write). Each call asks the user, since the clipboard can hold secrets.',
	notify_user:
		'Notify the user without waiting for a reply: a CodeForge notification, plus a Windows tray balloon when the IDE is not focused (tray true/false overrides). message required; optional title, level (info | warning | error).',
	ask_user:
		'Ask the user a question and wait for the answer (quick pick / input box). question required; optional options (string list), multiple (pick several), allow_free_text (default true). Returns the answer, or that the user dismissed it.',
	registry: [
		'Windows registry. action: read | list | write | create_key | delete_value | delete_key.',
		'path like HKCU\\Software\\MyApp (HKLM, HKCU, HKCR, HKU, HKCC). name is the value name ("(default)" for the default value).',
		'write: name, value, type (String | ExpandString | DWord | QWord | MultiString | Binary; default String); the key is created when missing and the value is read back.',
		'delete_key refuses hive roots and core Windows keys. HKLM writes need Administrator.',
	].join(' '),
	service: [
		'Windows services. action: list | status | start | stop | restart | set_startup.',
		'list: optional filter (name or display name), status (running | stopped), limit. Others need name (the service name, not the display name).',
		'start/stop/restart wait up to 30s for the final state; optional force stops dependents. set_startup: startup_type (Automatic | Manual | Disabled). Core Windows services cannot be stopped or disabled. Changes usually need Administrator.',
	].join(' '),
	scheduled_task: [
		'Windows Task Scheduler. action: list | get | create | delete | run | enable | disable.',
		'path is the task folder (default \\). list: optional filter, include_microsoft. Others need name.',
		'create: command (program), optional arguments, working_directory, description, trigger (once | daily | weekly | logon | startup), at ("HH:mm" or "YYYY-MM-DDTHH:mm" for once/daily/weekly), days_of_week for weekly, run_level (limited | highest), replace (overwrite an existing task).',
		'Tasks under \\Microsoft\\ are read-only here.',
	].join(' '),
	package: [
		'Install software. manager: winget (default) | choco | msi. action: search | list | show | list_upgrades | install | uninstall | upgrade.',
		'winget: id is the exact id from search (e.g. Git.Git); optional version, scope (user | machine), source. Checked with winget list afterwards.',
		'choco: id is the Chocolatey id. Needs Chocolatey installed; otherwise the result is Not run.',
		'msi: list/search/show read installed products. install/upgrade need path (a .msi); uninstall needs id (product code {GUID}) or path. Optional properties (NAME=VALUE). msiexec runs quiet (/qn) and the product code is checked in the uninstall registry afterwards.',
	].join(' '),
	windows_account: [
		'Local Windows users and groups. action: list_users | list_groups | group_members | create_user | delete_user | enable_user | disable_user | add_to_group | remove_from_group.',
		'user and group are names. create_user makes an account with no password (optional full_name, description); the user sets the password.',
		'The signed-in user and the built-in Administrator are protected. Changes need Administrator.',
	].join(' '),
	run_elevated: [
		'Run one cmd.exe command line as Administrator. The user must accept the Windows UAC prompt; a declined prompt returns "Not run: denied by user".',
		'command required (single line, && chaining OK; it runs from a .cmd file, so write %% for for-loop variables); optional cwd (default workspace), timeout_ms (default 300000).',
		'Returns the exit code and combined output.',
	].join(' '),
	browser_screenshot: [
		'Viewport screenshot from CodeForge Playwright, including canvas, WebGL and 2D canvas pixels. Saved as an artifact. The image is attached on the next step when this model accepts images.',
		'The accessibility snapshot only names the canvas element and stays the same when the frame changes. That does not mean the capture failed and is not a reason to ask the user to open the URL.',
		'Also returns After text state (console and network issues included). For click targets prefer browser_snapshot.',
	].join(' '),
	delegate_task: [
		'Run a focused subagent and return its report only. The files it read stay in the sub-run.',
		'mode: explore (read-only, for a broad search across the repo), general (full tools), plan, bugbot (read-only bug review of the diff), security-review (read-only security review of the diff), or the name of a custom agent in .CodeForge/agents or ~/.CodeForge/agents.',
		'thoroughness on explore: quick, medium, or very thorough (default medium).',
		'task required; optional context. A focused lookup uses retrieve, then one read of each hit, not this tool.',
	].join(' '),
	create_goal: 'Persist the session goal until it is done. text required.',
	update_goal: 'Update the session goal. action: done | replace. text required when action is replace.',
	rename_chat: 'Rename the current chat session. title required.',
	mcp_call:
		'Call an MCP tool by its full name server__tool. tool is required. arguments is optional. A bare tool name is rejected when two connected servers expose it. Do not read mcp.json and do not spawn node or npx to reach an MCP server.',
	skill:
		'Load a playbook/skill by id or title when you need domain conventions or a workflow. name required. Catalog is injected at runtime.',
} as const;

export type ToolDescriptionName = Exclude<keyof typeof TOOL_DESCRIPTIONS, 'shellUnixHints'>;

export function toolDescription(
	name: ToolDescriptionName,
	prompt?: ToolContractPromptKnobs
): string {
	if (name === 'shell' && prompt?.shellCmdExeHints !== false) {
		return `${TOOL_DESCRIPTIONS.shell} ${TOOL_DESCRIPTIONS.shellUnixHints}`;
	}
	const strong = prompt?.contractClass === 'strong';
	if (strong) {
		if (name === 'read') return READ_STRONG;
		if (name === 'write') return WRITE_STRONG;
		if (name === 'edit') return EDIT_STRONG;
	}
	return TOOL_DESCRIPTIONS[name];
}

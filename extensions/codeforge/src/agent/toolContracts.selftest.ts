/**
 * Ensures every agent tool has a non-empty contract description.
 */
import {
	TOOL_DESCRIPTIONS,
	TOOL_SYSTEM_CONTRACT,
	buildToolSystemContract,
	toolDescription,
} from './toolContracts';
import { CORE } from './toolPermissions';

function assert(cond: boolean, msg: string): void {
	if (!cond) throw new Error(msg);
}

assert(TOOL_SYSTEM_CONTRACT.includes('### Tool contract'), 'system contract header');
assert(/edit/i.test(TOOL_SYSTEM_CONTRACT), 'system mentions edit');
assert(/read/i.test(TOOL_SYSTEM_CONTRACT), 'system mentions read');
assert(/already applied/i.test(TOOL_SYSTEM_CONTRACT), 'system mentions already applied');
assert(/Browser:|snapshot/i.test(TOOL_SYSTEM_CONTRACT), 'full contract mentions browser');
assert(/UI UNCHANGED|After page state/i.test(toolDescription('browser_click')), 'click contract observe-after');
assert(/Implementation finish|exploration-only|blocked:/i.test(TOOL_SYSTEM_CONTRACT), 'system finish contract');
assert(/Runnable UI\/apps|launch the app/i.test(TOOL_SYSTEM_CONTRACT), 'runtime verify finish line');
assert(/After diagnosing|bug list/i.test(toolDescription('edit')), 'edit pushes apply after diagnosis');

const coreOnly = buildToolSystemContract(CORE);
assert(coreOnly.includes('### Tool contract'), 'core contract header');
assert(/edit/i.test(coreOnly), 'core mentions edit');
assert(!/Browser:/i.test(coreOnly), 'core omits the browser section when its group is off');
assert(!/web_search/i.test(coreOnly), 'core omits web when its group is off');
assert(!/Computer:/i.test(coreOnly), 'core omits the computer section when its group is off');
assert(!/symbols\/definition/i.test(coreOnly), 'core omits navigation when inactive');
assert(
	/Locate code with one retrieve on the symptom/.test(coreOnly),
	'retrieve-first locate rule in core contract'
);
assert(
	/Issue independent retrieve\/read calls together/.test(coreOnly),
	'parallel retrieve/read hint in core contract'
);

assert(
	/Renaming or removing an identifier is done only when a search for the old name/.test(coreOnly),
	'core contract requires a zero-hit search to finish a rename'
);
assert(/export keys/.test(coreOnly), 'rename contract covers object/export keys');
assert(/Passing tests do not prove a rename/.test(coreOnly), 'rename contract: green tests are not enough');
assert(
	!/Renaming or removing an identifier/.test(buildToolSystemContract(['read', 'edit'])),
	'rename contract only when search is active'
);
assert(/Files only/.test(toolDescription('rename')), 'rename tool is file-only');
assert(
	/del \(not rm\)/.test(toolDescription('shell')) && /%TEMP% \(not \/tmp\)/.test(toolDescription('shell')),
	'shell contract maps Unix habits to cmd.exe'
);
assert(
	!/del \(not rm\)/.test(toolDescription('shell', { shellCmdExeHints: false })),
	'shell Unix hints can be disabled via profile'
);
assert(
	!/Renaming or removing/.test(buildToolSystemContract(CORE, { renameSearchRule: false })),
	'rename rule can be disabled via profile'
);

const withBrowser = buildToolSystemContract([...CORE, 'browser_snapshot', 'browser_click']);
assert(/Browser:/i.test(withBrowser), 'browser section when active');

const expected = [
	'read',
	'write',
	'edit',
	'apply_patch',
	'dotnet',
	'set_verify_command',
	'list',
	'search',
	'search_history',
	'retrieve',
	'delete',
	'rename',
	'open',
	'shell',
	'await_shell',
	'web_search',
	'web_fetch',
	'todo_write',
	'git_add',
	'git_commit',
	'git_push',
	'gh_pr_create',
	'edit_notebook',
	'generate_image',
	'canvas_write',
	'voice_status',
	'diagnostics',
	'symbols',
	'references',
	'definition',
	'git_status',
	'git_diff',
	'git_log',
	'git_commit_msg',
	'git_blame',
	'git_conflicts',
	'wiki_read',
	'wiki_write',
	'wiki_search',
	'wiki_fact',
	'wiki_facts',
	'update_status',
	'think',
	'browser_navigate',
	'browser_snapshot',
	'browser_click',
	'browser_type',
	'browser_screenshot',
	'browser_scroll',
	'browser_press_key',
	'browser_hover',
	'browser_select_option',
	'browser_wait',
	'browser_tabs',
	'browser_close',
	'computer_screenshot',
	'computer_click',
	'computer_move',
	'computer_type',
	'computer_key',
	'computer_scroll',
	'computer_drag',
	'computer_hotkey',
	'computer_ocr',
	'computer_find_image',
	'web_download',
	'process',
	'system_monitor',
	'clipboard',
	'notify_user',
	'ask_user',
	'registry',
	'service',
	'scheduled_task',
	'package',
	'windows_account',
	'run_elevated',
	'delegate_task',
	'mcp_call',
	'skill',
] as const;

const keys = Object.keys(TOOL_DESCRIPTIONS)
	.filter(k => k !== 'shellUnixHints')
	.sort();
assert(keys.length === expected.length, `description count ${keys.length} !== ${expected.length}`);
for (const name of expected) {
	const d = toolDescription(name as typeof expected[number]);
	assert(typeof d === 'string' && d.trim().length > 20, `thin description: ${name}`);
}
assert(
	/README, CI config, build\/manifest files/.test(toolDescription('set_verify_command')) &&
		/exit code 0 is green/i.test(toolDescription('set_verify_command')) &&
		!/dotnet|npm|pytest|cargo/i.test(toolDescription('set_verify_command')),
	'verification contract: the agent finds the commands; no stack named'
);
assert(!/Windows: prefer process/.test(coreOnly), 'core omits the Windows section when its groups are off');
const withAdmin = buildToolSystemContract([...CORE, 'registry', 'run_elevated', 'ask_user']);
assert(/Windows: prefer process/.test(withAdmin), 'Windows section when admin tools are active');
assert(/run_elevated/.test(withAdmin) && /ask_user with options/.test(withAdmin), 'elevation and ask_user rules');
assert(/old_string/i.test(toolDescription('edit')), 'edit contract mentions old_string');
assert(/read/i.test(toolDescription('edit')), 'edit contract requires read');

console.log('toolContracts.selftest: ok');

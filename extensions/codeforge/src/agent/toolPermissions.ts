/**
 * OpenCode-style tool permissions: allow / ask / deny.
 * Tools with wildcard deny are removed from the LLM request (not only blocked at execute).
 * Pure — no vscode.
 */

export type PermissionAction = 'allow' | 'ask' | 'deny';

export interface PermissionRule {
	permission: string;
	pattern: string;
	action: PermissionAction;
}

export type PermissionRuleset = PermissionRule[];

export type ToolPermissionProfile = 'build' | 'explore' | 'plan' | 'status' | 'coach' | 'ask';

/** edit/write/apply_patch share the OpenCode `edit` permission key. */
const EDIT_TOOLS = new Set(['edit', 'write', 'apply_patch']);

function permissionKeyForTool(tool: string): string {
	return EDIT_TOOLS.has(tool) ? 'edit' : tool;
}

function wildcardMatch(value: string, pattern: string): boolean {
	if (pattern === '*') return true;
	if (pattern === value) return true;
	// Simple prefix* suffix (e.g. browser_*)
	if (pattern.endsWith('*') && !pattern.slice(0, -1).includes('*')) {
		return value.startsWith(pattern.slice(0, -1));
	}
	return false;
}

export function merge(...rulesets: PermissionRuleset[]): PermissionRuleset {
	return rulesets.flat();
}

/**
 * Tools that must not appear in the LLM `tools` array.
 * Mirrors OpenCode Permission.disabled: only pattern "*" + deny removes a tool.
 * Prefix patterns like browser_* are applied by expanding into per-tool deny rules in profiles.
 */
export function disabled(toolNames: string[], ruleset: PermissionRuleset): Set<string> {
	const result = new Set<string>();
	for (const tool of toolNames) {
		const key = permissionKeyForTool(tool);
		const rule = [...ruleset].reverse().find(r => wildcardMatch(key, r.permission));
		if (!rule) continue;
		if (rule.pattern === '*' && rule.action === 'deny') {
			result.add(tool);
		}
	}
	return result;
}

function denyAll(): PermissionRuleset {
	return [{ permission: '*', pattern: '*', action: 'deny' }];
}

function allow(...names: string[]): PermissionRuleset {
	return names.map(permission => ({ permission, pattern: '*', action: 'allow' as const }));
}

/** Ask mode: read the repo + web (no writes / shell mutators). */
export const ASK_ALLOWED_TOOLS = [
	'list',
	'read',
	'search',
	'search_history',
	'retrieve',
	'diagnostics',
	'symbols',
	'references',
	'definition',
	'git_status',
	'git_diff',
	'git_log',
	'git_blame',
	'open',
	'wiki_read',
	'wiki_search',
	'wiki_facts',
	'web_search',
	'web_fetch',
	'skill',
	'update_status',
	'todo_write',
	'create_goal',
	'update_goal',
	'rename_chat',
] as const;

/** Plan-mode allow-list (same surface as legacy PLAN_MODE_TOOLS). */
export const PLAN_ALLOWED_TOOLS = [
	'list',
	'read',
	'search',
	'search_history',
	'retrieve',
	'diagnostics',
	'symbols',
	'references',
	'definition',
	'git_status',
	'git_diff',
	'git_log',
	'git_blame',
	'open',
	'wiki_read',
	'wiki_search',
	'wiki_write',
	'wiki_fact',
	'wiki_facts',
	'update_status',
	'skill',
	'web_search',
	'web_fetch',
	'todo_write',
	'create_goal',
	'update_goal',
	'rename_chat',
	/** Draft/lock checks for the experiment loop (path-gated at execute). */
	'write',
	'edit',
	'apply_patch',
] as const;

/** Method coach: JSON reply only; harness writes habits.json + SKILL.md. */
export const COACH_ALLOWED_TOOLS = ['think', 'update_status'] as const;

/** Explore / find-in-repo surface (no shell or writes). */
export const EXPLORE_ALLOWED_TOOLS = [
	'read',
	'list',
	'search',
	'search_history',
	'retrieve',
	'diagnostics',
	'symbols',
	'references',
	'definition',
	'open',
	'skill',
	'update_status',
	'git_status',
	'git_diff',
	'git_log',
	'web_search',
	'web_fetch',
	'create_goal',
	'update_goal',
	'rename_chat',
] as const;

const EXPLORE_ALLOWED = EXPLORE_ALLOWED_TOOLS;

/**
 * Default Agent surface is CORE. web, browser, and computer are not in CORE;
 * they are optional groups from `codeforge.ai.toolGroups` (default empty) and mode toolGroups.
 */
export const WEB_CORE = ['web_search', 'web_fetch', 'web_download'] as const;

/** In-IDE browser tools the workbench already implements (CDP). */
export const BROWSER_CORE = [
	'browser_navigate',
	'browser_snapshot',
	'browser_click',
	'browser_type',
	'browser_screenshot',
	'browser_hover',
	'browser_key',
	'browser_mouse',
	'browser_tabs',
] as const;

/**
 * Agent build with no explicit groups gets the in-IDE browser and web tools.
 * An explicit list that omits `browser` or `web` is the opt-out (for example `['git']`).
 */
export function agentToolGroups(
	configured: readonly string[] | undefined,
	opts: { agentBuild: boolean }
): string[] {
	const groups = [
		...new Set((configured ?? []).map(group => String(group).trim()).filter(Boolean)),
	];
	if (!opts.agentBuild) return groups;
	if (groups.length === 0) return ['browser', 'web'];
	return groups;
}

/** Desktop control. Always listed on build; each turn still needs a grant. */
export const COMPUTER_CORE = [
	'computer_screenshot',
	'computer_click',
	'computer_type',
	'computer_key',
	'computer_scroll',
	'computer_move',
	'computer_drag',
	'computer_hotkey',
	'computer_ocr',
	'computer_find_image',
] as const;

/** Processes, live machine metrics, clipboard. */
export const SYSTEM_CORE = ['process', 'system_monitor', 'clipboard'] as const;

/** Talk to the person at the machine: notifications and blocking questions. */
export const INTERACTION_CORE = ['notify_user', 'ask_user'] as const;

/** Machine administration. Mutating actions always show the approval dialog. */
export const WINDOWS_ADMIN_CORE = [
	'registry',
	'service',
	'scheduled_task',
	'package',
	'windows_account',
	'run_elevated',
] as const;

/**
 * Code-turn surface (frontier plan §1b). Every request of a turn declares these same names, so the
 * tools block does not change between calls. Web, browser and computer are not here: they are the
 * `web`, `browser` and `computer` groups, enabled by config or agent mode. The task text never
 * decides it.
 */
export const CORE = [
	'read',
	'edit',
	'write',
	'delete',
	'apply_patch',
	'list',
	'search',
	'search_history',
	'retrieve',
	'shell',
	'await_shell',
	'dotnet',
	'set_verify_command',
	'diagnostics',
	'todo_write',
	'submit_and_exit',
	'delegate_task',
	'think',
	'update_status',
	'skill',
	'create_goal',
	'update_goal',
	'rename_chat',
	'canvas_write',
] as const;

export const TOOL_GROUPS = {
	web: [...WEB_CORE],
	browser: [...BROWSER_CORE],
	computer: [...COMPUTER_CORE],
	system: [...SYSTEM_CORE],
	interaction: [...INTERACTION_CORE],
	windows_admin: [...WINDOWS_ADMIN_CORE],
	git: [
		'git_status',
		'git_diff',
		'git_log',
		'git_blame',
		'git_conflicts',
		'git_commit_msg',
		'git_add',
		'git_commit',
		'git_push',
		'gh_pr_create',
	],
	wiki: ['wiki_read', 'wiki_search', 'wiki_write', 'wiki_fact', 'wiki_facts'],
	media: ['generate_image', 'canvas_write', 'voice_status'],
	notebook: ['edit_notebook'],
	navigation: ['symbols', 'references', 'definition'],
	files: ['delete', 'rename', 'open'],
} as const;

export type ToolGroupName = keyof typeof TOOL_GROUPS;

export function toolsForGroups(groups: Iterable<string>): string[] {
	const out: string[] = [];
	for (const g of groups) {
		const key = String(g).trim() as ToolGroupName;
		const list = TOOL_GROUPS[key];
		if (list) out.push(...list);
	}
	return out;
}

export interface ProfileOptions {
	/** Include mcp_call when MCP tools are connected. */
	mcpAvailable?: boolean;
	/** @deprecated delegate_task is always in build; kept for callers. */
	exploreSubagent?: boolean;
	/**
	 * Enabled optional tool groups for the build profile
	 * (from config + agent mode). Ignored for other profiles.
	 */
	toolGroups?: string[];
}

export function rulesetForProfile(
	profile: ToolPermissionProfile,
	opts: ProfileOptions = {}
): PermissionRuleset {
	switch (profile) {
		case 'status':
			return merge(denyAll(), allow('update_status'));
		case 'ask':
			return merge(
				denyAll(),
				allow(...ASK_ALLOWED_TOOLS, ...(opts.mcpAvailable ? ['mcp_call'] : []))
			);
		case 'plan':
			return merge(
				denyAll(),
				allow(...PLAN_ALLOWED_TOOLS, ...(opts.mcpAvailable ? ['mcp_call'] : []))
			);
		case 'coach':
			return merge(denyAll(), allow(...COACH_ALLOWED_TOOLS));
		case 'explore':
			return merge(
				denyAll(),
				allow(...EXPLORE_ALLOWED, ...(opts.mcpAvailable ? ['mcp_call'] : []))
			);
		case 'build': {
			const extras: string[] = [...toolsForGroups(opts.toolGroups ?? [])];
			if (opts.mcpAvailable) extras.push('mcp_call');
			return merge(denyAll(), allow(...CORE, ...extras));
		}
	}
}

export function filterToolsByRuleset(allNames: string[], ruleset: PermissionRuleset): Set<string> {
	const off = disabled(allNames, ruleset);
	return new Set(allNames.filter(n => !off.has(n)));
}

export function filterToolsByProfile(
	allNames: string[],
	profile: ToolPermissionProfile,
	opts: ProfileOptions = {}
): Set<string> {
	return filterToolsByRuleset(allNames, rulesetForProfile(profile, opts));
}

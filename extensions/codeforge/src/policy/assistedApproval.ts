/**
 * Deterministic assisted approval. No LLM classifier.
 * Deny/sandbox run before these rules.
 */

import * as path from 'path';

const READ_TOOLS = new Set([
	'read',
	'open',
	'list',
	'search',
	'retrieve',
	'symbols',
	'definition',
	'references',
	'outline',
	'diagnostics',
]);

const WORKSPACE_EDIT_TOOLS = new Set(['edit', 'write', 'apply_patch', 'rename']);

const TEST_COMMAND =
	/^(?:npm(?:\.cmd)?\s+test\b|npm(?:\.cmd)?\s+run\s+test\b|node\s+--test\b|dotnet\s+test\b|pytest\b|python(?:3)?\s+-m\s+pytest\b|cargo\s+test\b|go\s+test\b|mvn\s+test\b|gradlew?(?:\.bat)?\s+test\b)/i;

export type AssistedDecision = 'allow' | 'hitl';

function pathsOf(tool: string, args: Record<string, unknown>): string[] {
	const out: string[] = [];
	for (const key of ['path', 'oldPath', 'newPath']) {
		if (typeof args[key] === 'string' && args[key]) out.push(String(args[key]));
	}
	if (tool === 'apply_patch' && typeof args.patch === 'string') {
		for (const m of String(args.patch).matchAll(/^\*\*\* (?:Update|Add|Delete) File:\s+(.+)$/gm)) {
			out.push(m[1].trim());
		}
	}
	return out;
}

export function isOutsideWorkspace(workspaceRoot: string | undefined, relOrAbs: string): boolean {
	if (!workspaceRoot || !relOrAbs) return false;
	const abs = path.isAbsolute(relOrAbs) ? path.resolve(relOrAbs) : path.resolve(workspaceRoot, relOrAbs);
	const root = path.resolve(workspaceRoot);
	const rel = path.relative(root, abs);
	return rel.startsWith('..') || path.isAbsolute(rel);
}

export function isManifestTestCommand(command: string): boolean {
	return TEST_COMMAND.test(command.trim());
}

export function isPublishOrPush(command: string): boolean {
	const c = command.trim();
	return /\bgit\s+push\b/i.test(c) || /\b(?:npm|pnpm|yarn)\s+publish\b/i.test(c) || /\bdotnet\s+nuget\s+push\b/i.test(c);
}

export function assistedDecision(
	tool: string,
	args: Record<string, unknown>,
	workspaceRoot: string | undefined
): AssistedDecision {
	const name = tool.trim().toLowerCase();
	if (READ_TOOLS.has(name)) return 'allow';
	if (WORKSPACE_EDIT_TOOLS.has(name)) {
		const outside = pathsOf(name, args).some(p => isOutsideWorkspace(workspaceRoot, p));
		return outside ? 'hitl' : 'allow';
	}
	if (name === 'delete') {
		const target = String(args.path ?? '');
		if (isOutsideWorkspace(workspaceRoot, target)) return 'hitl';
		return 'hitl';
	}
	if (name === 'shell' || name === 'dotnet') {
		const command = String(args.command ?? args.arguments ?? '');
		if (isPublishOrPush(command)) return 'hitl';
		if (isManifestTestCommand(command)) return 'allow';
		return 'hitl';
	}
	return 'hitl';
}

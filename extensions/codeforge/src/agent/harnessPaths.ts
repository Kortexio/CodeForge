/**
 * Workspace paths the harness writes for itself. Search and the code index
 * must not treat them as project source. Skills, rules and hooks stay visible.
 */

const PRIVATE_SEGMENTS = [
	'/.CodeForge/memory/',
	'/.CodeForge/tool-output/',
	'/.CodeForge/plans/archive/',
];

export function normalizeFsPath(filePath: string): string {
	return filePath.replace(/\\/g, '/');
}

/** True for harness artifacts that must not show up in code search. */
export function isHarnessPrivatePath(filePath: string): boolean {
	const p = normalizeFsPath(filePath);
	const padded = p.endsWith('/') ? p : `${p}/`;
	return PRIVATE_SEGMENTS.some(seg => padded.includes(seg) || p.endsWith(seg.slice(0, -1)));
}

/** True for anything under a workspace `.CodeForge` directory. */
export function isUnderCodeForgeDir(filePath: string): boolean {
	const p = normalizeFsPath(filePath);
	return p.includes('/.CodeForge/') || p.endsWith('/.CodeForge');
}

/** Index watcher skips harness files. Source outside `.CodeForge/` still refreshes. */
export function shouldIndexFileEvent(fsPath: string): boolean {
	return !isUnderCodeForgeDir(fsPath);
}

/**
 * Glob passed to the editor search. Brace groups cover the usual build
 * dirs; `.CodeForge` private trees are also dropped in the result filter
 * because a single glob cannot express every nested folder reliably.
 */
export const WORKSPACE_SEARCH_EXCLUDE =
	'**/{node_modules,.git,bin,obj,dist,out,.vs}/**';

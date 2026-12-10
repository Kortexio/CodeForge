/**
 * Workspace stack detection from marker files only (never from commands the model ran).
 * Pure Node `fs` so the headless bench sees the same result as the IDE.
 */

import * as fs from 'fs/promises';
import * as path from 'path';

export interface StackMarker {
	/** Matches a file name (not a path). */
	test: RegExp;
	hint: string;
	stack: string;
}

export const STACK_MARKERS: readonly StackMarker[] = [
	{ test: /^package\.json$/i, hint: 'Node (package.json)', stack: 'node' },
	{ test: /\.csproj$/i, hint: '.NET project', stack: 'dotnet' },
	{ test: /\.(sln|slnx)$/i, hint: '.NET solution', stack: 'dotnet' },
	{ test: /^Cargo\.toml$/i, hint: 'Rust (Cargo.toml)', stack: 'rust' },
	{ test: /^pyproject\.toml$/i, hint: 'Python (pyproject.toml)', stack: 'python' },
	{ test: /^requirements\.txt$/i, hint: 'Python (requirements.txt)', stack: 'python' },
	{ test: /^go\.mod$/i, hint: 'Go (go.mod)', stack: 'go' },
	{ test: /^pom\.xml$/i, hint: 'Java (Maven pom.xml)', stack: 'java' },
	{ test: /^build\.gradle(\.kts)?$/i, hint: 'JVM (Gradle)', stack: 'java' },
	{ test: /^Gemfile$/i, hint: 'Ruby (Gemfile)', stack: 'ruby' },
	{ test: /^composer\.json$/i, hint: 'PHP (composer.json)', stack: 'php' },
];

const SKIP_DIRS = new Set([
	'node_modules',
	'bin',
	'obj',
	'.git',
	'dist',
	'out',
	'build',
	'target',
	'.venv',
	'venv',
	'__pycache__',
	'.CodeForge',
	'.vscode',
	'coverage',
]);

export interface WorkspaceStacks {
	stacks: Set<string>;
	/** One line per marker found: `<hint>: <relative path>`. */
	hints: string[];
	/** Directories (relative, `/`-separated, `.` for the root) that hold a marker file. */
	projectDirs: string[];
}

/** True when the workspace has a build/test marker (package.json, csproj, Cargo.toml, …). */
export async function workspaceHasBuildMarkers(workspaceRoot: string | undefined): Promise<boolean> {
	const found = await detectWorkspaceStacks(workspaceRoot);
	return found.stacks.size > 0;
}

export function markerForFile(fileName: string): StackMarker | undefined {
	return STACK_MARKERS.find(m => m.test.test(fileName));
}

/** Breadth-first scan of the workspace for marker files, up to `maxDepth` levels below the root. */
export async function detectWorkspaceStacks(
	workspaceRoot: string | undefined,
	opts: { maxDepth?: number; maxHints?: number } = {}
): Promise<WorkspaceStacks> {
	const result: WorkspaceStacks = { stacks: new Set(), hints: [], projectDirs: [] };
	if (!workspaceRoot) return result;
	const maxDepth = opts.maxDepth ?? 3;
	const maxHints = opts.maxHints ?? 12;
	let frontier: Array<{ abs: string; rel: string }> = [{ abs: workspaceRoot, rel: '' }];
	for (let depth = 0; depth <= maxDepth && frontier.length; depth++) {
		const next: Array<{ abs: string; rel: string }> = [];
		for (const dir of frontier) {
			let entries: import('fs').Dirent[];
			try {
				entries = await fs.readdir(dir.abs, { withFileTypes: true });
			} catch {
				continue;
			}
			let dirHasMarker = false;
			for (const e of entries) {
				const rel = dir.rel ? `${dir.rel}/${e.name}` : e.name;
				if (e.isDirectory()) {
					if (!SKIP_DIRS.has(e.name) && !e.name.startsWith('.')) {
						next.push({ abs: path.join(dir.abs, e.name), rel });
					}
					continue;
				}
				const marker = markerForFile(e.name);
				if (!marker) continue;
				result.stacks.add(marker.stack);
				dirHasMarker = true;
				if (result.hints.length < maxHints) result.hints.push(`${marker.hint}: ${rel}`);
			}
			if (dirHasMarker) result.projectDirs.push(dir.rel || '.');
		}
		frontier = next;
	}
	return result;
}

/** Tools that only make sense for one stack, keyed by tool name. */
const STACK_TOOLS: Record<string, string> = { dotnet: 'dotnet' };

/** Drop stack-specific tools whose stack has no marker in the workspace. */
export function filterToolsForStacks(names: string[], stacks: ReadonlySet<string>): string[] {
	return names.filter(n => {
		const stack = STACK_TOOLS[n];
		return !stack || stacks.has(stack);
	});
}

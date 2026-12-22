/**
 * Local Projects coordinator: confirmed threads, worktrees, harness file copy, merge.
 */

import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { detectOracle, nodeOracleFs } from '../agent/oracle';
import { copyHarnessFiles } from '../worker/copyHarnessFiles';
import { homeRoot, workspaceHash } from '../storage/paths';

export interface ProjectThread {
	id: string;
	title: string;
	folder: string;
	status: 'proposed' | 'confirmed' | 'running' | 'completed' | 'failed' | 'conflict';
	report?: string;
}

export interface ProjectPlan {
	id: string;
	objective: string;
	workspace: string;
	confirmed: boolean;
	threads: ProjectThread[];
}

export function projectsDir(workspace: string): string {
	return path.join(homeRoot(), 'projects', workspaceHash(workspace), 'coordinator');
}

export function writeProjectPlan(plan: ProjectPlan): void {
	const dir = projectsDir(plan.workspace);
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(path.join(dir, `${plan.id}.json`), `${JSON.stringify(plan, null, 2)}\n`, 'utf8');
}

export function readProjectPlan(workspace: string, id: string): ProjectPlan | undefined {
	try {
		return JSON.parse(fs.readFileSync(path.join(projectsDir(workspace), `${id}.json`), 'utf8')) as ProjectPlan;
	} catch {
		return undefined;
	}
}

export function proposeThreads(objective: string, titles: string[]): ProjectThread[] {
	return titles
		.map(title => title.trim())
		.filter(Boolean)
		.map((title, index) => ({
			id: `t${index + 1}`,
			title,
			folder: '',
			status: 'proposed' as const,
		}));
}

export function confirmPlan(plan: ProjectPlan): ProjectPlan {
	return {
		...plan,
		confirmed: true,
		threads: plan.threads.map(thread => ({ ...thread, status: 'confirmed' })),
	};
}

export function createThreadWorktree(workspace: string, threadId: string): string {
	const folder = path.join(projectsDir(workspace), 'worktrees', threadId);
	fs.mkdirSync(path.dirname(folder), { recursive: true });
	if (fs.existsSync(folder)) {
		copyHarnessFiles(workspace, folder);
		return folder;
	}
	if (fs.existsSync(path.join(workspace, '.git'))) {
		const added = spawnSync('git', ['worktree', 'add', '--detach', folder, 'HEAD'], {
			cwd: workspace,
			encoding: 'utf8',
			windowsHide: true,
		});
		if (added.status !== 0) {
			throw new Error((added.stderr || added.stdout || 'git worktree add failed').trim());
		}
	} else {
		fs.cpSync(workspace, folder, { recursive: true });
	}
	copyHarnessFiles(workspace, folder);
	return folder;
}

export interface MergeConflict {
	path: string;
	threads: string[];
}

interface ThreadChange {
	rel: string;
	kind: 'write' | 'delete';
	body?: string;
}

export function mergeThreadDiffs(
	workspace: string,
	threads: Array<{ id: string; folder: string }>
): { merged: string[]; conflicts: MergeConflict[] } {
	const owners = new Map<string, string[]>();
	const changes = new Map<string, ThreadChange>();
	for (const thread of threads) {
		for (const change of listThreadChanges(thread.folder, workspace)) {
			const list = owners.get(change.rel) ?? [];
			list.push(thread.id);
			owners.set(change.rel, list);
			changes.set(`${thread.id}:${change.rel}`, change);
		}
	}
	const merged: string[] = [];
	const conflicts: MergeConflict[] = [];
	for (const [rel, threadIds] of owners) {
		if (threadIds.length > 1) {
			conflicts.push({ path: rel, threads: threadIds });
			continue;
		}
		const change = changes.get(`${threadIds[0]}:${rel}`);
		if (!change) continue;
		const dest = path.join(workspace, rel);
		if (change.kind === 'delete') {
			fs.rmSync(dest, { force: true });
		} else if (change.body !== undefined) {
			fs.mkdirSync(path.dirname(dest), { recursive: true });
			fs.writeFileSync(dest, change.body, 'utf8');
		}
		merged.push(rel);
	}
	return { merged, conflicts };
}

export function runWorkspaceOracle(workspace: string): { ok: boolean; log: string } {
	const oracle = detectOracle(workspace, nodeOracleFs);
	if (!oracle) {
		return { ok: false, log: 'NotRun: no oracle.json on the integrated tree' };
	}
	if (oracle.none) {
		return { ok: true, log: `oracle none: ${oracle.none}` };
	}
	let log = '';
	for (const command of oracle.commands) {
		const ran = spawnSync(command, {
			cwd: workspace,
			shell: true,
			encoding: 'utf8',
			windowsHide: true,
		});
		log += `$ ${command}\n${ran.stdout ?? ''}${ran.stderr ?? ''}\n`;
		if (ran.status !== 0) {
			return { ok: false, log };
		}
	}
	return { ok: true, log };
}

export async function startConfirmedThreads(
	plan: ProjectPlan,
	cap: number,
	runThread: (thread: ProjectThread, plan: ProjectPlan) => Promise<{ ok: boolean; report: string }>
): Promise<ProjectPlan> {
	const limit = Math.max(1, Math.floor(cap) || 1);
	const next: ProjectPlan = {
		...plan,
		confirmed: true,
		threads: plan.threads.map(thread => ({ ...thread })),
	};
	for (const thread of next.threads) {
		if (!thread.folder) {
			thread.folder = createThreadWorktree(next.workspace, `${next.id}-${thread.id}`);
		}
		thread.status = 'confirmed';
	}
	writeProjectPlan(next);
	let index = 0;
	const workers = Array.from({ length: Math.min(limit, next.threads.length) }, async () => {
		while (index < next.threads.length) {
			const current = index;
			index += 1;
			const thread = next.threads[current];
			thread.status = 'running';
			writeProjectPlan(next);
			try {
				const result = await runThread(thread, next);
				thread.report = result.report;
				thread.status = result.ok ? 'completed' : 'failed';
			} catch (err) {
				thread.report = err instanceof Error ? err.message : String(err);
				thread.status = 'failed';
			}
			writeProjectPlan(next);
		}
	});
	await Promise.all(workers);
	return next;
}

export function finishConfirmedPlan(plan: ProjectPlan): {
	plan: ProjectPlan;
	merged: string[];
	conflicts: MergeConflict[];
	oracle: { ok: boolean; log: string };
} {
	const ready = plan.threads.filter(thread => thread.folder && thread.status === 'completed');
	const merge = mergeThreadDiffs(
		plan.workspace,
		ready.map(thread => ({ id: thread.id, folder: thread.folder }))
	);
	for (const thread of plan.threads) {
		if (merge.conflicts.some(conflict => conflict.threads.includes(thread.id))) {
			thread.status = 'conflict';
		}
	}
	const oracle = runWorkspaceOracle(plan.workspace);
	writeProjectPlan(plan);
	return { plan, merged: merge.merged, conflicts: merge.conflicts, oracle };
}

function listThreadChanges(threadFolder: string, workspace: string): ThreadChange[] {
	const out: ThreadChange[] = [];
	const seen = new Set<string>();
	const walkThread = (dir: string): void => {
		let entries: fs.Dirent[];
		try {
			entries = fs.readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === '.CodeForge') continue;
			const abs = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				walkThread(abs);
				continue;
			}
			const rel = path.relative(threadFolder, abs).replace(/\\/g, '/');
			seen.add(rel);
			const source = path.join(workspace, rel);
			const next = fs.readFileSync(abs, 'utf8');
			const prev = fs.existsSync(source) ? fs.readFileSync(source, 'utf8') : undefined;
			if (prev !== next) out.push({ rel, kind: 'write', body: next });
		}
	};
	const walkWorkspace = (dir: string): void => {
		let entries: fs.Dirent[];
		try {
			entries = fs.readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === '.CodeForge') continue;
			const abs = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				walkWorkspace(abs);
				continue;
			}
			const rel = path.relative(workspace, abs).replace(/\\/g, '/');
			if (!seen.has(rel) && !fs.existsSync(path.join(threadFolder, rel))) {
				out.push({ rel, kind: 'delete' });
			}
		}
	};
	walkThread(threadFolder);
	walkWorkspace(workspace);
	return out;
}

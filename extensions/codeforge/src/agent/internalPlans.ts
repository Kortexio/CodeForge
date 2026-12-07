/**
 * Internal model-only plans under `{workspace}/.CodeForge/plans/`.
 * Not shown in the chat UI — harness injects the current item into context.
 */

import * as fs from 'fs/promises';
import * as path from 'path';
import { createHash, randomUUID } from 'crypto';
import { clearPlanRecord, savePlanRecord } from './workRecords';
import { recordPlanLink, stateDbEnabled } from '../storage/stateDb';

export const PLANS_DIR_REL = '.CodeForge/plans';
export const CURRENT_POINTER = 'current.json';

export type InternalPlanItemStatus = 'pending' | 'done' | 'skipped';

export interface InternalPlanItem {
	id: string;
	title: string;
	status: InternalPlanItemStatus;
	paths?: string[];
}

export interface InternalPlan {
	version: 1;
	id: string;
	task: string;
	/** Hash of the original task text (first 500 chars, normalized). */
	taskHash: string;
	/** Session that created / owns this plan. */
	sessionId?: string;
	createdAt: string;
	updatedAt: string;
	items: InternalPlanItem[];
	/** Full plan text as the model wrote it (checklist plus anything around it). */
	body?: string;
}

/** Heuristic: user asked for a full project / many files in one go. */
export function looksLikeScaffoldTask(task: string): boolean {
	const t = String(task || '');
	if (t.length < 80) return false;
	return (
		/\b(projeto completo|complete project|scaffold|gera(r)? um projeto|generate (a |the )?project|all files|todos os ficheiros|estrutura de pastas|folder structure)\b/i.test(
			t
		) ||
		(/\b(package\.json|tsconfig|vite\.config)\b/i.test(t) &&
			/\b(completo|complete|full|inteiro|from scratch|do zero)\b/i.test(t))
	);
}

export function hashTask(task: string): string {
	const normalized = String(task || '')
		.trim()
		.slice(0, 500)
		.toLowerCase()
		.replace(/\s+/g, ' ');
	return createHash('sha256').update(normalized).digest('hex').slice(0, 16);
}

export function plansDir(workspaceRoot: string): string {
	return path.join(workspaceRoot, '.CodeForge', 'plans');
}

async function ensurePlansDir(workspaceRoot: string): Promise<string> {
	const dir = plansDir(workspaceRoot);
	await fs.mkdir(dir, { recursive: true });
	await fs.mkdir(path.join(dir, 'archive'), { recursive: true });
	const gitignore = path.join(dir, '.gitignore');
	try {
		await fs.access(gitignore);
	} catch {
		await fs.writeFile(gitignore, '*\n!.gitignore\n', 'utf8');
	}
	return dir;
}

const PLAN_STATUSES = new Set(['pending', 'done', 'skipped']);

function unquoteYaml(value: string): string {
	const text = value.trim();
	if (text.startsWith('"') && text.endsWith('"')) {
		try {
			return JSON.parse(text) as string;
		} catch {
			return text.slice(1, -1);
		}
	}
	return text;
}

/** Read todo statuses from a `.plan.md` this repo wrote. */
export function parsePlanTodos(text: string): Array<{ id: string; content: string; status: string }> | undefined {
	if (!text.startsWith('---\n')) return undefined;
	const todosAt = text.indexOf('\ntodos:\n');
	const end = text.indexOf('\n---\n', 4);
	if (todosAt < 0 || end < 0 || todosAt > end) return undefined;
	const todos: Array<{ id: string; content: string; status: string }> = [];
	let current: { id?: string; content?: string; status?: string } | undefined;
	const flush = () => {
		if (current?.id && current.content && current.status && PLAN_STATUSES.has(current.status)) {
			todos.push({ id: current.id, content: current.content, status: current.status });
		}
	};
	for (const line of text.slice(todosAt + '\ntodos:\n'.length, end).split(/\r?\n/)) {
		const id = /^ {2}- id: (.*)$/.exec(line);
		if (id) {
			flush();
			current = { id: unquoteYaml(id[1]) };
			continue;
		}
		const content = /^ {4}content: (.*)$/.exec(line);
		if (content && current) {
			current.content = unquoteYaml(content[1]);
			continue;
		}
		const status = /^ {4}status: (pending|done|skipped)$/.exec(line);
		if (status && current) current.status = status[1];
	}
	flush();
	return todos.length ? todos : undefined;
}

async function applyPlanMarkdownEdits(workspaceRoot: string, plan: InternalPlan): Promise<InternalPlan> {
	const mdPath = path.join(plansDir(workspaceRoot), `${plan.id}.plan.md`);
	const jsonPath = path.join(plansDir(workspaceRoot), `${plan.id}.json`);
	let mdTime = 0;
	let jsonTime = 0;
	try {
		mdTime = (await fs.stat(mdPath)).mtimeMs;
		jsonTime = (await fs.stat(jsonPath)).mtimeMs;
	} catch {
		return plan;
	}
	if (mdTime <= jsonTime) return plan;
	let text = '';
	try {
		text = await fs.readFile(mdPath, 'utf8');
	} catch {
		return plan;
	}
	const todos = parsePlanTodos(text);
	if (!todos) return plan;
	let changed = false;
	for (const item of plan.items) {
		const todo = todos.find(row => row.id === item.id);
		if (!todo || todo.status === item.status) continue;
		item.status = todo.status as InternalPlanItemStatus;
		changed = true;
	}
	if (changed) await writeInternalPlan(workspaceRoot, plan);
	return plan;
}

export async function readCurrentPlan(workspaceRoot: string): Promise<InternalPlan | undefined> {
	try {
		const dir = plansDir(workspaceRoot);
		const pointerRaw = await fs.readFile(path.join(dir, CURRENT_POINTER), 'utf8');
		const pointer = JSON.parse(pointerRaw) as { id?: string };
		if (!pointer.id) return undefined;
		const raw = await fs.readFile(path.join(dir, `${pointer.id}.json`), 'utf8');
		const plan = JSON.parse(raw) as InternalPlan;
		if (!plan.taskHash && plan.task) plan.taskHash = hashTask(plan.task);
		return await applyPlanMarkdownEdits(workspaceRoot, plan);
	} catch {
		return undefined;
	}
}

export async function writeInternalPlan(
	workspaceRoot: string,
	plan: InternalPlan
): Promise<void> {
	const dir = await ensurePlansDir(workspaceRoot);
	const next: InternalPlan = {
		...plan,
		taskHash: plan.taskHash || hashTask(plan.task),
		updatedAt: new Date().toISOString(),
	};
	let existed = false;
	try {
		await fs.access(path.join(dir, `${next.id}.json`));
		existed = true;
	} catch {
		existed = false;
	}
	await fs.writeFile(path.join(dir, `${next.id}.json`), JSON.stringify(next, null, 2), 'utf8');
	await fs.writeFile(
		path.join(dir, CURRENT_POINTER),
		JSON.stringify({ id: next.id }, null, 2),
		'utf8'
	);
	await savePlanRecord(workspaceRoot, next);
	if (stateDbEnabled() && next.sessionId) {
		try {
			recordPlanLink(next.id, next.sessionId, existed ? 'edited' : 'created');
		} catch {
			/* the plan file is the source the model reads */
		}
	}
}

/** Move current plan to archive/ and clear the pointer. */
export async function archiveCurrentPlan(workspaceRoot: string): Promise<void> {
	try {
		const dir = await ensurePlansDir(workspaceRoot);
		const pointerPath = path.join(dir, CURRENT_POINTER);
		const pointerRaw = await fs.readFile(pointerPath, 'utf8');
		const pointer = JSON.parse(pointerRaw) as { id?: string };
		if (!pointer.id) {
			await fs.writeFile(pointerPath, JSON.stringify({ id: null }, null, 2), 'utf8');
			await clearPlanRecord(workspaceRoot);
			return;
		}
		const src = path.join(dir, `${pointer.id}.json`);
		let owner = '';
		try {
			const raw = JSON.parse(await fs.readFile(src, 'utf8')) as { sessionId?: string };
			owner = raw.sessionId || '';
		} catch {
			owner = '';
		}
		if (stateDbEnabled() && owner) {
			try { recordPlanLink(pointer.id, owner, 'referenced'); } catch { /* link is optional */ }
		}
		const dest = path.join(dir, 'archive', `${pointer.id}.json`);
		try {
			await fs.rename(src, dest);
		} catch {
			try {
				const raw = await fs.readFile(src, 'utf8');
				await fs.writeFile(dest, raw, 'utf8');
				await fs.unlink(src);
			} catch {
				/* already gone */
			}
		}
		await fs.writeFile(pointerPath, JSON.stringify({ id: null }, null, 2), 'utf8');
		await clearPlanRecord(workspaceRoot);
	} catch {
		/* best-effort */
	}
}

export type PlanResolveOpts = {
	task: string;
	sessionId?: string | null;
};

function sameOwner(plan: InternalPlan, sessionId?: string | null): boolean {
	return !sessionId || !plan.sessionId || sessionId === plan.sessionId;
}

/**
 * The current plan while it has pending items and belongs to this session, whatever the
 * new message says. Finished plans and plans of another session are archived.
 */
export async function resolveCurrentPlan(
	workspaceRoot: string,
	opts: PlanResolveOpts
): Promise<InternalPlan | undefined> {
	const plan = await readCurrentPlan(workspaceRoot);
	if (!plan) return undefined;
	if (!sameOwner(plan, opts.sessionId) || !plan.items.some(i => i.status === 'pending')) {
		await archiveCurrentPlan(workspaceRoot);
		return undefined;
	}
	return plan;
}

const MAX_PLAN_ITEMS = 100;
const MAX_ITEM_TITLE = 500;

function toItems(items: Array<{ title: string; paths?: string[]; status?: InternalPlanItemStatus }>): InternalPlanItem[] {
	return items.slice(0, MAX_PLAN_ITEMS).map((item, i) => ({
		id: String(i + 1),
		title: item.title.slice(0, MAX_ITEM_TITLE),
		status: item.status ?? 'pending',
		paths: item.paths?.map(p => p.replace(/\\/g, '/')).filter(Boolean),
	}));
}

/** `- [ ] title`, `- [x] title`, `- [-] title` (or `1. [ ] title`) lines of a checklist. */
export function parsePlanChecklist(content: string): Array<{ title: string; status: InternalPlanItemStatus }> {
	const out: Array<{ title: string; status: InternalPlanItemStatus }> = [];
	for (const line of String(content || '').split(/\r?\n/)) {
		const m = /^\s*(?:[-*]|\d+[.)])\s+\[([ xX-])\]\s+(.+)$/.exec(line);
		if (!m) continue;
		const box = m[1].toLowerCase();
		out.push({ title: m[2].trim(), status: box === 'x' ? 'done' : box === '-' ? 'skipped' : 'pending' });
	}
	return out;
}

/**
 * Save the task plan written by the model. The current plan of the same session is updated
 * in place (same id, same file); otherwise the old plan is archived and a new one starts.
 */
export async function upsertTaskPlan(
	workspaceRoot: string,
	opts: { task: string; sessionId?: string | null; content: string }
): Promise<{ plan: InternalPlan; updated: boolean }> {
	const checklist = parsePlanChecklist(opts.content);
	const items = checklist.length ? checklist : [{ title: opts.task || 'Plan', status: 'pending' as const }];
	const current = await readCurrentPlan(workspaceRoot);
	if (current && sameOwner(current, opts.sessionId)) {
		const plan: InternalPlan = {
			...current,
			task: opts.task.slice(0, 500) || current.task,
			body: opts.content,
			items: toItems(items),
		};
		await writeInternalPlan(workspaceRoot, plan);
		return { plan, updated: true };
	}
	if (current) await archiveCurrentPlan(workspaceRoot);
	const plan = await createInternalPlan(workspaceRoot, {
		task: opts.task,
		sessionId: opts.sessionId,
		items,
		body: opts.content,
	});
	return { plan, updated: false };
}

/** Create a plan from model-generated or harness items (no hard-coded stack seed). */
export async function createInternalPlan(
	workspaceRoot: string,
	opts: {
		task: string;
		sessionId?: string | null;
		items: Array<{ title: string; paths?: string[]; status?: InternalPlanItemStatus }>;
		body?: string;
	}
): Promise<InternalPlan> {
	const items = toItems(opts.items);
	if (!items.length) {
		items.push({ id: '1', title: 'Implement the requested scaffold', status: 'pending' });
	}
	const plan: InternalPlan = {
		version: 1,
		id: randomUUID().slice(0, 8),
		task: opts.task.slice(0, 500),
		taskHash: hashTask(opts.task),
		sessionId: opts.sessionId ?? undefined,
		createdAt: new Date().toISOString(),
		updatedAt: new Date().toISOString(),
		items,
		...(opts.body ? { body: opts.body } : {}),
	};
	await writeInternalPlan(workspaceRoot, plan);
	return plan;
}

/**
 * Ensure a scaffold plan exists for this task/session.
 * Does not inject a hard-coded TS/Vite path list — callers should generate items
 * via a no-tools LLM call when paths are needed. Falls back to title-only items.
 */
export async function ensureScaffoldPlan(
	workspaceRoot: string,
	task: string,
	sessionId?: string | null,
	items?: Array<{ title: string; paths?: string[] }>
): Promise<InternalPlan | undefined> {
	if (!looksLikeScaffoldTask(task) && !items?.length) return undefined;
	const existing = await resolveCurrentPlan(workspaceRoot, { task, sessionId });
	if (existing && existing.items.some(i => i.status === 'pending')) {
		return existing;
	}
	if (!looksLikeScaffoldTask(task) && !items?.length) return undefined;
	return createInternalPlan(workspaceRoot, {
		task,
		sessionId,
		items: items?.length
			? items
			: [
					{ title: 'Identify project layout and create core config/entry files' },
					{ title: 'Implement remaining modules' },
					{ title: 'Verify build / install deps' },
				],
	});
}

export function formatPlanForPrompt(plan: InternalPlan): string {
	const current = plan.items.find(i => i.status === 'pending') ?? plan.items[plan.items.length - 1];
	const box = (s: InternalPlanItemStatus) => (s === 'done' ? 'x' : s === 'skipped' ? '-' : ' ');
	const lines = [
		'### Internal build plan (model-only; do not narrate this file to the user)',
		`Plan id: ${plan.id}`,
		`Focus now: [${current?.id}] ${current?.title ?? '(done)'}`,
		current?.paths?.length ? `Preferred paths: ${current.paths.join(', ')}` : '',
		'Checklist:',
		...plan.items.map(i => `- [${box(i.status)}] ${i.title}${i.paths?.length ? ` (${i.paths.join(', ')})` : ''}`),
		'This plan is the authorization for every item on it. When the focused item is done, call wiki_write id=task-plan with this checklist and that item ticked `- [x]` (`- [-]` to skip it), then start the next item in the same turn. Do not ask the user to confirm between items.',
	];
	return lines.filter(Boolean).join('\n');
}

export function currentPlanItem(plan: InternalPlan): InternalPlanItem | undefined {
	return plan.items.find(i => i.status === 'pending');
}

function samePlanPath(filePath: string, target: string): boolean {
	const norm = filePath.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
	const t = target.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
	return norm === t || norm.endsWith('/' + t);
}

/** True when any item of the plan lists this path. */
export function planListsPath(plan: InternalPlan, filePath: string): boolean {
	return plan.items.some(i => i.paths?.some(t => samePlanPath(filePath, t)));
}

/** True when mutate path is allowed by the current item's path gate (or gate is off). */
export function pathAllowedByPlan(plan: InternalPlan | undefined, filePath: string): boolean {
	if (!plan) return true;
	const item = currentPlanItem(plan);
	if (!item?.paths?.length) return true;
	const norm = filePath.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
	if (norm.includes('.codeforge/plans')) return false;
	return item.paths.some(t => {
		const target = t.replace(/\\/g, '/').toLowerCase();
		return norm === target || norm.endsWith('/' + target) || norm.endsWith(target);
	});
}

/**
 * Mark the pending item done when all its listed paths were written. Items without paths
 * are marked by the model (wiki_write task-plan with `- [x]`), never by an unrelated write.
 * Returns the plan only when an item changed.
 */
export async function advancePlanAfterWrites(
	workspaceRoot: string,
	writtenPaths: Iterable<string>,
	opts?: PlanResolveOpts
): Promise<InternalPlan | undefined> {
	const plan = opts
		? await resolveCurrentPlan(workspaceRoot, opts)
		: await readCurrentPlan(workspaceRoot);
	if (!plan) return undefined;
	const pending = plan.items.find(i => i.status === 'pending');
	if (!pending) {
		await archiveCurrentPlan(workspaceRoot);
		return plan;
	}
	const written = new Set(
		[...writtenPaths].map(p => p.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase())
	);
	const targets = (pending.paths ?? []).map(p => p.replace(/\\/g, '/').toLowerCase());
	const hit =
		targets.length > 0 &&
		targets.every(t => [...written].some(w => w === t || w.endsWith('/' + t) || w.endsWith(t)));
	if (!hit) return undefined;
	pending.status = 'done';
	const owner = opts?.sessionId || plan.sessionId;
	if (stateDbEnabled() && owner) {
		try { recordPlanLink(plan.id, owner, 'built'); } catch { /* link is optional */ }
	}
	const stillPending = plan.items.some(i => i.status === 'pending');
	if (!stillPending) {
		await writeInternalPlan(workspaceRoot, plan);
		await archiveCurrentPlan(workspaceRoot);
		return plan;
	}
	await writeInternalPlan(workspaceRoot, plan);
	return plan;
}

/** Parse model JSON for scaffold items. Returns undefined on invalid shape. */
export function parseScaffoldPlanJson(raw: string): Array<{ title: string; paths?: string[] }> | undefined {
	const text = String(raw || '').trim();
	const start = text.indexOf('{');
	const end = text.lastIndexOf('}');
	if (start < 0 || end <= start) return undefined;
	try {
		const obj = JSON.parse(text.slice(start, end + 1)) as {
			items?: Array<{ title?: string; paths?: string[] }>;
		};
		if (!Array.isArray(obj.items) || !obj.items.length) return undefined;
		const items = obj.items
			.filter(i => typeof i?.title === 'string' && i.title.trim())
			.slice(0, 8)
			.map(i => ({
				title: String(i.title).trim(),
				paths: Array.isArray(i.paths)
					? i.paths.filter((p): p is string => typeof p === 'string' && !!p.trim())
					: undefined,
			}));
		return items.length ? items : undefined;
	} catch {
		return undefined;
	}
}

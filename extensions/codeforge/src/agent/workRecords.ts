/**
 * Durable workspace memory for the model: one markdown file per checkpoint
 * and a current plan file. The chat can hide the same text; the next turn
 * reads it back from `.CodeForge/memory/records/`.
 */

import { createHash } from 'crypto';
import * as fs from 'fs/promises';
import * as path from 'path';
import { looksLikeStructuredSummary } from './structuredCompaction';
import { ensureDir, projectMemoryDir } from '../storage/paths';

export const RECORDS_DIRNAME = 'records';
export const LATEST_RECORD = 'latest.md';
export const PLAN_RECORD = 'plan.md';
const KEEP_CHECKPOINTS = 30;
const PROMPT_BODY_CAP = 4500;

export function recordsDir(workspaceRoot: string): string {
	return path.join(projectMemoryDir(workspaceRoot), RECORDS_DIRNAME);
}

export function recordDigest(body: string): string {
	return createHash('sha256').update(body.trim()).digest('hex').slice(0, 16);
}

async function ensureRecordsGitignore(dir: string): Promise<void> {
	const gitignore = path.join(dir, '.gitignore');
	try {
		await fs.access(gitignore);
	} catch {
		await fs.writeFile(gitignore, '*\n!.gitignore\n', 'utf8');
	}
}

function slugFrom(body: string, task?: string): string {
	const objective = body.match(/## Objective\s*\n-\s*(.+)/)?.[1];
	const raw = (objective || task || 'record').slice(0, 48);
	const slug = raw
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-|-$/g, '');
	return slug || 'record';
}

function stamp(now = new Date()): string {
	return now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function frontmatter(fields: Record<string, string>): string {
	const lines = Object.entries(fields).map(([k, v]) => `${k}: ${v.replace(/\n/g, ' ')}`);
	return `---\n${lines.join('\n')}\n---\n\n`;
}

function readField(md: string, key: string): string {
	const m = md.match(new RegExp(`^${key}:\\s*(.+)$`, 'm'));
	return m?.[1]?.trim() ?? '';
}

async function listCheckpointFiles(dir: string): Promise<string[]> {
	try {
		const names = await fs.readdir(dir);
		return names.filter(n => /^\d{8}T.+\.md$/.test(n)).sort().reverse();
	} catch {
		return [];
	}
}

/**
 * Write a structured checkpoint. Identical body does not create another file.
 * Returns the dated path, or undefined when the body is not a checkpoint.
 */
export async function saveWorkRecord(
	workspaceRoot: string | undefined,
	input: { body: string; task?: string; sessionId?: string | null }
): Promise<string | undefined> {
	const body = String(input.body || '').trim();
	if (!workspaceRoot || !looksLikeStructuredSummary(body)) return undefined;
	try {
	const dir = await ensureDir(recordsDir(workspaceRoot));
	await ensureRecordsGitignore(dir);
	const digest = recordDigest(body);
	const latestPath = path.join(dir, LATEST_RECORD);
	try {
		const latest = await fs.readFile(latestPath, 'utf8');
		if (readField(latest, 'digest') === digest) {
			const source = readField(latest, 'source');
			return source ? path.join(dir, source) : latestPath;
		}
	} catch {
		/* first record */
	}
	const name = `${stamp()}-${digest.slice(0, 8)}-${slugFrom(body, input.task)}.md`;
	const savedAt = new Date().toISOString();
	const fields: Record<string, string> = {
		kind: 'checkpoint',
		updated: savedAt,
		digest,
		task: (input.task || '').slice(0, 200),
	};
	if (input.sessionId) fields.session = input.sessionId;
	const dated = frontmatter(fields) + body + '\n';
	await fs.writeFile(path.join(dir, name), dated, 'utf8');
	const latest = frontmatter({ ...fields, source: name }) + body + '\n';
	await fs.writeFile(latestPath, latest, 'utf8');
	const old = (await listCheckpointFiles(dir)).slice(KEEP_CHECKPOINTS);
	await Promise.all(old.map(n => fs.unlink(path.join(dir, n)).catch(() => undefined)));
	return path.join(dir, name);
	} catch {
		return undefined;
	}
}

export function renderPlanMarkdown(plan: {
	id: string;
	task: string;
	updatedAt: string;
	items: Array<{ id: string; title: string; status: string; paths?: string[] }>;
	body?: string;
}): string {
	const items = plan.items.map(item => {
		const box = item.status === 'done' ? 'x' : item.status === 'skipped' ? '-' : ' ';
		const paths = item.paths?.length ? ` — ${item.paths.join(', ')}` : '';
		return `- [${box}] ${item.id}. ${item.title}${paths}`;
	});
	return [
		'# Plan',
		'',
		`Id: ${plan.id}`,
		`Updated: ${plan.updatedAt}`,
		'',
		'## Task',
		plan.task.trim() || '(none)',
		'',
		'## Items',
		...items,
		'',
		...(plan.body?.trim() ? ['## Plan text', plan.body.trim(), ''] : []),
	].join('\n');
}

/** YAML plan the user can edit. Status values match InternalPlanItemStatus. */
export function renderPlanFile(plan: {
	id: string;
	task: string;
	updatedAt: string;
	items: Array<{ id: string; title: string; status: string; paths?: string[] }>;
	body?: string;
}): string {
	const name = JSON.stringify(plan.task.trim().slice(0, 80) || plan.id);
	const overview = JSON.stringify(plan.task.trim() || plan.id);
	const todos = plan.items
		.map(item => {
			const status = item.status === 'done' || item.status === 'skipped' ? item.status : 'pending';
			return [
				`  - id: ${JSON.stringify(item.id)}`,
				`    content: ${JSON.stringify(item.title)}`,
				`    status: ${status}`,
			].join('\n');
		})
		.join('\n');
	return `---\nname: ${name}\noverview: ${overview}\ntodos:\n${todos}\n---\n\n${renderPlanMarkdown(plan)}`;
}

/** Overwrite the current plan markdown. Dated copy keeps the history. */
export async function savePlanRecord(
	workspaceRoot: string | undefined,
	plan: {
		id: string;
		task: string;
		updatedAt: string;
		items: Array<{ id: string; title: string; status: string; paths?: string[] }>;
		body?: string;
	}
): Promise<void> {
	if (!workspaceRoot || !plan.items.length) return;
	try {
	const dir = await ensureDir(recordsDir(workspaceRoot));
	await ensureRecordsGitignore(dir);
	const body = renderPlanMarkdown(plan);
	const datedName = `plan-${plan.id}.md`;
	const wrapped =
		frontmatter({
			kind: 'plan',
			updated: plan.updatedAt,
			id: plan.id,
		}) + body;
	await fs.writeFile(path.join(dir, datedName), wrapped, 'utf8');
	await fs.writeFile(
		path.join(dir, PLAN_RECORD),
		frontmatter({ kind: 'plan', updated: plan.updatedAt, id: plan.id, source: datedName }) +
			`Pointer: .CodeForge/plans/${plan.id}.plan.md\n\n` +
			body,
		'utf8'
	);
	const planFile = path.join(workspaceRoot, '.CodeForge', 'plans', `${plan.id}.plan.md`);
	await fs.mkdir(path.dirname(planFile), { recursive: true });
	await fs.writeFile(planFile, renderPlanFile(plan), 'utf8');
	} catch {
		/* the JSON plan already landed; the markdown copy is best-effort */
	}
}

export async function clearPlanRecord(workspaceRoot: string | undefined): Promise<void> {
	if (!workspaceRoot) return;
	await fs.unlink(path.join(recordsDir(workspaceRoot), PLAN_RECORD)).catch(() => undefined);
}

function stripFrontmatter(md: string): string {
	if (!md.startsWith('---\n')) return md.trim();
	const end = md.indexOf('\n---\n', 4);
	if (end < 0) return md.trim();
	return md.slice(end + 5).trim();
}

export type WorkRecordsPromptOpts = {
	/** Hard cap for the whole block. Sections are dropped from the bottom. */
	maxChars?: number;
	/**
	 * Drop the latest checkpoint body when it is the same text already carried
	 * as the rolling summary. The file path stays so the model can re-read it.
	 */
	skipCheckpointDigest?: string;
	/** Chat that is running. Another chat's checkpoint is left out of the prompt. */
	sessionId?: string | null;
};

function sameSession(recorded: string, current?: string | null): boolean {
	return Boolean(current && recorded && recorded === current);
}

/** Prompt block for this chat's checkpoint. Empty for another chat. */
export async function formatWorkRecordsForPrompt(
	workspaceRoot: string | undefined,
	opts?: WorkRecordsPromptOpts
): Promise<string> {
	if (!workspaceRoot) return '';
	const dir = recordsDir(workspaceRoot);
	let latestRaw = '';
	try {
		latestRaw = await fs.readFile(path.join(dir, LATEST_RECORD), 'utf8');
	} catch {
		latestRaw = '';
	}
	const latest = latestRaw ? stripFrontmatter(latestRaw) : '';
	const digest = latestRaw ? readField(latestRaw, 'digest') : '';
	const ownsCheckpoint = sameSession(readField(latestRaw, 'session'), opts?.sessionId);
	// Another chat gets nothing. The user resumes that chat from history; rules stay in AGENTS.md.
	if (!latest || !ownsCheckpoint) return '';
	const skipCheckpoint = Boolean(
		opts?.skipCheckpointDigest && digest && digest === opts.skipCheckpointDigest
	);
	const lines = [
		'## Work records',
		'Checkpoint of this chat. The user message is the request.',
	];
	lines.push(
		'',
		'### Checkpoint for this session',
		`File: .CodeForge/memory/${RECORDS_DIRNAME}/${LATEST_RECORD}`
	);
	if (skipCheckpoint) {
		lines.push('Same text as the rolling summary. Read the file only if a detail is missing.');
	} else {
		lines.push(latest.length > PROMPT_BODY_CAP ? `${latest.slice(0, PROMPT_BODY_CAP)}\n…` : latest);
	}
	let text = lines.join('\n');
	const cap = opts?.maxChars;
	if (cap && cap > 0 && text.length > cap) {
		text = `${text.slice(0, Math.max(0, cap - 2))}\n…`;
	}
	return text;
}

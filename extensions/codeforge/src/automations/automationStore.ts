/**
 * Local CodeForge automations in ~/.CodeForge/automations/*.json
 */

import * as fs from 'fs';
import * as path from 'path';
import { automationsDir } from '../storage/paths';

export interface AutomationRecord {
	id: string;
	schedule: string;
	workspace: string;
	task: string;
	enabled: boolean;
	lastRunAt?: string;
}

const UNIT_MS: Record<string, number> = {
	s: 1000,
	m: 60_000,
	h: 3_600_000,
};

export function parseScheduleMs(schedule: string): number | undefined {
	const raw = schedule.trim().toLowerCase();
	const every = /^(?:every\s+)?(\d+)\s*([smh])$/.exec(raw);
	if (every) {
		const n = Number(every[1]);
		if (!Number.isFinite(n) || n <= 0) return undefined;
		return n * UNIT_MS[every[2]];
	}
	return undefined;
}

export function isAutomationDue(record: AutomationRecord, now = Date.now()): boolean {
	if (!record.enabled) return false;
	const interval = parseScheduleMs(record.schedule);
	if (!interval) return false;
	if (!record.lastRunAt) return true;
	const last = Date.parse(record.lastRunAt);
	if (!Number.isFinite(last)) return true;
	return now - last >= interval;
}

export function listAutomations(dir = automationsDir()): AutomationRecord[] {
	if (!fs.existsSync(dir)) return [];
	const out: AutomationRecord[] = [];
	for (const name of fs.readdirSync(dir)) {
		if (!name.endsWith('.json')) continue;
		try {
			const raw = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as Partial<AutomationRecord>;
			const id = String(raw.id ?? name.replace(/\.json$/, '')).trim();
			const schedule = String(raw.schedule ?? '').trim();
			const workspace = String(raw.workspace ?? '').trim();
			const task = String(raw.task ?? '').trim();
			if (!id || !schedule || !workspace || !task) continue;
			out.push({
				id,
				schedule,
				workspace,
				task,
				enabled: raw.enabled !== false,
				lastRunAt: raw.lastRunAt ? String(raw.lastRunAt) : undefined,
			});
		} catch {
			/* skip broken files */
		}
	}
	return out;
}

export function writeAutomation(record: AutomationRecord, dir = automationsDir()): string {
	fs.mkdirSync(dir, { recursive: true });
	const file = path.join(dir, `${record.id}.json`);
	fs.writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
	return file;
}

export function markAutomationRun(id: string, at = new Date().toISOString(), dir = automationsDir()): void {
	const current = listAutomations(dir).find(a => a.id === id);
	if (!current) return;
	writeAutomation({ ...current, lastRunAt: at }, dir);
}

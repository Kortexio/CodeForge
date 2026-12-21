/**
 * Persist Settings edits for skills and rules loaded from disk.
 * Writes the source file. A disabled item stays on disk with enabled: false.
 */

import * as fs from 'fs/promises';
import { parseFrontmatter } from './skillsRulesLoader';

export interface DiskSkillPatch {
	title: string;
	description: string;
	triggers: string[];
	content: string;
	enabled: boolean;
}

export interface DiskRulePatch {
	title: string;
	description: string;
	alwaysApply: boolean;
	globs: string[];
	content: string;
	enabled: boolean;
}

function yamlScalar(value: string): string {
	if (value === '') return '""';
	if (/[:#\n"'\\]|^\s|\s$/.test(value) || value === 'true' || value === 'false') {
		return JSON.stringify(value);
	}
	return value;
}

function renderMeta(meta: Record<string, unknown>): string {
	const lines: string[] = [];
	for (const [key, value] of Object.entries(meta)) {
		if (value === undefined) continue;
		if (Array.isArray(value)) {
			lines.push(`${key}:`);
			for (const item of value) {
				lines.push(`  - ${yamlScalar(String(item))}`);
			}
			continue;
		}
		if (typeof value === 'boolean') {
			lines.push(`${key}: ${value ? 'true' : 'false'}`);
			continue;
		}
		lines.push(`${key}: ${yamlScalar(String(value))}`);
	}
	return lines.join('\n');
}

function titleKey(meta: Record<string, unknown>): 'name' | 'title' {
	if (typeof meta.title === 'string' && typeof meta.name !== 'string') return 'title';
	return 'name';
}

export async function writeDiskSkill(filePath: string, patch: DiskSkillPatch): Promise<void> {
	const raw = await fs.readFile(filePath, 'utf8');
	const parsed = parseFrontmatter(raw);
	const meta = { ...parsed.meta };
	meta[titleKey(meta)] = patch.title;
	meta.description = patch.description;
	meta.triggers = patch.triggers;
	meta.enabled = patch.enabled;
	const body = patch.content.replace(/\s+$/, '');
	await fs.writeFile(filePath, `---\n${renderMeta(meta)}\n---\n\n${body}\n`, 'utf8');
}

export async function writeDiskRule(filePath: string, patch: DiskRulePatch): Promise<void> {
	const raw = await fs.readFile(filePath, 'utf8');
	const parsed = parseFrontmatter(raw);
	const meta = { ...parsed.meta };
	meta[titleKey(meta)] = patch.title;
	meta.description = patch.description;
	meta.alwaysApply = patch.alwaysApply;
	if (patch.globs.length) {
		meta.globs = patch.globs;
	} else {
		delete meta.globs;
		delete meta.paths;
	}
	meta.enabled = patch.enabled;
	const body = patch.content.replace(/\s+$/, '');
	await fs.writeFile(filePath, `---\n${renderMeta(meta)}\n---\n\n${body}\n`, 'utf8');
}

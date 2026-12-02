/**
 * Local notepad memories under {workspace}/.CodeForge/memory/notepad.json.
 * Injected via @note mentions — no cloud sync.
 */

import * as fs from 'fs/promises';
import * as path from 'path';
import { ensureDir, projectMemoryDir } from '../storage/paths';

export type NotepadNote = {
	id: string;
	title: string;
	body: string;
	updatedAt: string;
};

type NotepadFile = { notes: NotepadNote[] };

function filePath(workspaceFolder?: string): string {
	return path.join(projectMemoryDir(workspaceFolder), 'notepad.json');
}

async function loadRaw(workspaceFolder?: string): Promise<NotepadFile> {
	try {
		const raw = await fs.readFile(filePath(workspaceFolder), 'utf8');
		const data = JSON.parse(raw) as NotepadFile;
		return { notes: Array.isArray(data.notes) ? data.notes : [] };
	} catch {
		return { notes: [] };
	}
}

async function saveRaw(data: NotepadFile, workspaceFolder?: string): Promise<void> {
	await ensureDir(projectMemoryDir(workspaceFolder));
	await fs.writeFile(filePath(workspaceFolder), JSON.stringify(data, null, 2), 'utf8');
}

export async function listNotes(workspaceFolder?: string): Promise<NotepadNote[]> {
	const data = await loadRaw(workspaceFolder);
	return [...data.notes].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function getNote(
	idOrTitle: string,
	workspaceFolder?: string
): Promise<NotepadNote | undefined> {
	const notes = await listNotes(workspaceFolder);
	const key = idOrTitle.trim().toLowerCase();
	return notes.find(
		n => n.id === idOrTitle || n.title.toLowerCase() === key || slugify(n.title) === key
	);
}

export async function upsertNote(
	input: { id?: string; title: string; body: string },
	workspaceFolder?: string
): Promise<NotepadNote> {
	const data = await loadRaw(workspaceFolder);
	const title = input.title.trim() || 'Untitled';
	const now = new Date().toISOString();
	const existingIdx = input.id
		? data.notes.findIndex(n => n.id === input.id)
		: data.notes.findIndex(n => n.title.toLowerCase() === title.toLowerCase());
	if (existingIdx >= 0) {
		const prev = data.notes[existingIdx];
		const next: NotepadNote = {
			...prev,
			title,
			body: input.body,
			updatedAt: now,
		};
		data.notes[existingIdx] = next;
		await saveRaw(data, workspaceFolder);
		return next;
	}
	const note: NotepadNote = {
		id: `note-${Date.now().toString(36)}`,
		title,
		body: input.body,
		updatedAt: now,
	};
	data.notes.push(note);
	await saveRaw(data, workspaceFolder);
	return note;
}

export async function deleteNote(id: string, workspaceFolder?: string): Promise<boolean> {
	const data = await loadRaw(workspaceFolder);
	const before = data.notes.length;
	data.notes = data.notes.filter(n => n.id !== id);
	if (data.notes.length === before) return false;
	await saveRaw(data, workspaceFolder);
	return true;
}

/** Pure: format note body for agent context. */
export function formatNoteForContext(note: NotepadNote): string {
	return `[Notepad: ${note.title}]\n${note.body}`.trim();
}

export function slugify(title: string): string {
	return String(title || '')
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-|-$/g, '');
}

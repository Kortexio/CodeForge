import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import {
	formatNoteForContext,
	getNote,
	listNotes,
	slugify,
	upsertNote,
} from '../../extensions/codeforge/src/memory/notepad';

describe('local notepad', () => {
	let root: string;

	beforeEach(async () => {
		root = await fs.mkdtemp(path.join(os.tmpdir(), 'cf-notepad-'));
	});

	afterEach(async () => {
		await fs.rm(root, { recursive: true, force: true });
	});

	it('persists notes under workspace memory and loads by title', async () => {
		const note = await upsertNote(
			{ title: 'API conventions', body: 'Prefer REST verbs.' },
			root
		);
		expect(note.id).toMatch(/^note-/);
		const listed = await listNotes(root);
		expect(listed.some(n => n.title === 'API conventions')).toBe(true);
		const found = await getNote('API conventions', root);
		expect(found?.body).toBe('Prefer REST verbs.');
		expect(formatNoteForContext(found!)).toContain('Prefer REST verbs.');
		expect(slugify('API conventions')).toBe('api-conventions');
	});

	it('does not invent notes when the file is missing', async () => {
		const listed = await listNotes(root);
		expect(listed).toEqual([]);
		expect(await getNote('missing', root)).toBeUndefined();
	});
});

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createHash } from 'crypto';
import { EditJournal } from '../../extensions/codeforge/src/agent/editJournal';
import { closeStateDbForTests, loadAllSessions, readBlob } from '../../extensions/codeforge/src/storage/stateDb';

describe('file checkpoints', () => {
	const prev = process.env.CODEFORGE_HOME;
	let home = '';
	let dir = '';

	beforeEach(() => {
		home = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-ckpt-'));
		process.env.CODEFORGE_HOME = home;
		closeStateDbForTests();
		dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-ckpt-ws-'));
		loadAllSessions();
	});

	afterEach(() => {
		closeStateDbForTests();
		if (prev === undefined) delete process.env.CODEFORGE_HOME;
		else process.env.CODEFORGE_HOME = prev;
		fs.rmSync(home, { recursive: true, force: true });
		fs.rmSync(dir, { recursive: true, force: true });
	});

	it('restores the original after a new journal hydrates the session', async () => {
		const file = path.join(dir, 'note.txt').replace(/\\/g, '/');
		fs.writeFileSync(file, 'original', 'utf8');
		const files = new Map<string, string>([[file, 'original']]);
		const ops = {
			readRaw: async (p: string) => files.get(p.replace(/\\/g, '/')),
			write: async (p: string, c: string) => {
				files.set(p.replace(/\\/g, '/'), c);
			},
			delete: async (p: string) => {
				files.delete(p.replace(/\\/g, '/'));
			},
		};
		const first = new EditJournal();
		first.setContext('sess-ckpt', 1);
		await first.recordBeforeWrite(file, ops.readRaw);
		files.set(file, 'agent wrote this');
		first.rememberWritten(file, 'agent wrote this');

		const second = new EditJournal();
		second.hydrate('sess-ckpt');
		expect(second.getOriginal(file)).toBe('original');
		files.set(file, 'user changed it');
		expect(await second.divergedPaths(ops.readRaw)).toEqual([file]);
		const restored = await second.revertTurns(1, ops);
		expect(restored).toBe(1);
		expect(files.get(file)).toBe('original');
		const hash = createHash('sha256').update('original').digest('hex');
		expect(readBlob(hash)).toBeUndefined();
	});
});

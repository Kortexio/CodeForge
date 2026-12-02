import { EditJournal } from '../../extensions/codeforge/src/agent/editJournal';

describe('EditJournal acceptPath / revertPath', () => {
	it('acceptPath keeps same-turn siblings pending', async () => {
		const j = new EditJournal();
		j.setContext('sess', 1);
		const files = new Map<string, string>([
			['a.ts', 'one'],
			['b.ts', 'bee'],
		]);
		await j.recordBeforeWrite('a.ts', async p => files.get(p));
		files.set('a.ts', 'two');
		await j.recordBeforeWrite('b.ts', async p => files.get(p));
		files.set('b.ts', 'bee2');

		expect(j.listPending().map(e => e.path).sort()).toEqual(['a.ts', 'b.ts']);
		j.acceptPath('a.ts');
		expect(j.listPending().map(e => e.path)).toEqual(['b.ts']);
	});

	it('revertPath restores original for one file only', async () => {
		const j = new EditJournal();
		j.setContext('sess', 1);
		const files = new Map<string, string>([
			['a.ts', 'before-a'],
			['b.ts', 'before-b'],
		]);
		await j.recordBeforeWrite('a.ts', async p => files.get(p));
		files.set('a.ts', 'after-a');
		await j.recordBeforeWrite('b.ts', async p => files.get(p));
		files.set('b.ts', 'after-b');

		await j.revertPath('a.ts', {
			write: async (p, c) => {
				files.set(p, c);
			},
			delete: async p => {
				files.delete(p);
			},
		});
		expect(files.get('a.ts')).toBe('before-a');
		expect(files.get('b.ts')).toBe('after-b');
		expect(j.listPending().map(e => e.path)).toEqual(['b.ts']);
	});
});

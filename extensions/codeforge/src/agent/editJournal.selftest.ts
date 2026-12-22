import * as assert from 'assert';
import { EditJournal } from './editJournal';

async function main(): Promise<void> {
	const j = new EditJournal();
	j.setContext('sess-test-1', 1);
	const files = new Map<string, string>([['a.ts', 'one']]);
	await j.recordBeforeWrite('a.ts', p => Promise.resolve(files.get(p)));
	files.set('a.ts', 'two');
	// Same turn: second file — acceptPath must not swallow it via turn accept.
	await j.recordBeforeWrite('b.ts', () => Promise.resolve(undefined));
	files.set('b.ts', 'new');

	assert.equal(j.listPending().length, 2);
	j.acceptPath('a.ts');
	const pending = j.listPending();
	assert.ok(pending.every(e => e.path === 'b.ts'), 'acceptPath keeps other files pending');
	assert.equal(pending.length, 1, 'same-turn sibling stays pending');

	const reverted = await j.revertPath('b.ts', {
		write: (p, c) => {
			files.set(p, c);
			return Promise.resolve();
		},
		delete: p => {
			files.delete(p);
			return Promise.resolve();
		},
	});
	assert.equal(reverted, true);
	assert.equal(files.has('b.ts'), false, 'created file deleted on revertPath');
	assert.equal(j.listPending().length, 0);

	j.setContext('sess-test-2', 1);
	files.set('c.ts', 'before');
	await j.recordBeforeWrite('c.ts', p => Promise.resolve(files.get(p)));
	files.set('c.ts', 'after');
	j.setContext('sess-test-2', 2);
	await j.recordBeforeWrite('c.ts', p => Promise.resolve(files.get(p)));
	files.set('c.ts', 'later');
	const restored = await j.revertTurns(1, {
		write: (p, c) => {
			files.set(p, c);
			return Promise.resolve();
		},
		delete: p => {
			files.delete(p);
			return Promise.resolve();
		},
		readRaw: p => Promise.resolve(files.get(p)),
	});
	assert.equal(restored, 1);
	assert.equal(files.get('c.ts'), 'before', 'revertTurns restores first original');

	console.log('editJournal.selftest: ok');
}

void main();

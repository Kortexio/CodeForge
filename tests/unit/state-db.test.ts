import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { ChatSession } from '../../extensions/codeforge/src/sessions/sessionStore';
import {
	closeStateDbForTests,
	deleteSessionRows,
	importJsonSessions,
	insertMessage,
	loadAllSessions,
	messageRowId,
	searchSessions,
} from '../../extensions/codeforge/src/storage/stateDb';

function session(id: string, workspace: string, content: string): ChatSession {
	return {
		id,
		title: 'Compactação',
		task: content,
		state: 'completed',
		messages: [{ role: 'user', content, timestamp: '2026-12-06T00:00:00.000Z' }],
		toolTraces: [],
		checkpoints: [],
		workspaceFolder: workspace,
		createdAt: '2026-12-06T00:00:00.000Z',
		updatedAt: '2026-12-06T00:00:00.000Z',
	};
}

describe('state.db', () => {
	const prev = process.env.CODEFORGE_HOME;
	let home = '';

	beforeEach(() => {
		home = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-state-'));
		process.env.CODEFORGE_HOME = home;
		closeStateDbForTests();
	});

	afterEach(() => {
		closeStateDbForTests();
		if (prev === undefined) delete process.env.CODEFORGE_HOME;
		else process.env.CODEFORGE_HOME = prev;
		fs.rmSync(home, { recursive: true, force: true });
	});

	it('opens node:sqlite with fts5', () => {
		expect(loadAllSessions()).toEqual([]);
		expect(fs.existsSync(path.join(home, 'ai', 'state.db'))).toBe(true);
	});

	it('imports session.json without renaming it and appends a message without rewriting the first row', async () => {
		const id = 'sess-json';
		const dir = path.join(home, 'ai', 'sessions', id);
		fs.mkdirSync(dir, { recursive: true });
		const file = path.join(dir, 'session.json');
		const ws = path.join(home, 'ws');
		fs.writeFileSync(file, JSON.stringify(session(id, ws, 'primeira')), 'utf8');
		fs.writeFileSync(path.join(home, 'ai', 'sessions', 'index.json'), JSON.stringify([id]), 'utf8');
		expect(await importJsonSessions()).toBe(1);
		expect(fs.existsSync(file)).toBe(true);
		expect(fs.readFileSync(file, 'utf8')).toContain('primeira');
		expect(await importJsonSessions()).toBe(0);

		const loaded = loadAllSessions()[0];
		const firstRow = messageRowId(id, 0);
		insertMessage(loaded, {
			role: 'assistant',
			content: 'segunda',
			timestamp: '2026-12-06T00:00:01.000Z',
		});
		expect(messageRowId(id, 0)).toBe(firstRow);
		const again = loadAllSessions().find(s => s.id === id);
		expect(again?.messages.map(m => m.content)).toEqual(['primeira', 'segunda']);
	});

	it('finds an unaccented query inside one workspace', () => {
		const wsA = path.join(home, 'a');
		const wsB = path.join(home, 'b');
		insertMessage(session('a', wsA, 'a compactação do plano'), {
			role: 'assistant',
			content: 'detalhe da compactação',
			timestamp: '2026-12-06T00:00:02.000Z',
		});
		insertMessage(session('b', wsB, 'outro assunto'), {
			role: 'user',
			content: 'nada a ver',
			timestamp: '2026-12-06T00:00:03.000Z',
		});
		const hits = searchSessions('compactacao', wsA, 5);
		expect(hits.map(h => h.sessionId)).toEqual(['a']);
		expect(hits[0].transcript).toContain('transcripts');
		expect(searchSessions('comp', wsA, 5).length).toBeGreaterThan(0);
		deleteSessionRows('a');
		expect(loadAllSessions().map(s => s.id)).toEqual(['b']);
	});
});

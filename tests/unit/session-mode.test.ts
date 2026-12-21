import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { ChatSession } from '../../extensions/codeforge/src/sessions/sessionStore';
import {
	parseSessionChatMode,
	sessionChatMode,
} from '../../extensions/codeforge/src/sessions/sessionStore';
import { closeStateDbForTests, loadAllSessions, replaceSession } from '../../extensions/codeforge/src/storage/stateDb';

function session(id: string, mode?: ChatSession['mode']): ChatSession {
	return {
		id,
		title: id,
		task: id,
		state: 'completed',
		messages: [],
		toolTraces: [],
		checkpoints: [],
		workspaceFolder: path.join(os.tmpdir(), 'ws'),
		createdAt: '2026-12-21T00:00:00.000Z',
		updatedAt: '2026-12-21T00:00:00.000Z',
		mode,
	};
}

describe('session chat mode', () => {
	const prev = process.env.CODEFORGE_HOME;
	let home = '';

	beforeEach(() => {
		home = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-mode-'));
		process.env.CODEFORGE_HOME = home;
		closeStateDbForTests();
	});

	afterEach(() => {
		closeStateDbForTests();
		if (prev === undefined) delete process.env.CODEFORGE_HOME;
		else process.env.CODEFORGE_HOME = prev;
		fs.rmSync(home, { recursive: true, force: true });
	});

	it('keeps each conversation mode and leaves a missing field absent', () => {
		replaceSession(session('ask-chat', 'ask'));
		replaceSession(session('agent-chat', 'agent'));
		replaceSession(session('legacy'));

		const loaded = new Map(loadAllSessions().map(s => [s.id, s.mode]));
		expect(loaded.get('ask-chat')).toBe('ask');
		expect(loaded.get('agent-chat')).toBe('agent');
		expect(loaded.get('legacy')).toBeUndefined();

		replaceSession(session('ask-chat', 'plan'));
		const again = new Map(loadAllSessions().map(s => [s.id, s.mode]));
		expect(again.get('ask-chat')).toBe('plan');
		expect(again.get('agent-chat')).toBe('agent');
	});

	it('uses the new-chat default only when the session has no mode', () => {
		expect(parseSessionChatMode('nope')).toBeUndefined();
		expect(sessionChatMode(undefined, 'agent')).toBe('agent');
		expect(sessionChatMode(undefined, 'ask')).toBe('ask');
		expect(sessionChatMode('explore', 'agent')).toBe('explore');
		expect(sessionChatMode('auto', 'agent')).toBe('agent');
	});
});

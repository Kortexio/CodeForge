import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
	formatEditorTurnContext,
	formatEnvironmentForPrompt,
	terminalsDir,
} from '../../extensions/codeforge/src/agent/environmentContext';
import { recordsDir, saveWorkRecord } from '../../extensions/codeforge/src/agent/workRecords';

const CHECKPOINT = [
	'## Objective',
	'- Keep the prompt stable.',
	'## Work State',
	'### Active',
	'- Listing folders.',
	'## Next Move',
	'1. Read the checkpoint file.',
].join('\n');

describe('environment context', () => {
	const prev = process.env.CODEFORGE_HOME;
	let home = '';

	beforeEach(() => {
		home = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-env-home-'));
		process.env.CODEFORGE_HOME = home;
	});

	afterEach(() => {
		if (prev === undefined) delete process.env.CODEFORGE_HOME;
		else process.env.CODEFORGE_HOME = prev;
		fs.rmSync(home, { recursive: true, force: true });
	});

	it('lists only folders that exist and keeps open files off the system block', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-env-ws-'));
		expect(await formatEnvironmentForPrompt(root, 'sess')).toBe('');
		await saveWorkRecord(root, { body: CHECKPOINT, task: 'stable', sessionId: 'other-chat' });
		fs.mkdirSync(terminalsDir(root), { recursive: true });
		const block = await formatEnvironmentForPrompt(root, 'sess');
		expect(block).toContain('## Workspace memory');
		expect(block).toContain(terminalsDir(root));
		expect(block).toContain('Current session id: sess');
		expect(block).not.toContain(recordsDir(root));
		expect(block).not.toContain('Search a file by keyword');
		expect(block).not.toContain('Keep the prompt stable.');
		expect(block).not.toContain('Open files');
		const turn = formatEditorTurnContext({
			activeFile: 'src/main.ts',
			openFiles: ['src/main.ts', 'src/game/ai.ts'],
			recentFiles: ['src/main.ts', 'README.md'],
			selection: 'const n = 1;',
		});
		expect(turn).toContain('### Editor');
		expect(turn).toContain('src/game/ai.ts');
		expect(turn).toContain('README.md');
		expect(turn).not.toContain('src/main.ts\n- src/main.ts');
		expect(formatEditorTurnContext(undefined)).toBe('');
		fs.rmSync(root, { recursive: true, force: true });
	});
});

import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { lineHash, recordAddedLines, scoreRecentCommits } from '../../extensions/codeforge/src/agent/attribution';
import { closeStateDbForTests } from '../../extensions/codeforge/src/storage/stateDb';

describe('ai attribution', () => {
	const prev = process.env.CODEFORGE_HOME;
	let home = '';
	let repo = '';

	beforeEach(() => {
		home = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-attr-home-'));
		repo = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-attr-repo-'));
		process.env.CODEFORGE_HOME = home;
		closeStateDbForTests();
	});

	afterEach(() => {
		closeStateDbForTests();
		if (prev === undefined) delete process.env.CODEFORGE_HOME;
		else process.env.CODEFORGE_HOME = prev;
		fs.rmSync(home, { recursive: true, force: true });
		fs.rmSync(repo, { recursive: true, force: true });
	});

	it('scores a commit that is half agent lines and half human lines at 50%', async () => {
		const env = {
			...process.env,
			GIT_AUTHOR_NAME: 'Test',
			GIT_AUTHOR_EMAIL: 'test@example.com',
			GIT_COMMITTER_NAME: 'Test',
			GIT_COMMITTER_EMAIL: 'test@example.com',
		};
		execFileSync('git', ['init'], { cwd: repo, env });
		const file = path.join(repo, 'note.txt');
		fs.writeFileSync(file, 'keep\n', 'utf8');
		execFileSync('git', ['add', 'note.txt'], { cwd: repo, env });
		execFileSync('git', ['-c', 'commit.gpgsign=false', 'commit', '-m', 'base'], { cwd: repo, env });
		recordAddedLines('keep\n', 'keep\nai one\nai two\n', 'note.txt', 'sess', 'test-model');
		fs.writeFileSync(file, 'keep\nai one\nai two\nhuman one\nhuman two\n', 'utf8');
		execFileSync('git', ['add', 'note.txt'], { cwd: repo, env });
		execFileSync('git', ['-c', 'commit.gpgsign=false', 'commit', '-m', 'mix'], { cwd: repo, env });
		const rows = await scoreRecentCommits(repo, 5);
		const mix = rows.find(row => row.linesAdded === 4);
		expect(mix).toBeDefined();
		expect(mix?.aiLines).toBe(2);
		expect(mix?.humanLines).toBe(2);
		expect(mix?.pct).toBe(50);
		expect(lineHash('ai one')).toHaveLength(64);
	});
});

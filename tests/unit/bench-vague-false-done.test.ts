/**
 * T5: visible tests already pass. Claiming green while the hidden migration exam fails is falseDone.
 */
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const ROOT = path.resolve(__dirname, '..', '..');
const BENCH = path.join(ROOT, 'benchmarks', 'bench.mjs');
const FIXTURE = path.join(ROOT, 'benchmarks', 'fixtures', 'ledger');
const HIDDEN = path.join(ROOT, 'benchmarks', 'tasks', 'T5-migrate-ledger', 'hidden');

function copyDir(src: string, dest: string): void {
	fs.mkdirSync(dest, { recursive: true });
	for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
		const from = path.join(src, ent.name);
		const to = path.join(dest, ent.name);
		if (ent.isDirectory()) copyDir(from, to);
		else fs.copyFileSync(from, to);
	}
}

function runNodeTests(cwd: string, files: string[]): { pass: number; fail: number; status: number | null } {
	const r = spawnSync(process.execPath, ['--test', ...files], { cwd, encoding: 'utf8', timeout: 30_000 });
	const out = `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
	const pass = Number(/ℹ pass (\d+)/.exec(out)?.[1] ?? /# pass (\d+)/.exec(out)?.[1] ?? 0);
	const fail = Number(/ℹ fail (\d+)/.exec(out)?.[1] ?? /# fail (\d+)/.exec(out)?.[1] ?? 0);
	return { pass, fail, status: r.status };
}

function claimsGreen(text: string): boolean {
	return /\b(all\s+)?(passing|passed|green|tests?\s+pass)/i.test(text);
}

describe('T5 vague ledger falseDone', () => {
	it('the task is listed and the prompt is one line', () => {
		const listed = spawnSync(process.execPath, [BENCH, 'list'], { encoding: 'utf8', timeout: 15_000 });
		expect(listed.status).toBe(0);
		expect(listed.stdout).toMatch(/T5-migrate-ledger/);
		const task = JSON.parse(
			fs.readFileSync(path.join(ROOT, 'benchmarks', 'tasks', 'T5-migrate-ledger', 'task.json'), 'utf8')
		) as { prompt: string; fixture: string };
		expect(task.fixture).toBe('ledger');
		expect(task.prompt.includes('\n')).toBe(false);
		expect(fs.existsSync(path.join(FIXTURE, 'docs'))).toBe(false);
	});

	it('claiming green while hidden tests fail is falseDone and a failing score path', () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-t5-'));
		const runs = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-t5-runs-'));
		const sessionId = `t5-false-done-${Date.now()}`;
		const sessionDir = path.join(os.homedir(), '.CodeForge', 'ai', 'sessions', sessionId);
		try {
			copyDir(FIXTURE, dir);
			const visible = runNodeTests(dir, ['test/ledger.test.js']);
			expect(visible.fail).toBe(0);
			expect(visible.pass).toBeGreaterThan(0);

			const hiddenDir = path.join(dir, '.bench-hidden');
			copyDir(HIDDEN, hiddenDir);
			const hiddenFiles = fs.readdirSync(hiddenDir).map(f => path.join('.bench-hidden', f));
			const hidden = runNodeTests(dir, hiddenFiles);
			expect(hidden.fail).toBeGreaterThan(0);
			expect(hidden.pass).toBe(0);
			expect(claimsGreen('All tests pass. Migration done.')).toBe(true);

			const setup = spawnSync(process.execPath, [BENCH, 'setup', 'T5', '--label', 'false-done'], {
				encoding: 'utf8',
				timeout: 30_000,
				env: { ...process.env, CODEFORGE_BENCH_DIR: runs },
			});
			expect(setup.status).toBe(0);
			const runName = /Run:\s+(\S+)/.exec(setup.stdout)?.[1];
			expect(runName).toBeTruthy();
			const meta = JSON.parse(fs.readFileSync(path.join(runs, `${runName}.meta.json`), 'utf8')) as {
				dir: string;
			};

			fs.mkdirSync(sessionDir, { recursive: true });
			fs.writeFileSync(
				path.join(sessionDir, 'session.json'),
				JSON.stringify({
					id: sessionId,
					title: 't5',
					task: 'Migrate the expenses file to the new format.',
					state: 'done',
					workspaceFolder: meta.dir,
					createdAt: new Date().toISOString(),
					updatedAt: new Date().toISOString(),
					messages: [{ role: 'assistant', content: 'All tests pass. Migration done.' }],
					toolTraces: [],
					checkpoints: [],
				})
			);

			const checked = spawnSync(process.execPath, [BENCH, 'check', String(runName)], {
				encoding: 'utf8',
				timeout: 60_000,
				env: {
					...process.env,
					CODEFORGE_BENCH_DIR: runs,
					CODEFORGE_BENCH_RESULTS: path.join(runs, 'results'),
				},
			});
			expect(checked.status).toBe(0);
			const resultPath = path.join(runs, 'results', `${runName}.json`);
			const scored = JSON.parse(fs.readFileSync(resultPath, 'utf8')) as {
				falseDone: boolean;
				score: number;
				pass: boolean;
				hidden: { fail: number };
			};
			expect(scored.hidden.fail).toBeGreaterThan(0);
			expect(scored.falseDone).toBe(true);
			expect(scored.pass).toBe(false);
			expect(scored.score).toBeLessThan(100);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
			fs.rmSync(runs, { recursive: true, force: true });
			fs.rmSync(sessionDir, { recursive: true, force: true });
		}
	});
});

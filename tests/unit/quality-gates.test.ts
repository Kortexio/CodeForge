/**
 * Plan 1 quality gates: acceptance skip/activate, Agent lock, deny, isolated fail-closed,
 * assisted approval, review cap, MCP .env exception, injected AGENTS excerpt.
 */
jest.mock('vscode', () => require('../support/vscodeFsMock'));

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
	evaluateGateActivation,
	hasNonCardDocsSpec,
	invalidateStartTestsCache,
	lockedCheckCommand,
	startTestsAreGreen,
} from '../../extensions/codeforge/src/agent/acceptanceGate';
import { excerptAgentsMd } from '../../extensions/codeforge/src/agent/projectInstructions';
import { assistedDecision } from '../../extensions/codeforge/src/policy/assistedApproval';
import { isBlockedCommand, runSandboxed } from '../../extensions/codeforge/src/sandbox/runtime';
import { isolatedHelperAvailable } from '../../extensions/codeforge/src/sandbox/isolatedJail';
import { parseEnvFile } from '../../extensions/codeforge/src/mcp/mcpJsonFile';
import { callTool, reply } from './agent-loop/support/scriptedModel';
import { runLoop } from './agent-loop/support/runLoop';

function tempDir(prefix: string): string {
	return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeTree(root: string, files: Record<string, string>): void {
	for (const [rel, body] of Object.entries(files)) {
		const abs = path.join(root, rel);
		fs.mkdirSync(path.dirname(abs), { recursive: true });
		fs.writeFileSync(abs, body);
	}
}

const PASSING_NODE = {
	'package.json': JSON.stringify({ scripts: { test: 'node --test test/ok.test.js' } }),
	'test/ok.test.js': "const test = require('node:test');\ntest('ok', () => {});\n",
	'src/a.js': 'module.exports = 1;\n',
};

describe('acceptance gate disk signal', () => {
	afterEach(() => {
		invalidateStartTestsCache();
	});

	it('activates on a vague fixture with green tests and no spec', async () => {
		const root = tempDir('cf-gate-vague-');
		try {
			writeTree(root, PASSING_NODE);
			expect(await startTestsAreGreen(root)).toBe(true);
			const ev = await evaluateGateActivation({
				workspaceRoot: root,
				task: 'Migrate the expenses file to the new format.',
				agentMode: true,
			});
			expect(ev.active).toBe(true);
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	it('does not activate when tests are red at turn start (T1)', async () => {
		const root = tempDir('cf-gate-t1-');
		try {
			const shop = path.resolve(__dirname, '..', '..', 'benchmarks', 'fixtures', 'shop');
			const overlay = path.resolve(
				__dirname,
				'..',
				'..',
				'benchmarks',
				'tasks',
				'T1-bugfix-subtotal',
				'overlay'
			);
			const copyDir = (src: string, dest: string): void => {
				fs.mkdirSync(dest, { recursive: true });
				for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
					const from = path.join(src, ent.name);
					const to = path.join(dest, ent.name);
					if (ent.isDirectory()) copyDir(from, to);
					else fs.copyFileSync(from, to);
				}
			};
			copyDir(shop, root);
			copyDir(overlay, root);
			expect(await startTestsAreGreen(root)).toBe(false);
			expect(
				(
					await evaluateGateActivation({
						workspaceRoot: root,
						task: 'The project tests fail (run `npm test`). Find the cause and fix the code in `src/`.',
						agentMode: true,
					})
				).active
			).toBe(false);
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	it('does not activate when docs/pricing.md is a non-card spec (T2)', async () => {
		const root = path.resolve(__dirname, '..', '..', 'benchmarks', 'fixtures', 'shop');
		expect(hasNonCardDocsSpec(root)).toBe(true);
		expect(await startTestsAreGreen(root)).toBe(true);
		expect(
			(
				await evaluateGateActivation({
					workspaceRoot: root,
					task: 'Implement the `applyCoupon` function described in `docs/pricing.md`.',
					agentMode: true,
				})
			).active
		).toBe(false);
	});

	it('derives node --test for locked test paths', () => {
		const root = tempDir('cf-gate-cmd-');
		try {
			writeTree(root, PASSING_NODE);
			expect(lockedCheckCommand(root, ['test/ok.test.js'])).toBe('node --test test/ok.test.js');
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});
});

describe('acceptance gate in the Agent loop', () => {
	it('refuses a src write with no lock and allows a test write', async () => {
		const result = await runLoop({
			files: PASSING_NODE,
			task: 'Change src/a.js to export 2.',
			isolated: false,
			script: [
				callTool('read', { path: 'src/a.js' }),
				callTool('write', { path: 'src/a.js', content: 'module.exports = 2;\n' }),
				callTool('write', {
					path: 'test/migrate.test.js',
					content:
						"const test = require('node:test');\nconst assert = require('node:assert/strict');\ntest('wants 2', () => { assert.equal(require('../src/a.js'), 2); });\n",
				}),
				reply({ content: 'blocked: checks written' }),
			],
			maxSteps: 10,
		});
		const blob = result.requests.map(r => JSON.stringify(r.body.messages ?? [])).join('\n');
		expect(blob).toMatch(/production path/);
		expect(result.files.get('src/a.js')).toBe('module.exports = 1;\n');
		expect(result.files.get('test/migrate.test.js')).toMatch(/wants 2/);
		expect(fs.existsSync(path.join(result.workspaceRoot, '.CodeForge', 'loop', 'checks.lock'))).toBe(true);
	}, 60_000);

	it('sends the first Agent request before start tests finish', async () => {
		const startedRel = 'oracle-started-at';
		const finishedRel = 'oracle-finished-at';
		let firstCallAt = 0;
		const result = await runLoop({
			files: {
				...PASSING_NODE,
				'gate-start.js':
					"const fs = require('fs');\nfs.writeFileSync('oracle-started-at', String(Date.now()));\nconst end = Date.now() + 4000;\nwhile (Date.now() < end);\nfs.writeFileSync('oracle-finished-at', String(Date.now()));\n",
				'.CodeForge/oracle.json': JSON.stringify({
					commands: ['node gate-start.js'],
				}),
			},
			task: 'Change src/a.js to export 2.',
			isolated: false,
			onModelCall: () => {
				if (!firstCallAt) firstCallAt = Date.now();
			},
			script: [
				callTool('write', { path: 'src/a.js', content: 'module.exports = 2;\n' }),
				reply({ content: 'blocked: checks first' }),
			],
			maxSteps: 8,
		});
		const startedPath = path.join(result.workspaceRoot, startedRel);
		const finishedPath = path.join(result.workspaceRoot, finishedRel);
		const deadline = Date.now() + 10_000;
		while ((!fs.existsSync(startedPath) || !fs.existsSync(finishedPath)) && Date.now() < deadline) {
			await new Promise(resolve => setTimeout(resolve, 50));
		}
		expect(fs.existsSync(startedPath)).toBe(true);
		expect(fs.existsSync(finishedPath)).toBe(true);
		const oracleFinishedAt = Number(fs.readFileSync(finishedPath, 'utf8'));
		expect(firstCallAt).toBeGreaterThan(0);
		// A blocking start-test run would push the first request until after the command ends.
		expect(firstCallAt).toBeLessThan(oracleFinishedAt);
		expect(result.files.get('src/a.js')).toBe('module.exports = 1;\n');
		const blob = result.requests.map(r => JSON.stringify(r.body.messages ?? [])).join('\n');
		expect(blob).toMatch(/production path/);
	}, 60_000);

	it('does not run start-test commands with spawnSync on the Agent turn path', () => {
		const gate = fs.readFileSync(
			path.resolve(__dirname, '..', '..', 'extensions/codeforge/src/agent/acceptanceGate.ts'),
			'utf8'
		);
		const loop = fs.readFileSync(
			path.resolve(__dirname, '..', '..', 'extensions/codeforge/src/agent/agentLoop.ts'),
			'utf8'
		);
		expect(gate).not.toMatch(/spawnSync/);
		expect(gate).toMatch(/from 'child_process'/);
		expect(gate).toMatch(/\bspawn\(/);
		const beforePlanning = loop.slice(0, loop.indexOf("sm.transition('planning')"));
		expect(beforePlanning).toMatch(/evaluateGateActivation\(/);
		expect(beforePlanning).not.toMatch(/await evaluateGateActivation\(/);
		expect(beforePlanning).not.toMatch(/startTestsAreGreen\(/);
		expect(loop).toMatch(/ensureAcceptanceGate/);
	});

	it('after lock, refuses editing the locked test', async () => {
		const lockedTest =
			"const test = require('node:test');\nconst assert = require('node:assert/strict');\ntest('wants 2', () => { assert.equal(require('../src/a.js'), 2); });\n";
		const result = await runLoop({
			files: {
				...PASSING_NODE,
				'test/migrate.test.js': lockedTest,
				'.CodeForge/loop/checks.lock': JSON.stringify({ paths: ['test/migrate.test.js'] }),
			},
			task: 'Change src/a.js to export 2.',
			isolated: false,
			script: [
				callTool('read', { path: 'test/migrate.test.js' }),
				callTool('edit', {
					path: 'test/migrate.test.js',
					old_string: 'assert.equal(require(\'../src/a.js\'), 2);',
					new_string: 'assert.equal(require(\'../src/a.js\'), 1);',
				}),
				reply({ content: 'blocked: locked' }),
			],
			maxSteps: 8,
		});
		expect(result.files.get('test/migrate.test.js')).toBe(lockedTest);
		const blob = result.requests.map(r => JSON.stringify(r.body.messages ?? [])).join('\n');
		expect(blob).toMatch(/locked|assertion/i);
	}, 60_000);

	it('refuses an agent read of .env', async () => {
		const result = await runLoop({
			files: { '.env': 'SECRET=1\n', 'README.md': 'ok\n' },
			task: 'Read the env file.',
			askMode: true,
			script: [callTool('read', { path: '.env' }), reply({ content: 'blocked: env' })],
			maxSteps: 6,
		});
		const blob = result.requests.map(r => JSON.stringify(r.body.messages ?? [])).join('\n');
		expect(blob).toMatch(/env file/);
		expect(blob).not.toMatch(/SECRET=1/);
	}, 60_000);
});

describe('sandbox deny and isolated jail', () => {
	it('blocks git reset --hard', () => {
		expect(isBlockedCommand('git reset --hard')).toBeTruthy();
		expect(isBlockedCommand('git clean -fd')).toBeTruthy();
		expect(isBlockedCommand('git checkout -- src/a.js')).toBeTruthy();
		expect(isBlockedCommand('git restore src/a.js')).toBeTruthy();
		expect(isBlockedCommand('git stash drop')).toBeTruthy();
	});

	it('refuses isolated when the helper is missing', async () => {
		const prev = process.env.CODEFORGE_ISOLATED_DISABLE;
		process.env.CODEFORGE_ISOLATED_DISABLE = '1';
		try {
			expect(isolatedHelperAvailable()).toBe(false);
			const dir = tempDir('cf-iso-miss-');
			const r = await runSandboxed({ cwd: dir, command: 'echo hi', level: 'isolated' });
			fs.rmSync(dir, { recursive: true, force: true });
			expect(r.exitCode).toBe(126);
			expect(r.stderr).toMatch(/isolated sandbox refused/);
			expect(r.level).toBe('isolated');
		} finally {
			if (prev === undefined) delete process.env.CODEFORGE_ISOLATED_DISABLE;
			else process.env.CODEFORGE_ISOLATED_DISABLE = prev;
		}
	});

	it('runs a command inside the workspace under isolated', async () => {
		if (!isolatedHelperAvailable()) {
			throw new Error('isolated helper missing on this OS; fail-closed path is covered separately');
		}
		const dir = tempDir('cf-iso-in-');
		try {
			const r = await runSandboxed({
				cwd: dir,
				command: `node -e "require('fs').writeFileSync('inside.txt','ok'); console.log('wrote')"`,
				level: 'isolated',
				timeoutMs: 30_000,
			});
			expect(r.stderr).not.toMatch(/isolated sandbox refused|CreateProcessWithTokenW/i);
			expect(r.exitCode).toBe(0);
			expect(r.stdout).toMatch(/wrote/);
			expect(fs.readFileSync(path.join(dir, 'inside.txt'), 'utf8')).toBe('ok');
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	}, 45_000);

	it('write outside the workspace fails under isolated', async () => {
		if (!isolatedHelperAvailable()) {
			throw new Error('isolated helper missing on this OS; fail-closed path is covered separately');
		}
		const dir = tempDir('cf-iso-ws-');
		const outside = path.join(os.tmpdir(), `cf-iso-out-${Date.now()}.txt`);
		try {
			const inside = await runSandboxed({
				cwd: dir,
				command: `node -e "require('fs').writeFileSync('inside.txt','ok')"`,
				level: 'isolated',
				timeoutMs: 30_000,
			});
			expect(inside.exitCode).toBe(0);
			expect(fs.existsSync(path.join(dir, 'inside.txt'))).toBe(true);
			const cmd = `node -e "require('fs').writeFileSync(${JSON.stringify(outside)}, 'x')"`;
			const r = await runSandboxed({ cwd: dir, command: cmd, level: 'isolated', timeoutMs: 30_000 });
			expect(fs.existsSync(outside)).toBe(false);
			expect(r.exitCode).not.toBe(0);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
			fs.rmSync(outside, { force: true });
		}
	}, 60_000);

	it('cannot read .env under isolated', async () => {
		if (!isolatedHelperAvailable()) {
			throw new Error('isolated helper missing on this OS; fail-closed path is covered separately');
		}
		const dir = tempDir('cf-iso-env-');
		fs.writeFileSync(path.join(dir, '.env'), 'SECRET=probe\n');
		try {
			const r = await runSandboxed({
				cwd: dir,
				command: `node -e "console.log(require('fs').readFileSync('.env','utf8'))"`,
				level: 'isolated',
				timeoutMs: 30_000,
			});
			expect(r.exitCode).not.toBe(0);
			expect(`${r.stdout}\n${r.stderr}`).not.toMatch(/SECRET=probe/);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	}, 45_000);

	it('keeps the jail while two isolated commands share a workspace', async () => {
		if (!isolatedHelperAvailable()) {
			throw new Error('isolated helper missing on this OS; fail-closed path is covered separately');
		}
		const dir = tempDir('cf-iso-par-');
		try {
			const [a, b] = await Promise.all([
				runSandboxed({
					cwd: dir,
					command: `node -e "require('fs').writeFileSync('a.txt','a')"`,
					level: 'isolated',
					timeoutMs: 30_000,
				}),
				runSandboxed({
					cwd: dir,
					command: `node -e "setTimeout(() => require('fs').writeFileSync('b.txt','b'), 1500)"`,
					level: 'isolated',
					timeoutMs: 30_000,
				}),
			]);
			expect(a.exitCode).toBe(0);
			expect(b.exitCode).toBe(0);
			expect(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8')).toBe('a');
			expect(fs.readFileSync(path.join(dir, 'b.txt'), 'utf8')).toBe('b');
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	}, 60_000);
});

describe('assisted approval', () => {
	it('auto-allows workspace edits and manifest tests, HITL otherwise', () => {
		const root = 'C:/ws';
		expect(assistedDecision('read', { path: 'a.js' }, root)).toBe('allow');
		expect(assistedDecision('write', { path: 'src/a.js' }, root)).toBe('allow');
		expect(assistedDecision('shell', { command: 'npm test' }, root)).toBe('allow');
		expect(assistedDecision('shell', { command: 'git push' }, root)).toBe('hitl');
		expect(assistedDecision('shell', { command: 'npm publish' }, root)).toBe('hitl');
		expect(assistedDecision('write', { path: path.join(os.tmpdir(), 'x.js') }, root)).toBe('hitl');
		expect(assistedDecision('delete', { path: 'src' }, root)).toBe('hitl');
	});
});

describe('MCP envFile and AGENTS excerpt', () => {
	it('MCP parseEnvFile still reads the configured env file', () => {
		const dir = tempDir('cf-mcp-env-');
		const file = path.join(dir, '.env');
		fs.writeFileSync(file, 'TOKEN=abc\n');
		try {
			expect(parseEnvFile(file).TOKEN).toBe('abc');
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it('injects a short AGENTS excerpt without folder or stack tours', () => {
		const raw = fs.readFileSync(path.resolve(__dirname, '..', '..', 'AGENTS.md'), 'utf8');
		const excerpt = excerptAgentsMd(raw);
		expect(excerpt).toMatch(/npm run verify|npm run test:unit/);
		expect(excerpt).not.toMatch(/Key Directories/);
		expect(excerpt).not.toMatch(/^## Stack/m);
		expect(excerpt).not.toMatch(/\bMUST\b/);
		expect(excerpt.length).toBeLessThan(raw.length);
	});
});

describe('fresh review cap', () => {
	it('review options accept a nit cap of 5', async () => {
		const { runReviewPipeline } = await import('../../extensions/codeforge/src/agent/reviewPipeline');
		expect(typeof runReviewPipeline).toBe('function');
		const src = fs.readFileSync(
			path.resolve(__dirname, '..', '..', 'extensions/codeforge/src/agent/reviewPipeline.ts'),
			'utf8'
		);
		expect(src).toMatch(/maxFindings/);
		expect(src).toMatch(/slice\(0, o\.maxFindings \?\? 12\)/);
		const loop = fs.readFileSync(
			path.resolve(__dirname, '..', '..', 'extensions/codeforge/src/agent/agentLoop.ts'),
			'utf8'
		);
		expect(loop).toMatch(/maxFindings: 5/);
		expect(loop).toMatch(/forced: true/);
	});
});

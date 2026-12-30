import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';

describe('bundle bench runtime copy', () => {
	it('does not ship selftests that contain fixture tokens', () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-bench-out-'));
		const src = path.join(root, 'src');
		const dest = path.join(root, 'dest');
		fs.mkdirSync(path.join(src, 'storage'), { recursive: true });
		fs.mkdirSync(path.join(src, 'agent'), { recursive: true });
		fs.writeFileSync(path.join(src, 'agent', 'agentLoop.js'), 'exports.loop = true;\n');
		fs.writeFileSync(
			path.join(src, 'storage', 'redactSecrets.selftest.js'),
			"const a = 'sk-abcdefghijklmnopqrstuvwxyz';\n"
		);
		fs.writeFileSync(path.join(src, 'storage', 'redactSecrets.selftest.js.map'), '{"x":1}\n');
		fs.writeFileSync(path.join(src, 'storage', 'redactSecrets.js'), 'exports.redact = true;\n');

		const script = pathToFileURL(path.resolve(process.cwd(), 'scripts/bundle-bench-runtime.mjs')).href;
		const runner = `
			import { copyBenchOut } from ${JSON.stringify(script)};
			copyBenchOut(${JSON.stringify(src)}, ${JSON.stringify(dest)});
		`;
		const result = spawnSync(process.execPath, ['--input-type=module', '-e', runner], {
			encoding: 'utf8',
		});

		expect(result.status).toBe(0);
		expect(result.stderr).toBe('');
		expect(fs.existsSync(path.join(dest, 'agent', 'agentLoop.js'))).toBe(true);
		expect(fs.existsSync(path.join(dest, 'storage', 'redactSecrets.js'))).toBe(true);
		expect(fs.existsSync(path.join(dest, 'storage', 'redactSecrets.selftest.js'))).toBe(false);
		expect(fs.existsSync(path.join(dest, 'storage', 'redactSecrets.selftest.js.map'))).toBe(false);
		fs.rmSync(root, { recursive: true, force: true });
	});

	it('copies Playwright into the packaged extension', () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-bench-pw-'));
		const from = path.join(root, 'node_modules');
		const dest = path.join(root, 'dest');
		const writePkg = (name: string, deps: Record<string, string>) => {
			const dir = path.join(from, name);
			fs.mkdirSync(dir, { recursive: true });
			fs.writeFileSync(
				path.join(dir, 'package.json'),
				JSON.stringify({ name, version: '1.0.0', dependencies: deps })
			);
		};
		writePkg('ajv', {});
		writePkg('playwright', { 'playwright-core': '1.0.0' });
		writePkg('playwright-core', {});
		writePkg('minimatch', { 'brace-expansion': '1.0.0' });
		writePkg('brace-expansion', {});
		fs.writeFileSync(path.join(from, 'playwright', 'cli.js'), 'console.log("cli");\n');

		const script = pathToFileURL(path.resolve(process.cwd(), 'scripts/bundle-bench-runtime.mjs')).href;
		const runner = `
			import { copyBundledRuntime, BUNDLED_RUNTIME_PACKAGES } from ${JSON.stringify(script)};
			if (!BUNDLED_RUNTIME_PACKAGES.includes('playwright')) throw new Error('playwright is not a packaged runtime');
			if (!BUNDLED_RUNTIME_PACKAGES.includes('minimatch')) throw new Error('minimatch is not a packaged runtime');
			copyBundledRuntime(${JSON.stringify(from)}, ${JSON.stringify(dest)});
		`;
		const result = spawnSync(process.execPath, ['--input-type=module', '-e', runner], {
			encoding: 'utf8',
		});

		expect(result.status).toBe(0);
		expect(result.stderr).toBe('');
		expect(fs.existsSync(path.join(dest, 'playwright', 'cli.js'))).toBe(true);
		expect(fs.existsSync(path.join(dest, 'playwright-core', 'package.json'))).toBe(true);
		expect(fs.existsSync(path.join(dest, 'ajv', 'package.json'))).toBe(true);
		expect(fs.existsSync(path.join(dest, 'minimatch', 'package.json'))).toBe(true);
		expect(fs.existsSync(path.join(dest, 'brace-expansion', 'package.json'))).toBe(true);
		fs.rmSync(root, { recursive: true, force: true });
	});

	it('loads the vscode mock with only the packaged runtime packages', () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-bench-mock-'));
		const mockSrc = path.resolve(process.cwd(), 'tests/support/vscodeFsMock.js');
		const mockDir = path.join(root, 'resources', 'calibrate-bench', 'support');
		fs.mkdirSync(mockDir, { recursive: true });
		fs.copyFileSync(mockSrc, path.join(mockDir, 'vscodeFsMock.js'));

		const from = path.resolve(process.cwd(), 'extensions/codeforge/node_modules');
		const dest = path.join(root, 'node_modules');
		fs.mkdirSync(dest, { recursive: true });
		fs.cpSync(path.join(from, 'minimatch'), path.join(dest, 'minimatch'), { recursive: true });
		const brace = fs.existsSync(path.join(from, 'brace-expansion', 'package.json'))
			? path.join(from, 'brace-expansion')
			: path.join(from, 'minimatch', 'node_modules', 'brace-expansion');
		fs.cpSync(brace, path.join(dest, 'brace-expansion'), { recursive: true });
		const balanced = fs.existsSync(path.join(from, 'balanced-match', 'package.json'))
			? path.join(from, 'balanced-match')
			: path.join(from, 'brace-expansion', 'node_modules', 'balanced-match');
		fs.cpSync(balanced, path.join(dest, 'balanced-match'), { recursive: true });
		const destReal = fs.realpathSync(dest);
		const runner = `
			import fs from 'node:fs';
			import { createRequire } from 'node:module';
			const require = createRequire(${JSON.stringify(path.join(mockDir, 'vscodeFsMock.js'))});
			const resolved = fs.realpathSync(require.resolve('minimatch'));
			if (!resolved.startsWith(${JSON.stringify(destReal)})) {
				throw new Error('minimatch resolved outside the packaged runtime: ' + resolved);
			}
			const mock = require(${JSON.stringify(path.join(mockDir, 'vscodeFsMock.js'))});
			if (!mock || typeof mock !== 'object') throw new Error('vscode mock did not load');
		`;
		const isolatedEnv = { ...process.env, NODE_PATH: '' };
		const result = spawnSync(process.execPath, ['--input-type=module', '-e', runner], {
			encoding: 'utf8',
			env: isolatedEnv,
		});
		expect({ status: result.status, stderr: result.stderr, stdout: result.stdout }).toEqual({
			status: 0,
			stderr: '',
			stdout: '',
		});

		fs.rmSync(path.join(dest, 'minimatch'), { recursive: true, force: true });
		const missing = spawnSync(process.execPath, ['--input-type=module', '-e', runner], {
			encoding: 'utf8',
			env: isolatedEnv,
		});
		expect(missing.status).not.toBe(0);
		expect(`${missing.stderr}${missing.stdout}`).toMatch(/Cannot find module 'minimatch'/);
		fs.rmSync(root, { recursive: true, force: true });
	});

	it('records the headless loader error on a soft-failed calibrate run', () => {
		const bench = fs.readFileSync(path.resolve(process.cwd(), 'benchmarks/bench.mjs'), 'utf8');
		expect(bench).toContain('function headlessFailReason');
		expect(bench).toContain('reason,');
		expect(bench).toContain('NotRun: ${labelBase}-${task}-r${rep}:');
		const mock = fs.readFileSync(path.resolve(process.cwd(), 'tests/support/vscodeFsMock.js'), 'utf8');
		expect(mock).toContain("require('minimatch')");
		const bundle = fs.readFileSync(path.resolve(process.cwd(), 'scripts/bundle-bench-runtime.mjs'), 'utf8');
		expect(bundle).toContain("'minimatch'");
	});
});

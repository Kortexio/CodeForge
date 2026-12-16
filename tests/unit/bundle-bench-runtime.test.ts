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
		fs.writeFileSync(path.join(from, 'playwright', 'cli.js'), 'console.log("cli");\n');

		const script = pathToFileURL(path.resolve(process.cwd(), 'scripts/bundle-bench-runtime.mjs')).href;
		const runner = `
			import { copyBundledRuntime, BUNDLED_RUNTIME_PACKAGES } from ${JSON.stringify(script)};
			if (!BUNDLED_RUNTIME_PACKAGES.includes('playwright')) throw new Error('playwright is not a packaged runtime');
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
		fs.rmSync(root, { recursive: true, force: true });
	});
});

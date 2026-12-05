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
});

import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';

describe('macOS packaging contract', () => {
	const root = path.resolve(__dirname, '../..');

	it('package-macos builds a branded .app, zip, and dmg instead of only creating dist/', () => {
		const src = fs.readFileSync(path.join(root, 'scripts/package-macos.mjs'), 'utf8');
		expect(src).toMatch(/vscode-darwin-\$\{arch\}/);
		expect(src).toMatch(/extensions', 'copilot'|extensions\/copilot/);
		expect(src).toMatch(/darwin-\$\{arch\}\.zip/);
		expect(src).toMatch(/darwin-\$\{arch\}\.dmg/);
		expect(src).toMatch(/hdiutil/);
		expect(src).toMatch(/ditto/);
		expect(src).toMatch(/smoke-macos-package\.mjs/);
		expect(src).toMatch(/strip-release-secrets\.mjs/);
		expect(src).toMatch(/bundle-bench-runtime\.mjs/);
		expect(src).toMatch(/applicationName !== 'codeforge'/);
		expect(src).toMatch(/CodeForge\.app/);
		expect(src).not.toMatch(/Tip: create a \.dmg/);
		expect(src).not.toMatch(/arm64 gulp target failed \(optional\)/);
		expect(src).toMatch(/must run on macOS/);
	});

	it('smoke refuses a dist folder that has no real app, zip, or dmg', () => {
		const src = fs.readFileSync(path.join(root, 'scripts/smoke-macos-package.mjs'), 'utf8');
		expect(src).toMatch(/missing app bundle/);
		expect(src).toMatch(/zip missing or too small/);
		expect(src).toMatch(/dmg missing or too small/);
		expect(src).toMatch(/codeforge --version/);
		expect(src).toMatch(/did not print a version/);
		expect(src).toMatch(/Copilot extension/);
		expect(src).toMatch(/non-CodeForge icon/);
		expect(src).toMatch(/must run on macOS/);
	});

	it('macOS branding ships a CodeForge icns and apply-branding copies it into vscode', () => {
		const branding = fs.readFileSync(path.join(root, 'scripts/apply-branding.mjs'), 'utf8');
		expect(branding).toMatch(/resources\/icons\/mac\/code\.icns/);

		const icon = path.join(root, 'resources/icons/mac/code.icns');
		expect(fs.existsSync(icon)).toBe(true);
		const bytes = fs.readFileSync(icon);
		expect(bytes.subarray(0, 4).toString('ascii')).toBe('icns');
		expect(bytes.length).toBeGreaterThan(10_000);

		const vscodeDarwin = path.join(root, 'vscode', 'resources', 'darwin');
		if (!fs.existsSync(path.join(root, 'vscode', 'product.json'))) {
			return;
		}
		const result = spawnSync(process.execPath, [path.join(root, 'scripts/apply-branding.mjs')], {
			cwd: root,
			encoding: 'utf8',
		});
		expect(result.status).toBe(0);
		const destIcon = path.join(vscodeDarwin, 'code.icns');
		expect(fs.existsSync(destIcon)).toBe(true);
		expect(Buffer.compare(fs.readFileSync(destIcon), bytes)).toBe(0);
	});

	it('bundle-bench-runtime finds the CodeForge extension inside a macOS .app', () => {
		const portable = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-mac-app-'));
		const ext = path.join(
			portable,
			'CodeForge.app',
			'Contents',
			'Resources',
			'app',
			'extensions',
			'codeforge',
		);
		fs.mkdirSync(ext, { recursive: true });
		fs.writeFileSync(path.join(ext, 'package.json'), '{"name":"codeforge"}\n');

		const script = pathToFileURL(path.resolve(root, 'scripts/bundle-bench-runtime.mjs')).href;
		const runner = `
			import { findPackagedExtensionDir } from ${JSON.stringify(script)};
			const found = findPackagedExtensionDir(${JSON.stringify(portable)});
			if (found !== ${JSON.stringify(ext)}) {
				throw new Error('expected ' + ${JSON.stringify(ext)} + ', got ' + found);
			}
		`;
		const result = spawnSync(process.execPath, ['--input-type=module', '-e', runner], {
			encoding: 'utf8',
		});
		expect(result.status).toBe(0);
		expect(result.stderr).toBe('');
		fs.rmSync(portable, { recursive: true, force: true });
	});

	it('release workflow builds Windows, Linux, and macOS and publishes all three', () => {
		const workflow = fs.readFileSync(path.join(root, '.github/workflows/release.yml'), 'utf8');
		expect(workflow).toMatch(/vscode:package:win/);
		expect(workflow).toMatch(/vscode:package:linux/);
		expect(workflow).toMatch(/vscode:package:mac/);
		expect(workflow).toMatch(/name: codeforge-windows/);
		expect(workflow).toMatch(/name: codeforge-linux/);
		expect(workflow).toMatch(/codeforge-macos-\$\{\{ matrix\.arch \}\}/);
		expect(workflow).toMatch(/needs:\s*\[windows,\s*linux,\s*macos\]/);
		expect(workflow).toMatch(/macos-latest/);
		expect(workflow).toMatch(/macos-15-intel/);
		expect(workflow).toMatch(/wait-for-ci-macos/);
		expect(workflow).toMatch(/scripts\/release-macos-runner\.mjs wait-ci/);
		expect(workflow).toMatch(/GITHUB_TOKEN:\s*\$\{\{\s*github\.token\s*\}\}/);
		const setupBlocks = workflow.split('name: Setup Code-OSS');
		expect(setupBlocks.length).toBe(4);
		for (const block of setupBlocks.slice(1)) {
			const step = block.split(/\n      - name:/)[0];
			expect(step).toMatch(/GITHUB_TOKEN:\s*\$\{\{\s*github\.token\s*\}\}/);
		}
		expect(workflow).toMatch(/\*\.dmg/);
		expect(workflow).toMatch(/scripts\/publish-github-release\.mjs/);
		expect(workflow).not.toMatch(/softprops\/action-gh-release/);
		expect(workflow).not.toMatch(/needs:\s*\[windows,\s*linux\]/);
	});

	it('setup-vscode authenticates ripgrep downloads with GITHUB_TOKEN', () => {
		const src = fs.readFileSync(path.join(root, 'scripts/setup-vscode.mjs'), 'utf8');
		expect(src).toMatch(/GITHUB_TOKEN/);
		expect(src).toMatch(/GH_TOKEN/);
		expect(src).toMatch(/process\.env\.GITHUB_TOKEN = process\.env\.GH_TOKEN/);
	});

	it('package-macos refuses to run on Windows so a host tree cannot fake a Mac build', () => {
		if (process.platform === 'darwin') {
			return;
		}
		const result = spawnSync(process.execPath, [path.join(root, 'scripts/package-macos.mjs')], {
			cwd: root,
			encoding: 'utf8',
		});
		expect(result.status).not.toBe(0);
		expect(`${result.stderr}${result.stdout}`).toMatch(/must run on macOS/);
	});
});

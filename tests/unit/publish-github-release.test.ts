import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';

describe('GitHub Release publish contract', () => {
	const root = path.resolve(__dirname, '../..');
	const version = '0.3.5';

	function writeAsset(dir: string, name: string, size: number): void {
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(path.join(dir, name), Buffer.alloc(size, 1));
	}

	function makeArtifacts(complete: boolean): string {
		const artifacts = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-release-'));
		const windows = path.join(artifacts, 'windows');
		const linux = path.join(artifacts, 'linux');
		const macArm = path.join(artifacts, 'macos-arm64');
		const macX64 = path.join(artifacts, 'macos-x64');
		writeAsset(windows, `CodeForge-Setup-${version}-win32-x64.exe`, 1_000_000);
		if (complete) {
			writeAsset(windows, `CodeForge-${version}-win32-x64.zip`, 1_000_000);
		}
		writeAsset(windows, 'DISTRIBUTION.txt', 80);
		writeAsset(windows, 'README.txt', 80);
		writeAsset(linux, `CodeForge-${version}-linux-amd64.deb`, 1_000_000);
		writeAsset(linux, `CodeForge-${version}-linux-x64.tar.gz`, 1_000_000);
		writeAsset(linux, `CodeForge-${version}-linux-x64.zip`, 1_000_000);
		writeAsset(linux, 'README-linux.txt', 80);
		writeAsset(macArm, `CodeForge-${version}-darwin-arm64.dmg`, 1_000_000);
		writeAsset(macArm, `CodeForge-${version}-darwin-arm64.zip`, 1_000_000);
		writeAsset(macArm, 'README-macos-arm64.txt', 80);
		writeAsset(macX64, `CodeForge-${version}-darwin-x64.dmg`, 1_000_000);
		writeAsset(macX64, `CodeForge-${version}-darwin-x64.zip`, 1_000_000);
		writeAsset(macX64, 'README-macos-x64.txt', 80);
		return artifacts;
	}

	it('publish script uploads one asset at a time with clobber, timeout, and retries', () => {
		const src = fs.readFileSync(path.join(root, 'scripts/publish-github-release.mjs'), 'utf8');
		expect(src).toMatch(/'release', 'upload'/);
		expect(src).toMatch(/--clobber/);
		expect(src).toMatch(/MAX_ATTEMPTS/);
		expect(src).toMatch(/timed out/);
		expect(src).toMatch(/size mismatch after upload/);
		expect(src).toMatch(/for \(const file of files\)/);
		expect(src).not.toMatch(/Promise\.all/);
		expect(src).not.toMatch(/softprops\/action-gh-release/);
		expect(src).not.toMatch(/TODO|FIXME|TBD|placeholder|Coming soon|NotImplemented/);
	});

	it('dry-run refuses a tree that is missing the Windows portable zip', () => {
		const artifacts = makeArtifacts(false);
		const result = spawnSync(
			process.execPath,
			[
				path.join(root, 'scripts/publish-github-release.mjs'),
				'--dry-run',
				'--tag',
				`v${version}`,
				'--artifacts',
				artifacts,
			],
			{ cwd: root, encoding: 'utf8' },
		);
		expect(result.status).not.toBe(0);
		expect(`${result.stderr}${result.stdout}`).toMatch(/CodeForge-0\.3\.5-win32-x64\.zip/);
		fs.rmSync(artifacts, { recursive: true, force: true });
	});

	it('dry-run refuses a tiny fake installer instead of treating any file as a package', () => {
		const artifacts = makeArtifacts(true);
		writeAsset(path.join(artifacts, 'windows'), `CodeForge-Setup-${version}-win32-x64.exe`, 32);
		const result = spawnSync(
			process.execPath,
			[
				path.join(root, 'scripts/publish-github-release.mjs'),
				'--dry-run',
				'--tag',
				`v${version}`,
				'--artifacts',
				artifacts,
			],
			{ cwd: root, encoding: 'utf8' },
		);
		expect(result.status).not.toBe(0);
		expect(`${result.stderr}${result.stdout}`).toMatch(/too small/);
		fs.rmSync(artifacts, { recursive: true, force: true });
	});

	it('dry-run lists every required asset when the artifact tree is complete', () => {
		const artifacts = makeArtifacts(true);
		const result = spawnSync(
			process.execPath,
			[
				path.join(root, 'scripts/publish-github-release.mjs'),
				'--dry-run',
				'--tag',
				`v${version}`,
				'--artifacts',
				artifacts,
			],
			{ cwd: root, encoding: 'utf8' },
		);
		expect(result.status).toBe(0);
		expect(result.stdout).toMatch(/CodeForge-0\.3\.5-win32-x64\.zip/);
		expect(result.stdout).toMatch(/CodeForge-0\.3\.5-darwin-x64\.dmg/);
		expect(result.stdout).toMatch(/README-macos-arm64\.txt/);
		fs.rmSync(artifacts, { recursive: true, force: true });
	});

	it('required asset names cover Windows, Linux, and both Mac architectures', async () => {
		const script = pathToFileURL(path.resolve(root, 'scripts/publish-github-release.mjs')).href;
		const runner = `
			import { requiredAssetNames } from ${JSON.stringify(script)};
			const names = requiredAssetNames('0.3.5');
			if (names.length !== 14) throw new Error('expected 14 assets, got ' + names.length);
			if (!names.includes('CodeForge-0.3.5-win32-x64.zip')) throw new Error('missing windows zip');
		`;
		const result = spawnSync(process.execPath, ['--input-type=module', '-e', runner], {
			encoding: 'utf8',
		});
		expect(result.status).toBe(0);
		expect(result.stderr).toBe('');
	});

	it('release workflow publishes with the sequential upload script', () => {
		const workflow = fs.readFileSync(path.join(root, '.github/workflows/release.yml'), 'utf8');
		expect(workflow).toMatch(/scripts\/publish-github-release\.mjs/);
		expect(workflow).toMatch(/needs:\s*\[windows,\s*linux,\s*macos\]/);
		expect(workflow).not.toMatch(/softprops\/action-gh-release/);
		expect(workflow).toMatch(/actions\/checkout@v4/);
	});
});

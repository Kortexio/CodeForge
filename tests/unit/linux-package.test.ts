import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

describe('Linux packaging contract', () => {
	const root = path.resolve(__dirname, '../..');

	it('package-linux builds tar.gz, zip, and deb instead of only creating dist/', () => {
		const src = fs.readFileSync(path.join(root, 'scripts/package-linux.mjs'), 'utf8');
		expect(src).toMatch(/vscode-linux-x64/);
		expect(src).toMatch(/extensions',\s*'copilot'|extensions\/copilot/);
		expect(src).toMatch(/linux-x64\.tar\.gz/);
		expect(src).toMatch(/linux-x64\.zip/);
		expect(src).toMatch(/build-deb-linux\.mjs/);
		expect(src).toMatch(/linux-amd64\.deb/);
		expect(src).toMatch(/smoke-linux-package\.mjs/);
		expect(src).toMatch(/strip-release-secrets\.mjs/);
		expect(src).toMatch(/bundle-bench-runtime\.mjs/);
		expect(src).toMatch(/applicationName !== 'codeforge'/);
		expect(src).not.toMatch(/Optional next steps: build \.deb/);
		expect(src).not.toMatch(/Refusing stale/);

		const deb = fs.readFileSync(path.join(root, 'scripts/build-deb-linux.mjs'), 'utf8');
		expect(deb).toMatch(/dpkg-deb/);
		expect(deb).toMatch(/Maintainer: Kortexio|linuxBrand/);
		expect(deb).toMatch(/Copilot extension/);
		expect(deb).toMatch(/add-microsoft-repo/);
		expect(deb).not.toMatch(/vscode-linux-x64-build-deb/);
	});

	it('smoke refuses a dist folder that has no real binary, archives, or deb', () => {
		const src = fs.readFileSync(path.join(root, 'scripts/smoke-linux-package.mjs'), 'utf8');
		expect(src).toMatch(/missing portable binary/);
		expect(src).toMatch(/tar\.gz missing or too small/);
		expect(src).toMatch(/zip missing or too small/);
		expect(src).toMatch(/deb missing or too small/);
		expect(src).toMatch(/codeforge --version/);
		expect(src).toMatch(/did not print a version/);
		expect(src).toMatch(/Copilot extension/);
	});

	it('Linux branding overlays replace VS Code icon and Microsoft package metadata', () => {
		const branding = fs.readFileSync(path.join(root, 'scripts/apply-branding.mjs'), 'utf8');
		expect(branding).toMatch(/resources\/icons\/linux\/code\.png/);
		expect(branding).toMatch(/build\/linux\/debian\/control\.template/);
		expect(branding).toMatch(/build\/linux\/debian\/postinst\.template/);

		const icon = path.join(root, 'resources/icons/linux/code.png');
		expect(fs.existsSync(icon)).toBe(true);
		expect(fs.statSync(icon).size).toBeGreaterThan(10_000);
		const branded = fs.readFileSync(icon);
		const windows = fs.readFileSync(path.join(root, 'resources/icons/win/codeforge-512.png'));
		expect(Buffer.compare(branded, windows)).toBe(0);

		const control = fs.readFileSync(path.join(root, 'build/linux/debian/control.template'), 'utf8');
		expect(control).toMatch(/Maintainer: Kortexio/);
		expect(control).not.toMatch(/Microsoft/);
		expect(control).not.toMatch(/visualstudio\.com/);

		const postinst = fs.readFileSync(path.join(root, 'build/linux/debian/postinst.template'), 'utf8');
		expect(postinst).not.toMatch(/packages\.microsoft\.com/);
		expect(postinst).not.toMatch(/microsoft\.gpg/);
		expect(postinst).not.toMatch(/add-microsoft-repo/);
		expect(postinst).not.toMatch(/\r/);
		expect(fs.readFileSync(path.join(root, 'build/linux/debian/prerm.template'), 'utf8')).not.toMatch(/\r/);
		expect(fs.readFileSync(path.join(root, 'build/linux/debian/postrm.template'), 'utf8')).not.toMatch(/\r/);

		const appdata = fs.readFileSync(path.join(root, 'build/linux/code.appdata.xml'), 'utf8');
		expect(appdata).toMatch(/CodeForge/);
		expect(appdata).not.toMatch(/Visual Studio Code/);
		expect(appdata).not.toMatch(/code\.visualstudio\.com/);
	});

	it('apply-branding writes the Linux icon into vscode when the tree exists', () => {
		const vscodeLinux = path.join(root, 'vscode', 'resources', 'linux');
		if (!fs.existsSync(path.join(root, 'vscode', 'product.json'))) {
			return;
		}
		const result = spawnSync(process.execPath, [path.join(root, 'scripts/apply-branding.mjs')], {
			cwd: root,
			encoding: 'utf8',
		});
		expect(result.status).toBe(0);
		const destIcon = path.join(vscodeLinux, 'code.png');
		expect(fs.existsSync(destIcon)).toBe(true);
		expect(
			Buffer.compare(
				fs.readFileSync(destIcon),
				fs.readFileSync(path.join(root, 'resources/icons/linux/code.png')),
			),
		).toBe(0);
		const destControl = fs.readFileSync(path.join(vscodeLinux, 'debian', 'control.template'), 'utf8');
		expect(destControl).toMatch(/Maintainer: Kortexio/);
		expect(destControl).not.toMatch(/Microsoft Corporation/);
	});

	it('release workflow builds Windows and Linux and publishes both', () => {
		const workflow = fs.readFileSync(path.join(root, '.github/workflows/release.yml'), 'utf8');
		expect(workflow).toMatch(/vscode:package:win/);
		expect(workflow).toMatch(/vscode:package:linux/);
		expect(workflow).toMatch(/name: codeforge-windows/);
		expect(workflow).toMatch(/name: codeforge-linux/);
		expect(workflow).toMatch(/needs:\s*\[windows,\s*linux,\s*macos\]/);
		expect(workflow).toMatch(/linux-amd64\.deb|\*\.deb/);
		expect(workflow).toMatch(/README-linux\.txt|\*\.txt/);
		expect(workflow).toMatch(/scripts\/publish-github-release\.mjs/);
		expect(workflow).toMatch(/GITHUB_TOKEN:\s*\$\{\{\s*github\.token\s*\}\}/);
		expect(workflow).not.toMatch(/softprops\/action-gh-release/);
		expect(workflow).not.toMatch(/needs:\s*\[windows\]/);
	});

	it('package-linux refuses to run on Windows so a host tree cannot fake a Linux build', () => {
		if (process.platform === 'linux') {
			return;
		}
		const result = spawnSync(process.execPath, [path.join(root, 'scripts/package-linux.mjs')], {
			cwd: root,
			encoding: 'utf8',
		});
		expect(result.status).not.toBe(0);
		expect(`${result.stderr}${result.stdout}`).toMatch(/must run on Linux/);
	});
});

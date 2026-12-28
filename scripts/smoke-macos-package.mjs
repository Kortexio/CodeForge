/**
 * Verify a macOS CodeForge package is a real .app, not an empty dist folder.
 *
 * Usage:
 *   node scripts/smoke-macos-package.mjs --arch arm64
 *   node scripts/smoke-macos-package.mjs --arch x64 --skip-setup
 */

import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const skipSetup = process.argv.includes('--skip-setup');
const archFlag = process.argv.indexOf('--arch');
const arch = archFlag >= 0 ? process.argv[archFlag + 1] : process.arch === 'arm64' ? 'arm64' : 'x64';

const portableOut = path.join(root, `VSCode-darwin-${arch}`);
const distDir = path.join(root, 'dist', `codeforge-darwin-${arch}`);
const appPath = path.join(portableOut, 'CodeForge.app');
const brandedIcon = path.join(root, 'resources', 'icons', 'mac', 'code.icns');

function fail(message) {
	console.error(`macOS package smoke failed: ${message}`);
	process.exit(1);
}

function runCapture(cmd, args, opts = {}) {
	const result = spawnSync(cmd, args, {
		cwd: opts.cwd ?? root,
		encoding: 'utf8',
		env: process.env,
	});
	if (result.status !== 0) {
		fail(`${cmd} ${args.join(' ')} exited ${result.status}: ${result.stderr || result.stdout}`);
	}
	return `${result.stdout || ''}${result.stderr || ''}`;
}

if (process.platform !== 'darwin') {
	fail('smoke-macos-package.mjs must run on macOS');
}

if (arch !== 'arm64' && arch !== 'x64') {
	fail(`unsupported arch ${arch}`);
}

if (!fs.existsSync(appPath)) {
	fail(`missing app bundle ${appPath}`);
}

const binary = path.join(appPath, 'Contents', 'MacOS', 'CodeForge');
if (!fs.existsSync(binary)) {
	fail(`missing portable binary ${binary}`);
}

const resourcesApp = path.join(appPath, 'Contents', 'Resources', 'app');
const copilotDir = path.join(resourcesApp, 'extensions', 'copilot');
if (fs.existsSync(copilotDir)) {
	fail('portable tree still contains the Microsoft Copilot extension');
}

const codeforgeExt = path.join(resourcesApp, 'extensions', 'codeforge', 'package.json');
if (!fs.existsSync(codeforgeExt)) {
	fail('portable tree is missing the built-in CodeForge extension');
}

const productPath = path.join(resourcesApp, 'product.json');
if (!fs.existsSync(productPath)) {
	fail('portable tree is missing product.json');
}
const product = JSON.parse(fs.readFileSync(productPath, 'utf8'));
if (product.applicationName !== 'codeforge' || product.nameShort !== 'CodeForge') {
	fail(`product.json is not branded: applicationName=${product.applicationName} nameShort=${product.nameShort}`);
}
if (product.darwinBundleIdentifier !== 'com.kortexio.codeforge') {
	fail(`product.json darwinBundleIdentifier is ${product.darwinBundleIdentifier}`);
}

const plist = path.join(appPath, 'Contents', 'Info.plist');
const bundleId = runCapture('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIdentifier', plist]).trim();
const bundleName = runCapture('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleName', plist]).trim();
if (bundleId !== 'com.kortexio.codeforge') {
	fail(`Info.plist CFBundleIdentifier is ${bundleId}`);
}
if (bundleName !== 'CodeForge') {
	fail(`Info.plist CFBundleName is ${bundleName}`);
}

const packagedIcon = path.join(appPath, 'Contents', 'Resources', 'CodeForge.icns');
if (!fs.existsSync(packagedIcon)) {
	fail(`missing app icon ${packagedIcon}`);
}
if (!fs.existsSync(brandedIcon)) {
	fail(`branded icon missing at ${brandedIcon}`);
}
if (Buffer.compare(fs.readFileSync(packagedIcon), fs.readFileSync(brandedIcon)) !== 0) {
	fail('CodeForge.app still carries a non-CodeForge icon');
}

const zipPath = path.join(distDir, `CodeForge-${pkg.version}-darwin-${arch}.zip`);
if (!fs.existsSync(zipPath) || fs.statSync(zipPath).size < 1_000_000) {
	fail(`zip missing or too small: ${zipPath}`);
}
const zipList = runCapture('unzip', ['-l', zipPath]);
if (!/CodeForge\.app\//.test(zipList)) {
	fail('zip does not contain CodeForge.app');
}
if (zipList.includes('extensions/copilot/')) {
	fail('zip still contains the Copilot extension');
}

if (!skipSetup) {
	const dmgPath = path.join(distDir, `CodeForge-${pkg.version}-darwin-${arch}.dmg`);
	if (!fs.existsSync(dmgPath) || fs.statSync(dmgPath).size < 1_000_000) {
		fail(`dmg missing or too small: ${dmgPath}`);
	}
	fs.mkdirSync(path.join(root, '.cache'), { recursive: true });
	const mount = fs.mkdtempSync(path.join(root, '.cache', 'macos-dmg-smoke-'));
	try {
		runCapture('hdiutil', ['attach', dmgPath, '-nobrowse', '-readonly', '-mountpoint', mount]);
		const mountedApp = path.join(mount, 'CodeForge.app');
		if (!fs.existsSync(mountedApp)) {
			fail('.dmg does not contain CodeForge.app');
		}
		if (!fs.existsSync(path.join(mount, 'Applications'))) {
			fail('.dmg is missing the Applications shortcut');
		}
		const mountedCopilot = path.join(
			mountedApp,
			'Contents',
			'Resources',
			'app',
			'extensions',
			'copilot',
		);
		if (fs.existsSync(mountedCopilot)) {
			fail('.dmg still contains the Copilot extension');
		}
	} finally {
		spawnSync('hdiutil', ['detach', mount, '-quiet'], { encoding: 'utf8' });
		fs.rmSync(mount, { recursive: true, force: true });
	}
}

const cli = path.join(resourcesApp, 'bin', 'codeforge');
if (!fs.existsSync(cli)) {
	fail(`missing CLI launcher ${cli}`);
}
const version = spawnSync(cli, ['--version'], {
	encoding: 'utf8',
	env: process.env,
	timeout: 30_000,
});
if (version.status !== 0) {
	fail(`codeforge --version exited ${version.status}: ${version.stderr || version.stdout}`);
}
const versionText = `${version.stdout || ''}${version.stderr || ''}`.trim();
if (!/\d+\.\d+\.\d+/.test(versionText)) {
	fail(`codeforge --version did not print a version:\n${versionText}`);
}

console.log('macOS package smoke passed');
console.log(`  app: ${appPath}`);
console.log(`  version: ${versionText.split('\n')[0]}`);
console.log(`  zip: ${zipPath}`);
if (!skipSetup) {
	console.log(`  dmg: ${path.join(distDir, `CodeForge-${pkg.version}-darwin-${arch}.dmg`)}`);
}

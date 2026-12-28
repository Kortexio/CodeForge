/**
 * Verify a Linux CodeForge package is a real product tree, not an empty dist folder.
 *
 * Usage:
 *   node scripts/smoke-linux-package.mjs
 *   node scripts/smoke-linux-package.mjs --skip-setup
 */

import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const portableOut = path.join(root, 'VSCode-linux-x64');
const distDir = path.join(root, 'dist', 'codeforge-linux-x64');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const skipSetup = process.argv.includes('--skip-setup');

function fail(message) {
	console.error(`Linux package smoke failed: ${message}`);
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

if (process.platform !== 'linux') {
	fail('smoke-linux-package.mjs must run on Linux');
}

const binary = path.join(portableOut, 'codeforge');
if (!fs.existsSync(binary)) {
	fail(`missing portable binary ${binary}`);
}

const copilotDir = path.join(portableOut, 'resources', 'app', 'extensions', 'copilot');
if (fs.existsSync(copilotDir)) {
	fail('portable tree still contains the Microsoft Copilot extension');
}

const codeforgeExt = path.join(portableOut, 'resources', 'app', 'extensions', 'codeforge', 'package.json');
if (!fs.existsSync(codeforgeExt)) {
	fail('portable tree is missing the built-in CodeForge extension');
}

const productPath = path.join(portableOut, 'resources', 'app', 'product.json');
if (!fs.existsSync(productPath)) {
	fail('portable tree is missing product.json');
}
const product = JSON.parse(fs.readFileSync(productPath, 'utf8'));
if (product.applicationName !== 'codeforge' || product.nameShort !== 'CodeForge') {
	fail(`product.json is not branded: applicationName=${product.applicationName} nameShort=${product.nameShort}`);
}

const tarPath = path.join(distDir, `CodeForge-${pkg.version}-linux-x64.tar.gz`);
const zipPath = path.join(distDir, `CodeForge-${pkg.version}-linux-x64.zip`);
if (!fs.existsSync(tarPath) || fs.statSync(tarPath).size < 1_000_000) {
	fail(`tar.gz missing or too small: ${tarPath}`);
}
if (!fs.existsSync(zipPath) || fs.statSync(zipPath).size < 1_000_000) {
	fail(`zip missing or too small: ${zipPath}`);
}

const tarList = runCapture('tar', ['-tzf', tarPath]);
if (!tarList.split('\n').some((line) => line === './codeforge' || line === 'codeforge')) {
	fail('tar.gz does not contain the codeforge binary');
}
if (tarList.includes('extensions/copilot/')) {
	fail('tar.gz still contains the Copilot extension');
}

const zipList = runCapture('unzip', ['-l', zipPath]);
if (!/\bcodeforge\b/.test(zipList)) {
	fail('zip does not contain the codeforge binary');
}

if (!skipSetup) {
	const debPath = path.join(distDir, `CodeForge-${pkg.version}-linux-amd64.deb`);
	if (!fs.existsSync(debPath) || fs.statSync(debPath).size < 1_000_000) {
		fail(`deb missing or too small: ${debPath}`);
	}
	const info = runCapture('dpkg-deb', ['-I', debPath]);
	if (!/Package:\s*codeforge/.test(info)) {
		fail(`.deb Package is not codeforge:\n${info}`);
	}
	if (!new RegExp(`Version:\\s*${pkg.version.replace(/\./g, '\\.')}`).test(info)) {
		fail(`.deb Version is not ${pkg.version}:\n${info}`);
	}
	if (/Maintainer:.*Microsoft/i.test(info) || /visualstudio\.com/i.test(info)) {
		fail(`.deb still carries Microsoft / VS Code metadata:\n${info}`);
	}
	const contents = runCapture('dpkg-deb', ['-c', debPath]);
	if (!contents.includes('./usr/share/codeforge/codeforge') && !contents.includes('usr/share/codeforge/codeforge')) {
		fail('.deb does not contain usr/share/codeforge/codeforge');
	}
	if (contents.includes('extensions/copilot/')) {
		fail('.deb still contains the Copilot extension');
	}

	const extractDir = path.join(root, '.cache', 'linux-deb-smoke');
	fs.rmSync(extractDir, { recursive: true, force: true });
	fs.mkdirSync(extractDir, { recursive: true });
	runCapture('dpkg-deb', ['-R', debPath, extractDir]);
	const postinst = fs.readFileSync(path.join(extractDir, 'DEBIAN', 'postinst'), 'utf8');
	if (/packages\.microsoft\.com/i.test(postinst) || /microsoft\.gpg/i.test(postinst)) {
		fail('.deb postinst still registers the Microsoft apt repository');
	}
	if (postinst.includes('\r')) {
		fail('.deb postinst has CRLF line endings and will fail on Linux');
	}
	fs.rmSync(extractDir, { recursive: true, force: true });
}

const cli = path.join(portableOut, 'bin', 'codeforge');
if (!fs.existsSync(cli)) {
	fail(`missing CLI launcher ${cli}`);
}
const versionArgs = ['--version'];
let smokeUserData;
if (typeof process.getuid === 'function' && process.getuid() === 0) {
	// The Linux CLI refuses to start as root without these flags.
	fs.mkdirSync(path.join(root, '.cache'), { recursive: true });
	smokeUserData = fs.mkdtempSync(path.join(root, '.cache', 'linux-smoke-'));
	versionArgs.push('--no-sandbox', '--user-data-dir', smokeUserData);
}
const version = spawnSync(cli, versionArgs, {
	encoding: 'utf8',
	env: {
		...process.env,
		DONT_PROMPT_WSL_INSTALL: '1',
	},
	timeout: 30_000,
});
if (smokeUserData) {
	fs.rmSync(smokeUserData, { recursive: true, force: true });
}
if (version.status !== 0) {
	fail(`codeforge --version exited ${version.status}: ${version.stderr || version.stdout}`);
}
const versionText = `${version.stdout || ''}${version.stderr || ''}`.trim();
if (!/\d+\.\d+\.\d+/.test(versionText)) {
	fail(`codeforge --version did not print a version:\n${versionText}`);
}

console.log('Linux package smoke passed');
console.log(`  binary: ${binary}`);
console.log(`  version: ${versionText.split('\n')[0]}`);
console.log(`  tar.gz: ${tarPath}`);
console.log(`  zip: ${zipPath}`);
if (!skipSetup) {
	console.log(`  deb: ${path.join(distDir, `CodeForge-${pkg.version}-linux-amd64.deb`)}`);
}

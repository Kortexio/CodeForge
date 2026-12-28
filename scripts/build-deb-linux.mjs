/**
 * Build the CodeForge Debian package from the Linux portable folder.
 *
 * gulp vscode-linux-x64-prepare-deb expects Microsoft tunnel binaries and
 * scans musl native modules that a glibc .deb cannot satisfy. This script
 * packages the branded portable tree with CodeForge maintainer metadata.
 *
 * Usage:
 *   node scripts/build-deb-linux.mjs
 */

import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const portableOut = path.join(root, 'VSCode-linux-x64');
const distDir = path.join(root, 'dist', 'codeforge-linux-x64');
const linuxRes = path.join(root, 'vscode', 'resources', 'linux');
const linuxBrand = path.join(root, 'build', 'linux');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

const DEB_DEPENDS = [
	'ca-certificates',
	'libasound2t64 | libasound2',
	'libatk-bridge2.0-0t64 | libatk-bridge2.0-0',
	'libatk1.0-0t64 | libatk1.0-0',
	'libatspi2.0-0t64 | libatspi2.0-0',
	'libc6',
	'libcairo2',
	'libcups2t64 | libcups2',
	'libcurl3-gnutls | libcurl4',
	'libdbus-1-3',
	'libdrm2',
	'libexpat1',
	'libgbm1',
	'libglib2.0-0t64 | libglib2.0-0',
	'libgtk-3-0t64 | libgtk-3-0',
	'libnspr4',
	'libnss3',
	'libpango-1.0-0',
	'libstdc++6',
	'libudev1',
	'libx11-6',
	'libxcb1',
	'libxcomposite1',
	'libxdamage1',
	'libxext6',
	'libxfixes3',
	'libxkbcommon0',
	'libxkbfile1',
	'libxrandr2',
	'libxshmfence1',
	'xdg-utils',
].join(', ');

const DEB_RECOMMENDS = ['libvulkan1', 'bubblewrap', 'socat'].join(', ');

function fail(message) {
	console.error(message);
	process.exit(1);
}

function run(cmd, args, opts = {}) {
	const result = spawnSync(cmd, args, {
		cwd: opts.cwd ?? root,
		encoding: 'utf8',
		stdio: opts.stdio ?? 'inherit',
	});
	if (result.status !== 0) {
		fail(`${cmd} ${args.join(' ')} exited with ${result.status}`);
	}
	return result;
}

function rmrf(target) {
	if (fs.existsSync(target)) {
		fs.rmSync(target, { recursive: true, force: true });
	}
}

function replaceAll(text, replacements) {
	let out = text;
	for (const [from, to] of Object.entries(replacements)) {
		out = out.split(from).join(to);
	}
	return out;
}

function writeReplaced(src, dest, replacements, mode) {
	if (!fs.existsSync(src)) {
		fail(`Missing Linux packaging template: ${src}`);
	}
	fs.mkdirSync(path.dirname(dest), { recursive: true });
	const text = replaceAll(fs.readFileSync(src, 'utf8'), replacements).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
	fs.writeFileSync(dest, text, 'utf8');
	if (mode) fs.chmodSync(dest, mode);
}

if (process.platform !== 'linux') {
	fail('build-deb-linux.mjs must run on Linux');
}

const binary = path.join(portableOut, 'codeforge');
if (!fs.existsSync(binary)) {
	fail(`Portable build missing at ${binary}`);
}

const productPath = path.join(portableOut, 'resources', 'app', 'product.json');
if (!fs.existsSync(productPath)) {
	fail(`Portable product.json missing at ${productPath}`);
}
const product = JSON.parse(fs.readFileSync(productPath, 'utf8'));
if (product.applicationName !== 'codeforge' || product.nameShort !== 'CodeForge') {
	fail('Portable product.json is not branded as CodeForge');
}
if (fs.existsSync(path.join(portableOut, 'resources', 'app', 'extensions', 'copilot'))) {
	fail('Refusing to package a .deb that still contains the Copilot extension');
}

const replacements = {
	'@@NAME_LONG@@': product.nameLong,
	'@@NAME_SHORT@@': product.nameShort,
	'@@NAME@@': product.applicationName,
	'@@EXEC@@': `/usr/share/${product.applicationName}/${product.applicationName}`,
	'@@ICON@@': product.linuxIconName,
	'@@URLPROTOCOL@@': product.urlProtocol,
	'@@LICENSE@@': product.licenseName || 'MIT',
	'@@APPNAME@@': product.applicationName,
	'@@VERSION@@': pkg.version,
	'@@ARCHITECTURE@@': 'amd64',
	'@@DEPENDS@@': DEB_DEPENDS,
	'@@RECOMMENDS@@': DEB_RECOMMENDS,
};

const stage = path.join(root, '.cache', 'linux-deb-stage');
rmrf(stage);
const appDir = path.join(stage, 'usr', 'share', product.applicationName);
fs.mkdirSync(appDir, { recursive: true });
run('cp', ['-a', `${portableOut}/.`, appDir]);

const chromeSandbox = path.join(appDir, 'chrome-sandbox');
if (fs.existsSync(chromeSandbox)) {
	fs.chmodSync(chromeSandbox, 0o4755);
}

writeReplaced(
	path.join(linuxBrand, 'code.desktop'),
	path.join(stage, 'usr', 'share', 'applications', `${product.applicationName}.desktop`),
	replacements,
);
writeReplaced(
	path.join(linuxBrand, 'code-url-handler.desktop'),
	path.join(stage, 'usr', 'share', 'applications', `${product.applicationName}-url-handler.desktop`),
	replacements,
);
writeReplaced(
	path.join(linuxBrand, 'code.appdata.xml'),
	path.join(stage, 'usr', 'share', 'appdata', `${product.applicationName}.appdata.xml`),
	replacements,
);
writeReplaced(
	path.join(linuxRes, 'code-workspace.xml'),
	path.join(stage, 'usr', 'share', 'mime', 'packages', `${product.applicationName}-workspace.xml`),
	replacements,
);

const iconSrc = path.join(root, 'resources', 'icons', 'linux', 'code.png');
if (!fs.existsSync(iconSrc)) {
	fail('Branded Linux icon missing at resources/icons/linux/code.png');
}
const iconDest = path.join(stage, 'usr', 'share', 'pixmaps', `${product.linuxIconName}.png`);
fs.mkdirSync(path.dirname(iconDest), { recursive: true });
fs.copyFileSync(iconSrc, iconDest);

const bashSrc = path.join(root, 'vscode', 'resources', 'completions', 'bash', 'code');
const zshSrc = path.join(root, 'vscode', 'resources', 'completions', 'zsh', '_code');
writeReplaced(
	bashSrc,
	path.join(stage, 'usr', 'share', 'bash-completion', 'completions', product.applicationName),
	replacements,
);
writeReplaced(
	zshSrc,
	path.join(stage, 'usr', 'share', 'zsh', 'vendor-completions', `_${product.applicationName}`),
	replacements,
);

const installedSize = spawnSync('du', ['-sk', stage], { encoding: 'utf8' });
if (installedSize.status !== 0) {
	fail('du failed while computing Installed-Size');
}
replacements['@@INSTALLEDSIZE@@'] = installedSize.stdout.trim().split(/\s+/)[0];

writeReplaced(
	path.join(linuxBrand, 'debian', 'control.template'),
	path.join(stage, 'DEBIAN', 'control'),
	replacements,
);
writeReplaced(
	path.join(linuxBrand, 'debian', 'postinst.template'),
	path.join(stage, 'DEBIAN', 'postinst'),
	replacements,
	0o755,
);
writeReplaced(
	path.join(linuxBrand, 'debian', 'prerm.template'),
	path.join(stage, 'DEBIAN', 'prerm'),
	replacements,
	0o755,
);
writeReplaced(
	path.join(linuxBrand, 'debian', 'postrm.template'),
	path.join(stage, 'DEBIAN', 'postrm'),
	replacements,
	0o755,
);

const control = fs.readFileSync(path.join(stage, 'DEBIAN', 'control'), 'utf8');
if (/Microsoft|visualstudio\.com/i.test(control)) {
	fail('Debian control still carries Microsoft / VS Code metadata');
}
const postinst = fs.readFileSync(path.join(stage, 'DEBIAN', 'postinst'), 'utf8');
if (/packages\.microsoft\.com|microsoft\.gpg|add-microsoft-repo/i.test(postinst)) {
	fail('Debian postinst still registers the Microsoft apt repository');
}

fs.mkdirSync(distDir, { recursive: true });
const debPath = path.join(distDir, `CodeForge-${pkg.version}-linux-amd64.deb`);
rmrf(debPath);
run('fakeroot', ['dpkg-deb', '-Zxz', '-b', stage, debPath]);
if (!fs.existsSync(debPath)) {
	fail(`Debian package missing at ${debPath}`);
}

console.log(`Debian package → ${debPath}`);

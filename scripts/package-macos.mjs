/**
 * Build an installable macOS CodeForge product from Code-OSS.
 *
 * Steps:
 * 1. Sync AI extension as built-in
 * 2. Apply branding + patches
 * 3. gulp vscode-darwin-<arch>  → .app bundle
 * 4. Strip Microsoft Copilot (CodeForge ships its own AI)
 * 5. Zip the .app
 * 6. Build a .dmg (primary installable artifact)
 * 7. Copy artifacts into dist/codeforge-darwin-<arch>/
 *
 * Must run on macOS. Native modules cannot be reused from a Windows or Linux
 * vscode/node_modules tree. The target arch must match the host.
 *
 * Flags:
 *   --arm64 / --x64   target architecture (default: host arch)
 *   --skip-setup      only produce the .app + zip (no .dmg)
 *   --setup-only      skip gulp package; only zip/dmg (requires prior package)
 */

import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const vscodeDir = path.join(root, 'vscode');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

const skipSetup = process.argv.includes('--skip-setup');
const setupOnly = process.argv.includes('--setup-only');
const arch = process.argv.includes('--x64')
	? 'x64'
	: process.argv.includes('--arm64')
		? 'arm64'
		: process.arch === 'arm64'
			? 'arm64'
			: 'x64';

const portableOut = path.join(path.dirname(vscodeDir), `VSCode-darwin-${arch}`);
const distDir = path.join(root, 'dist', `codeforge-darwin-${arch}`);
const appName = 'CodeForge.app';

function run(cmd, args, opts = {}) {
	return new Promise((resolve, reject) => {
		console.log(`\n> ${cmd} ${args.join(' ')}\n`);
		const child = spawn(cmd, args, {
			cwd: opts.cwd ?? root,
			stdio: 'inherit',
			shell: false,
			env: {
				...process.env,
				...opts.env,
			},
		});
		child.on('exit', (code) => {
			if (code === 0) resolve();
			else reject(new Error(`${cmd} ${args.join(' ')} exited with ${code}`));
		});
		child.on('error', reject);
	});
}

function rmrf(target) {
	if (fs.existsSync(target)) {
		fs.rmSync(target, { recursive: true, force: true });
	}
}

function commandExists(name) {
	const paths = (process.env.PATH || '').split(path.delimiter);
	return paths.some((dir) => fs.existsSync(path.join(dir, name)));
}

function findApp() {
	if (!fs.existsSync(portableOut)) return null;
	const preferred = [
		appName,
		'CodeForge - AI-Native Code Editor.app',
		'Code - OSS.app',
		'Visual Studio Code.app',
	];
	for (const name of preferred) {
		const candidate = path.join(portableOut, name);
		if (fs.existsSync(candidate)) return candidate;
	}
	const hit = fs.readdirSync(portableOut).find((name) => name.endsWith('.app'));
	return hit ? path.join(portableOut, hit) : null;
}

function appResources(appPath) {
	return path.join(appPath, 'Contents', 'Resources', 'app');
}

function plistBuddy(plist, command) {
	return run('/usr/libexec/PlistBuddy', ['-c', command, plist]);
}

async function brandAppBundle(appPath) {
	const dest = path.join(portableOut, appName);
	if (appPath !== dest) {
		rmrf(dest);
		fs.renameSync(appPath, dest);
		console.log(`Renamed ${path.basename(appPath)} → ${appName}`);
	}

	const plist = path.join(dest, 'Contents', 'Info.plist');
	if (!fs.existsSync(plist)) {
		throw new Error(`Info.plist missing at ${plist}`);
	}
	await plistBuddy(plist, 'Set :CFBundleName CodeForge');
	try {
		await plistBuddy(plist, 'Set :CFBundleDisplayName CodeForge');
	} catch {
		await plistBuddy(plist, 'Add :CFBundleDisplayName string CodeForge');
	}
	await plistBuddy(plist, 'Set :CFBundleIdentifier com.kortexio.codeforge');
	try {
		await plistBuddy(plist, 'Set :NSHumanReadableCopyright Copyright © 2026 Kortexio. MIT License.');
	} catch {
		await plistBuddy(plist, 'Add :NSHumanReadableCopyright string Copyright © 2026 Kortexio. MIT License.');
	}

	const macOsDir = path.join(dest, 'Contents', 'MacOS');
	const brandedExe = path.join(macOsDir, 'CodeForge');
	if (!fs.existsSync(brandedExe) && fs.existsSync(macOsDir)) {
		const hit = fs.readdirSync(macOsDir).find((name) => !name.startsWith('.'));
		if (hit) {
			fs.renameSync(path.join(macOsDir, hit), brandedExe);
			console.log(`Renamed MacOS/${hit} → CodeForge`);
		}
	}

	const binDir = path.join(appResources(dest), 'bin');
	if (fs.existsSync(binDir)) {
		const launcher = path.join(binDir, 'codeforge');
		if (!fs.existsSync(launcher)) {
			const legacy = ['code', 'code-oss'].map((name) => path.join(binDir, name)).find((p) => fs.existsSync(p));
			if (legacy) {
				fs.renameSync(legacy, launcher);
				console.log(`Renamed CLI ${path.basename(legacy)} → codeforge`);
			}
		}
		if (fs.existsSync(launcher)) {
			fs.chmodSync(launcher, 0o755);
		}
	}

	const packagedIcon = path.join(dest, 'Contents', 'Resources', 'CodeForge.icns');
	const brandedIcon = path.join(root, 'resources', 'icons', 'mac', 'code.icns');
	if (fs.existsSync(packagedIcon) && fs.existsSync(brandedIcon)) {
		fs.copyFileSync(brandedIcon, packagedIcon);
	}
	const electronIcon = path.join(dest, 'Contents', 'Resources', 'electron.icns');
	if (fs.existsSync(electronIcon) && fs.existsSync(brandedIcon)) {
		fs.copyFileSync(brandedIcon, electronIcon);
	}

	return dest;
}

if (process.platform !== 'darwin') {
	console.error('macOS packaging must run on macOS.');
	process.exit(1);
}

if (process.arch !== arch) {
	console.error(`macOS packaging for ${arch} must run on a ${arch} host (this host is ${process.arch}).`);
	process.exit(1);
}

if (!fs.existsSync(vscodeDir)) {
	console.error('vscode/ not found. Run: npm run vscode:setup');
	process.exit(1);
}

console.log(`=== CodeForge macOS package (${arch}) ===`);

if (!setupOnly) {
	await run('node', ['scripts/sync-builtin-extension.mjs']);
	await run('node', ['scripts/apply-branding.mjs']);
	await run('node', ['scripts/apply-vscode-patches.mjs']);
	if (fs.existsSync(path.join(vscodeDir, 'node_modules'))) {
		console.log('Pruning stripped vendor AI packages from vscode/node_modules...');
		await run('npm', ['prune', '--legacy-peer-deps'], { cwd: vscodeDir });
	}

	await run('npx', ['gulp', `vscode-darwin-${arch}`], {
		cwd: vscodeDir,
		env: {
			NODE_OPTIONS: process.env.NODE_OPTIONS || '--max-old-space-size=6144',
		},
	});
	if (!findApp()) {
		throw new Error(`Portable .app missing at ${portableOut} after gulp`);
	}
	const productAfter = path.join(appResources(findApp()), 'product.json');
	if (!fs.existsSync(productAfter)) {
		throw new Error(`Portable product.json missing at ${productAfter} after gulp`);
	}
	const packagedProduct = JSON.parse(fs.readFileSync(productAfter, 'utf8'));
	if (packagedProduct.applicationName !== 'codeforge' || packagedProduct.nameShort !== 'CodeForge') {
		throw new Error(
			`Portable product.json is not branded after gulp: applicationName=${packagedProduct.applicationName} nameShort=${packagedProduct.nameShort}`,
		);
	}
}

const foundApp = findApp();
if (!foundApp) {
	console.error(`Portable .app missing at ${portableOut}`);
	process.exit(1);
}

const appPath = await brandAppBundle(foundApp);
console.log(`Found app bundle: ${path.basename(appPath)}`);

await run('node', ['scripts/bundle-bench-runtime.mjs', '--root', portableOut]);

const copilotDir = path.join(appResources(appPath), 'extensions', 'copilot');
if (fs.existsSync(copilotDir)) {
	console.log('Removing built-in Microsoft Copilot extension...');
	rmrf(copilotDir);
}

await run('node', ['scripts/strip-release-secrets.mjs', '--root', portableOut]);

fs.mkdirSync(distDir, { recursive: true });

const zipName = `CodeForge-${pkg.version}-darwin-${arch}.zip`;
const zipPath = path.join(distDir, zipName);
rmrf(zipPath);
if (!commandExists('ditto')) {
	throw new Error('ditto is required to produce the macOS zip');
}
console.log(`\nCreating ${zipName} ...`);
await run('ditto', ['-c', '-k', '--keepParent', appPath, zipPath]);

fs.writeFileSync(
	path.join(distDir, `README-macos-${arch}.txt`),
	`CodeForge ${pkg.version} (macOS ${arch})

DISTRIBUTION (recommended):
  CodeForge-${pkg.version}-darwin-${arch}.dmg
  Open the disk image and drag CodeForge.app to Applications.

ZIP:
  Extract CodeForge-${pkg.version}-darwin-${arch}.zip
  Open CodeForge.app

Unsigned build:
  Gatekeeper may block the first launch. Right-click CodeForge.app → Open.

AI:
  Activity bar → AI
  Command Palette → "CodeForge AI: Settings"
`,
	'utf8',
);

let dmgPath = null;
if (!skipSetup) {
	if (!commandExists('hdiutil')) {
		throw new Error('hdiutil is required to build the macOS .dmg');
	}
	const stage = path.join(root, '.cache', `macos-dmg-stage-${arch}`);
	rmrf(stage);
	fs.mkdirSync(stage, { recursive: true });
	await run('ditto', [appPath, path.join(stage, appName)]);
	fs.symlinkSync('/Applications', path.join(stage, 'Applications'));
	dmgPath = path.join(distDir, `CodeForge-${pkg.version}-darwin-${arch}.dmg`);
	rmrf(dmgPath);
	console.log(`\nCreating ${path.basename(dmgPath)} ...`);
	await run('hdiutil', [
		'create',
		'-volname',
		'CodeForge',
		'-srcfolder',
		stage,
		'-ov',
		'-format',
		'UDZO',
		dmgPath,
	]);
	rmrf(stage);
	if (!fs.existsSync(dmgPath)) {
		throw new Error(`Disk image missing at ${dmgPath}`);
	}
}

await run('node', ['scripts/smoke-macos-package.mjs', '--arch', arch, ...(skipSetup ? ['--skip-setup'] : [])]);

console.log('\n=== Done ===');
console.log(`App:       ${appPath}`);
console.log(`ZIP:       ${zipPath}`);
if (dmgPath) console.log(`Installer: ${dmgPath}`);
else console.log(`Artifacts: ${distDir}`);

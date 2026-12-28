/**
 * Build an installable Linux CodeForge product from Code-OSS.
 *
 * Steps:
 * 1. Sync AI extension as built-in
 * 2. Apply branding + patches
 * 3. gulp vscode-linux-x64  → portable app folder
 * 4. Strip Microsoft Copilot (CodeForge ships its own AI)
 * 5. tar.gz + zip portable app
 * 6. Build .deb (primary installable artifact)
 * 7. Copy artifacts into dist/codeforge-linux-x64/
 *
 * Must run on Linux (WSL or a Linux host). Native modules cannot be reused
 * from a Windows vscode/node_modules tree.
 *
 * Flags:
 *   --skip-setup   only produce portable folder + tar.gz + zip (no .deb)
 *   --setup-only   skip gulp package; only archive/deb (requires prior package)
 */

import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const vscodeDir = path.join(root, 'vscode');
const portableOut = path.join(path.dirname(vscodeDir), 'VSCode-linux-x64');
const distDir = path.join(root, 'dist', 'codeforge-linux-x64');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

const skipSetup = process.argv.includes('--skip-setup');
const setupOnly = process.argv.includes('--setup-only');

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

function findBinary() {
	const preferred = ['codeforge', 'code-oss', 'code'];
	for (const name of preferred) {
		const p = path.join(portableOut, name);
		if (fs.existsSync(p)) return p;
	}
	return null;
}

/** Ensure portable launcher is codeforge, even if an older brand leaked through. */
function ensureCodeForgeBinary() {
	const target = path.join(portableOut, 'codeforge');
	for (const legacy of ['code-oss', 'code', 'opencodeide']) {
		const from = path.join(portableOut, legacy);
		if (!fs.existsSync(from)) continue;
		if (fs.existsSync(target)) {
			fs.rmSync(from, { force: true });
			console.log(`Removed legacy executable ${legacy}`);
		} else {
			fs.renameSync(from, target);
			console.log(`Renamed ${legacy} → codeforge`);
		}
	}

	const chromeSandbox = path.join(portableOut, 'chrome-sandbox');
	if (fs.existsSync(chromeSandbox)) {
		try {
			fs.chmodSync(chromeSandbox, 0o4755);
		} catch (err) {
			console.warn(`Could not chmod chrome-sandbox: ${err.message || err}`);
		}
	}

	const binDir = path.join(portableOut, 'bin');
	if (fs.existsSync(binDir)) {
		const launcher = path.join(binDir, 'codeforge');
		if (!fs.existsSync(launcher)) {
			const legacyBin = ['code-oss', 'code'].map((n) => path.join(binDir, n)).find((p) => fs.existsSync(p));
			if (legacyBin) {
				fs.renameSync(legacyBin, launcher);
			}
		}
	}
}

if (process.platform !== 'linux') {
	console.error('Linux packaging must run on Linux (WSL or a Linux host).');
	process.exit(1);
}

if (!fs.existsSync(vscodeDir)) {
	console.error('vscode/ not found. Run: npm run vscode:setup');
	process.exit(1);
}

console.log('=== CodeForge Linux package ===');

if (!setupOnly) {
	await run('node', ['scripts/sync-builtin-extension.mjs']);
	await run('node', ['scripts/apply-branding.mjs']);
	await run('node', ['scripts/apply-vscode-patches.mjs']);
	if (fs.existsSync(path.join(vscodeDir, 'node_modules'))) {
		console.log('Pruning stripped vendor AI packages from vscode/node_modules...');
		await run('npm', ['prune', '--legacy-peer-deps'], { cwd: vscodeDir });
	}

	await run('npx', ['gulp', 'vscode-linux-x64'], {
		cwd: vscodeDir,
		env: {
			NODE_OPTIONS: process.env.NODE_OPTIONS || '--max-old-space-size=8192',
		},
	});
	const binaryAfter = findBinary();
	if (!binaryAfter) {
		throw new Error(`Portable build missing at ${portableOut} after gulp`);
	}
	// Linux Electron packaging stamps binaries at the epoch for reproducibility,
	// so freshness is the branded product.json written by this gulp run.
	const productAfter = path.join(portableOut, 'resources', 'app', 'product.json');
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

const binary = findBinary();
if (!binary) {
	console.error(`Portable build missing at ${portableOut}`);
	process.exit(1);
}
ensureCodeForgeBinary();
const finalBinary = findBinary();
console.log(`Found executable: ${path.basename(finalBinary ?? binary)}`);

await run('node', ['scripts/bundle-bench-runtime.mjs', '--root', portableOut]);

const copilotDir = path.join(portableOut, 'resources', 'app', 'extensions', 'copilot');
if (fs.existsSync(copilotDir)) {
	console.log('Removing built-in Microsoft Copilot extension...');
	rmrf(copilotDir);
}

await run('node', ['scripts/strip-release-secrets.mjs', '--root', portableOut]);

fs.mkdirSync(distDir, { recursive: true });

const tarName = `CodeForge-${pkg.version}-linux-x64.tar.gz`;
const tarPath = path.join(distDir, tarName);
rmrf(tarPath);
console.log(`\nCreating ${tarName} ...`);
await run('tar', ['-czf', tarPath, '-C', portableOut, '.']);

const zipName = `CodeForge-${pkg.version}-linux-x64.zip`;
const zipPath = path.join(distDir, zipName);
rmrf(zipPath);
if (!commandExists('zip')) {
	throw new Error('zip is required to produce the Linux portable archive');
}
console.log(`\nCreating ${zipName} ...`);
await run('zip', ['-r', '-q', zipPath, '.'], { cwd: portableOut });

fs.writeFileSync(
	path.join(distDir, 'README-linux.txt'),
	`CodeForge ${pkg.version} (Linux x64)

DISTRIBUTION (recommended):
  CodeForge-${pkg.version}-linux-amd64.deb
  sudo apt install ./CodeForge-${pkg.version}-linux-amd64.deb

Portable:
  Extract CodeForge-${pkg.version}-linux-x64.tar.gz
  Run: ./codeforge

ZIP:
  Extract CodeForge-${pkg.version}-linux-x64.zip
  Run: ./codeforge

AI:
  Activity bar → AI
  Command Palette → "CodeForge AI: Settings"
`,
	'utf8',
);

let debPath = null;
if (!skipSetup) {
	if (!commandExists('fakeroot') || !commandExists('dpkg-deb')) {
		throw new Error('fakeroot and dpkg-deb are required to build the Linux .deb');
	}
	await run('node', ['scripts/build-deb-linux.mjs']);
	debPath = path.join(distDir, `CodeForge-${pkg.version}-linux-amd64.deb`);
	if (!fs.existsSync(debPath)) {
		throw new Error(`Debian package missing at ${debPath}`);
	}
}

await run('node', ['scripts/smoke-linux-package.mjs', ...(skipSetup ? ['--skip-setup'] : [])]);

console.log('\n=== Done ===');
console.log(`Portable:  ${portableOut}`);
console.log(`TAR.GZ:    ${tarPath}`);
console.log(`ZIP:       ${zipPath}`);
if (debPath) console.log(`Installer: ${debPath}`);
else console.log(`Artifacts: ${distDir}`);

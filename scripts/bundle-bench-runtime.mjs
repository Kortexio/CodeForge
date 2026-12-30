/**
 * Copy the tsc extension output and the npm modules the headless bench
 * requires into a packaged CodeForge tree.
 *
 * The installer ships dist/extension.js (esbuild). The calibrate suite loads
 * individual files from out/ (tsc) plus require('ajv').
 *
 *   node scripts/bundle-bench-runtime.mjs --root VSCode-win32-x64
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcExt = path.join(root, 'extensions', 'codeforge');
const srcNm = path.join(srcExt, 'node_modules');

function arg(name) {
	const i = process.argv.indexOf(name);
	return i >= 0 ? process.argv[i + 1] : undefined;
}

function copyPackage(name, fromNm, destNm, seen) {
	if (seen.has(name)) return;
	const src = path.join(fromNm, name);
	if (!fs.existsSync(path.join(src, 'package.json'))) {
		throw new Error(`bench runtime missing package ${name} under ${fromNm}`);
	}
	seen.add(name);
	fs.cpSync(src, path.join(destNm, name), { recursive: true });
	const pkg = JSON.parse(fs.readFileSync(path.join(src, 'package.json'), 'utf8'));
	for (const dep of Object.keys(pkg.dependencies || {})) {
		const nested = path.join(src, 'node_modules');
		const next = fs.existsSync(path.join(nested, dep, 'package.json')) ? nested : fromNm;
		copyPackage(dep, next, destNm, seen);
	}
}

/**
 * Runtime packages the Windows zip and installer must contain.
 * Playwright stays external to the esbuild bundle. The vscode mock used by
 * the headless calibrate suite requires minimatch.
 */
export const BUNDLED_RUNTIME_PACKAGES = ['ajv', 'playwright', 'minimatch'];

/** Selftests ship fixture tokens (sk-…, ghp_…) and are not part of the product. */
export function isBenchSelftestOutput(filePath) {
	return /\.selftest\.js(\.map)?$/i.test(filePath);
}

export function copyBundledRuntime(fromNm, destNm) {
	fs.mkdirSync(destNm, { recursive: true });
	const seen = new Set();
	for (const name of BUNDLED_RUNTIME_PACKAGES) {
		copyPackage(name, fromNm, destNm, seen);
	}
	return seen;
}

/** Download Chromium into the packaged extension so the zip does not depend on a later install. */
export function installPackagedChromium(extDest) {
	const cli = path.join(extDest, 'node_modules', 'playwright', 'cli.js');
	if (!fs.existsSync(cli)) {
		throw new Error(`playwright cli missing at ${cli}`);
	}
	const result = spawnSync(process.execPath, [cli, 'install', 'chromium'], {
		cwd: extDest,
		stdio: 'inherit',
		env: {
			...process.env,
			ELECTRON_RUN_AS_NODE: '1',
			PLAYWRIGHT_BROWSERS_PATH: '0',
		},
	});
	if (result.status !== 0) {
		throw new Error(`playwright install chromium exited ${result.status}`);
	}
}

export function copyBenchOut(outSrc, outDest) {
	fs.rmSync(outDest, { recursive: true, force: true });
	fs.cpSync(outSrc, outDest, {
		recursive: true,
		filter: (src) => !isBenchSelftestOutput(src),
	});
}

export function findPackagedExtensionDir(portableRoot) {
	const direct = path.join(portableRoot, 'resources', 'app', 'extensions', 'codeforge');
	if (fs.existsSync(direct)) return direct;
	const nestedApp = path.join(portableRoot, 'Contents', 'Resources', 'app', 'extensions', 'codeforge');
	if (fs.existsSync(nestedApp)) return nestedApp;
	if (fs.existsSync(portableRoot)) {
		for (const name of fs.readdirSync(portableRoot)) {
			if (!name.endsWith('.app')) continue;
			const candidate = path.join(
				portableRoot,
				name,
				'Contents',
				'Resources',
				'app',
				'extensions',
				'codeforge',
			);
			if (fs.existsSync(candidate)) return candidate;
		}
	}
	return direct;
}

export function bundleBenchRuntime(portableRoot) {
	const extDest = findPackagedExtensionDir(portableRoot);
	if (!fs.existsSync(extDest)) {
		throw new Error(`packaged extension missing at ${extDest}`);
	}
	const tsc = spawnSync(
		process.execPath,
		[path.join(root, 'node_modules', 'typescript', 'lib', 'tsc.js'), '-p', path.join(srcExt, 'tsconfig.json')],
		{ cwd: root, stdio: 'inherit' }
	);
	if (tsc.status !== 0) {
		throw new Error(`tsc exited ${tsc.status}`);
	}
	const outSrc = path.join(srcExt, 'out');
	const agentLoop = path.join(outSrc, 'agent', 'agentLoop.js');
	if (!fs.existsSync(agentLoop)) {
		throw new Error(`tsc did not write ${agentLoop}`);
	}
	const outDest = path.join(extDest, 'out');
	copyBenchOut(outSrc, outDest);
	const shippedSelftest = path.join(outDest, 'storage', 'redactSecrets.selftest.js');
	if (fs.existsSync(shippedSelftest)) {
		throw new Error(`selftest leaked into the package: ${shippedSelftest}`);
	}

	const destNm = path.join(extDest, 'node_modules');
	const seen = copyBundledRuntime(srcNm, destNm);
	installPackagedChromium(extDest);
	if (!fs.existsSync(path.join(destNm, 'ajv', 'package.json'))) {
		throw new Error('ajv was not copied into the packaged extension');
	}
	if (!fs.existsSync(path.join(destNm, 'minimatch', 'package.json'))) {
		throw new Error('minimatch was not copied into the packaged extension');
	}
	if (!fs.existsSync(path.join(destNm, 'playwright', 'cli.js'))) {
		throw new Error('playwright was not copied into the packaged extension');
	}
	const browsers = path.join(destNm, 'playwright-core', '.local-browsers');
	if (!fs.existsSync(browsers)) {
		throw new Error(`chromium was not installed into ${browsers}`);
	}
	if (!fs.existsSync(path.join(outDest, 'agent', 'agentLoop.js'))) {
		throw new Error('packaged out/agent/agentLoop.js is missing');
	}
	console.log(`Bench runtime → ${path.relative(root, extDest)} (${seen.size} npm packages)`);
}

const portable = arg('--root');
if (portable) {
	try {
		bundleBenchRuntime(path.resolve(portable));
	} catch (err) {
		console.error(err instanceof Error ? err.message : String(err));
		process.exit(1);
	}
}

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

/** Selftests ship fixture tokens (sk-…, ghp_…) and are not part of the product. */
export function isBenchSelftestOutput(filePath) {
	return /\.selftest\.js(\.map)?$/i.test(filePath);
}

export function copyBenchOut(outSrc, outDest) {
	fs.rmSync(outDest, { recursive: true, force: true });
	fs.cpSync(outSrc, outDest, {
		recursive: true,
		filter: (src) => !isBenchSelftestOutput(src),
	});
}

export function bundleBenchRuntime(portableRoot) {
	const extDest = path.join(portableRoot, 'resources', 'app', 'extensions', 'codeforge');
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
	fs.mkdirSync(destNm, { recursive: true });
	const seen = new Set();
	copyPackage('ajv', srcNm, destNm, seen);
	if (!fs.existsSync(path.join(destNm, 'ajv', 'package.json'))) {
		throw new Error('ajv was not copied into the packaged extension');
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

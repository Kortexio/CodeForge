/**
 * Attach packaged CodeForge files to a GitHub Release.
 *
 * Uploads one asset at a time with `gh release upload --clobber`. Each upload
 * has a timeout and retries. Parallel uploads of ~500 MB files previously
 * stalled the Release publish and dropped with "other side closed".
 *
 * Usage:
 *   node scripts/publish-github-release.mjs --tag v0.3.5 --artifacts artifacts
 *   node scripts/publish-github-release.mjs --dry-run --tag v0.3.5 --artifacts artifacts
 *
 * Env:
 *   GH_TOKEN or GITHUB_TOKEN
 *   GITHUB_REPOSITORY          owner/repo
 *   GENERATE_RELEASE_NOTES     true to replace notes from GitHub on tag publishes
 */

import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

const ARTIFACT_DIRS = ['windows', 'linux', 'macos-arm64', 'macos-x64'];
const TEXT_MIN_BYTES = 50;
const BINARY_MIN_BYTES = 1_000_000;
const TEXT_TIMEOUT_MS = 2 * 60 * 1000;
const BINARY_TIMEOUT_MS = 20 * 60 * 1000;
const MAX_ATTEMPTS = 5;

export function versionFromTag(tag) {
	const match = /^v?(\d+\.\d+\.\d+)$/.exec(String(tag ?? '').trim());
	if (!match) {
		throw new Error(`Release tag must look like v0.3.5, got: ${tag}`);
	}
	return match[1];
}

export function requiredAssetNames(version) {
	return [
		`CodeForge-Setup-${version}-win32-x64.exe`,
		`CodeForge-${version}-win32-x64.zip`,
		`CodeForge-${version}-linux-amd64.deb`,
		`CodeForge-${version}-linux-x64.tar.gz`,
		`CodeForge-${version}-linux-x64.zip`,
		`CodeForge-${version}-darwin-arm64.dmg`,
		`CodeForge-${version}-darwin-arm64.zip`,
		`CodeForge-${version}-darwin-x64.dmg`,
		`CodeForge-${version}-darwin-x64.zip`,
		'DISTRIBUTION.txt',
		'README.txt',
		'README-linux.txt',
		'README-macos-arm64.txt',
		'README-macos-x64.txt',
	];
}

export function isTextAsset(name) {
	return name.endsWith('.txt');
}

export function minBytesFor(name) {
	return isTextAsset(name) ? TEXT_MIN_BYTES : BINARY_MIN_BYTES;
}

export function timeoutMsFor(name) {
	return isTextAsset(name) ? TEXT_TIMEOUT_MS : BINARY_TIMEOUT_MS;
}

function parseArgs(argv) {
	const out = {
		tag: '',
		artifacts: 'artifacts',
		dryRun: false,
		repo: process.env.GITHUB_REPOSITORY || '',
	};
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === '--dry-run') {
			out.dryRun = true;
		} else if (arg === '--tag') {
			out.tag = argv[++i] ?? '';
		} else if (arg === '--artifacts') {
			out.artifacts = argv[++i] ?? '';
		} else if (arg === '--repo') {
			out.repo = argv[++i] ?? '';
		} else {
			throw new Error(`Unknown argument: ${arg}`);
		}
	}
	return out;
}

function collectFiles(artifactsRoot) {
	const found = new Map();
	for (const dir of ARTIFACT_DIRS) {
		const folder = path.join(artifactsRoot, dir);
		if (!fs.existsSync(folder)) {
			throw new Error(`Missing artifact directory: ${folder}`);
		}
		for (const name of fs.readdirSync(folder)) {
			const full = path.join(folder, name);
			if (!fs.statSync(full).isFile()) {
				continue;
			}
			if (found.has(name)) {
				throw new Error(`Duplicate release asset name: ${name}`);
			}
			found.set(name, full);
		}
	}
	return found;
}

export function validateArtifacts(artifactsRoot, version) {
	const files = collectFiles(artifactsRoot);
	const required = requiredAssetNames(version);
	const missing = required.filter((name) => !files.has(name));
	if (missing.length > 0) {
		throw new Error(`Missing required release assets: ${missing.join(', ')}`);
	}
	const unexpected = [...files.keys()].filter((name) => !required.includes(name));
	if (unexpected.length > 0) {
		throw new Error(`Unexpected release assets: ${unexpected.join(', ')}`);
	}
	for (const name of required) {
		const full = files.get(name);
		const size = fs.statSync(full).size;
		const min = minBytesFor(name);
		if (size < min) {
			throw new Error(`${name} is too small (${size} bytes, need at least ${min})`);
		}
	}
	return required
		.map((name) => ({ name, path: files.get(name), size: fs.statSync(files.get(name)).size }))
		.sort((a, b) => a.size - b.size);
}

function runGh(args, timeoutMs) {
	return new Promise((resolve, reject) => {
		const child = spawn('gh', args, {
			cwd: root,
			env: process.env,
			stdio: ['ignore', 'pipe', 'pipe'],
		});
		let stdout = '';
		let stderr = '';
		child.stdout.on('data', (chunk) => {
			stdout += chunk;
			process.stdout.write(chunk);
		});
		child.stderr.on('data', (chunk) => {
			stderr += chunk;
			process.stderr.write(chunk);
		});
		const timer = setTimeout(() => {
			child.kill('SIGTERM');
			reject(new Error(`gh ${args.join(' ')} timed out after ${timeoutMs}ms`));
		}, timeoutMs);
		child.on('error', (err) => {
			clearTimeout(timer);
			reject(err);
		});
		child.on('close', (code) => {
			clearTimeout(timer);
			if (code === 0) {
				resolve({ stdout, stderr });
				return;
			}
			reject(new Error(`gh ${args.join(' ')} exited ${code}: ${stderr || stdout}`));
		});
	});
}

async function ghJson(args, timeoutMs = TEXT_TIMEOUT_MS) {
	const result = await runGh(args, timeoutMs);
	return JSON.parse(result.stdout || 'null');
}

async function ensureRelease(tag, repo, generateNotes) {
	const viewArgs = ['release', 'view', tag, '--repo', repo, '--json', 'tagName,isDraft'];
	try {
		await ghJson(viewArgs);
	} catch {
		const createArgs = ['release', 'create', tag, '--repo', repo, '--title', `CodeForge ${tag}`, '--latest'];
		if (generateNotes) {
			createArgs.push('--generate-notes');
		} else {
			const notes = path.join(root, 'docs', 'releases', `${tag}.md`);
			if (!fs.existsSync(notes)) {
				throw new Error(`Release ${tag} does not exist and notes file is missing: ${notes}`);
			}
			createArgs.push('--notes-file', notes);
		}
		await runGh(createArgs, TEXT_TIMEOUT_MS);
	}

	const editArgs = ['release', 'edit', tag, '--repo', repo, '--draft=false', '--latest'];
	if (generateNotes) {
		editArgs.push('--generate-notes');
	}
	await runGh(editArgs, TEXT_TIMEOUT_MS);
}

async function uploadWithRetry(tag, repo, file) {
	const timeoutMs = timeoutMsFor(file.name);
	let lastError;
	for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
		try {
			console.log(`Uploading ${file.name} (${file.size} bytes), attempt ${attempt}/${MAX_ATTEMPTS}`);
			await runGh(
				['release', 'upload', tag, file.path, '--repo', repo, '--clobber'],
				timeoutMs,
			);
			const assets = await ghJson(['release', 'view', tag, '--repo', repo, '--json', 'assets']);
			const uploaded = (assets.assets ?? []).find((asset) => asset.name === file.name);
			if (!uploaded) {
				throw new Error(`${file.name} is not on the release after upload`);
			}
			if (Number(uploaded.size) !== file.size) {
				throw new Error(
					`${file.name} size mismatch after upload: remote ${uploaded.size}, local ${file.size}`,
				);
			}
			console.log(`Uploaded ${file.name}`);
			return;
		} catch (err) {
			lastError = err;
			console.error(`Upload failed for ${file.name}: ${err.message}`);
			if (attempt < MAX_ATTEMPTS) {
				const waitMs = attempt * 15_000;
				console.error(`Retrying ${file.name} in ${waitMs}ms`);
				await new Promise((resolve) => setTimeout(resolve, waitMs));
			}
		}
	}
	throw lastError;
}

async function main() {
	const args = parseArgs(process.argv.slice(2));
	const version = versionFromTag(args.tag);
	const artifactsRoot = path.resolve(root, args.artifacts);
	const files = validateArtifacts(artifactsRoot, version);

	if (args.dryRun) {
		for (const file of files) {
			console.log(`dry-run ${file.name} ${file.size}`);
		}
		return;
	}

	if (!args.repo) {
		throw new Error('GITHUB_REPOSITORY or --repo is required');
	}
	if (!process.env.GH_TOKEN && !process.env.GITHUB_TOKEN) {
		throw new Error('GH_TOKEN or GITHUB_TOKEN is required');
	}
	if (!process.env.GH_TOKEN && process.env.GITHUB_TOKEN) {
		process.env.GH_TOKEN = process.env.GITHUB_TOKEN;
	}

	const generateNotes = String(process.env.GENERATE_RELEASE_NOTES ?? '') === 'true';
	await ensureRelease(args.tag, args.repo, generateNotes);

	for (const file of files) {
		await uploadWithRetry(args.tag, args.repo, file);
	}

	const remote = await ghJson(['release', 'view', args.tag, '--repo', args.repo, '--json', 'assets']);
	const remoteNames = new Set((remote.assets ?? []).map((asset) => asset.name));
	const missing = requiredAssetNames(version).filter((name) => !remoteNames.has(name));
	if (missing.length > 0) {
		throw new Error(`Release ${args.tag} is missing assets after publish: ${missing.join(', ')}`);
	}
	console.log(`Release ${args.tag} has all ${requiredAssetNames(version).length} required assets`);
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
	main().catch((err) => {
		console.error(err.message || err);
		process.exit(1);
	});
}

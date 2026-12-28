/**
 * Disk-only acceptance gate. Activates from harness state and files on disk,
 * never from a new request-text matcher.
 */

import { spawn } from 'child_process';
import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as path from 'path';
import { isLockableCheckPath, normalizeRelPath } from './experimentLoop';
import { detectOracle, nodeOracleFs } from './oracle';
import { findCards, shouldOrchestrateCards, type OrchestratorFs } from './orchestrator';

const SKIP_DIRS = new Set(['node_modules', '.git', 'bin', 'obj', 'dist', 'out', 'coverage', '.codeforge']);
const CARD_MD = /^C\d+.*\.md$/i;
const LIST_ITEM = /^\s*(?:[-*]|\d+\.)\s+\S/;

export interface AcceptanceDisk {
	hasLock: boolean;
	hasNonCardSpec: boolean;
	cardCount: number;
	testFiles: string[];
}

export interface AcceptanceGateInput {
	agentMode: boolean;
	hasLock: boolean;
	wroteLockableThisTurn: boolean;
	orchestrateCards: boolean;
	startTestsGreen: boolean;
	hasNonCardSpec: boolean;
}

interface StartTestsCacheEntry {
	commandsKey: string;
	green: boolean;
}

const startTestsCache = new Map<string, StartTestsCacheEntry>();
const startTestsInflight = new Map<string, Promise<boolean>>();

export function isEnvSecretPath(relOrAbs: string): boolean {
	const base = path.basename(String(relOrAbs ?? '').replace(/\\/g, '/'));
	return base === '.env' || base.startsWith('.env.');
}

export function envReadRefusal(relPath: string): string {
	return `Not read: ${relPath} is an env file. Agent file tools do not read .env or .env.*.`;
}

function cacheRootKey(root: string): string {
	return path.resolve(root);
}

/** Drop the cached start-test result after the workspace changes. */
export function invalidateStartTestsCache(root?: string): void {
	if (!root) {
		startTestsCache.clear();
		startTestsInflight.clear();
		return;
	}
	const key = cacheRootKey(root);
	startTestsCache.delete(key);
	startTestsInflight.delete(key);
}

function walkFiles(root: string, rel: string, out: string[], depth: number): void {
	if (depth > 8) return;
	let entries: fs.Dirent[];
	try {
		entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true });
	} catch {
		return;
	}
	for (const entry of entries) {
		const child = rel ? `${rel}/${entry.name}` : entry.name;
		if (entry.isDirectory()) {
			if (SKIP_DIRS.has(entry.name.toLowerCase()) || entry.name.startsWith('.')) continue;
			walkFiles(root, child, out, depth + 1);
			continue;
		}
		if (entry.isFile()) out.push(child.replace(/\\/g, '/'));
	}
}

async function walkFilesAsync(root: string, rel: string, out: string[], depth: number): Promise<void> {
	if (depth > 8) return;
	let entries: fs.Dirent[];
	try {
		entries = await fsp.readdir(path.join(root, rel), { withFileTypes: true });
	} catch {
		return;
	}
	for (const entry of entries) {
		const child = rel ? `${rel}/${entry.name}` : entry.name;
		if (entry.isDirectory()) {
			if (SKIP_DIRS.has(entry.name.toLowerCase()) || entry.name.startsWith('.')) continue;
			await walkFilesAsync(root, child, out, depth + 1);
			continue;
		}
		if (entry.isFile()) out.push(child.replace(/\\/g, '/'));
	}
}

function markdownHasSpecShape(text: string): boolean {
	if (!/^##\s+\S/m.test(text)) return false;
	let items = 0;
	for (const line of text.split(/\r?\n/)) {
		if (LIST_ITEM.test(line)) items += 1;
		if (items >= 3) return true;
	}
	return false;
}

/** Non-card markdown under docs/ with a ## heading and at least 3 list items. */
export function hasNonCardDocsSpec(root: string | undefined): boolean {
	if (!root) return false;
	const docs = path.join(root, 'docs');
	const files: string[] = [];
	walkFiles(docs, '', files, 0);
	for (const rel of files) {
		if (!/\.md$/i.test(rel)) continue;
		const base = path.basename(rel);
		if (CARD_MD.test(base)) continue;
		try {
			const text = fs.readFileSync(path.join(docs, rel), 'utf8');
			if (markdownHasSpecShape(text)) return true;
		} catch {
			/* unreadable */
		}
	}
	return false;
}

export function listWorkspaceTestFiles(root: string | undefined): string[] {
	if (!root) return [];
	const files: string[] = [];
	walkFiles(root, '', files, 0);
	return files.filter(rel => isLockableCheckPath(rel) && !rel.toLowerCase().startsWith('.codeforge/'));
}

export async function listWorkspaceTestFilesAsync(root: string | undefined): Promise<string[]> {
	if (!root) return [];
	const files: string[] = [];
	await walkFilesAsync(root, '', files, 0);
	return files.filter(rel => isLockableCheckPath(rel) && !rel.toLowerCase().startsWith('.codeforge/'));
}

const nodeOrchestratorFs: OrchestratorFs = {
	list: p => {
		try {
			return fs.readdirSync(p);
		} catch {
			return [];
		}
	},
	readText: p => {
		try {
			return fs.readFileSync(p, 'utf8');
		} catch {
			return undefined;
		}
	},
	isDir: p => {
		try {
			return fs.statSync(p).isDirectory();
		} catch {
			return false;
		}
	},
};

export async function inspectAcceptanceDisk(root: string | undefined): Promise<AcceptanceDisk> {
	const lockPath = root ? path.join(root, '.CodeForge', 'loop', 'checks.lock') : '';
	return {
		hasLock: !!(lockPath && fs.existsSync(lockPath)),
		hasNonCardSpec: hasNonCardDocsSpec(root),
		cardCount: root ? findCards(root, nodeOrchestratorFs).length : 0,
		testFiles: await listWorkspaceTestFilesAsync(root),
	};
}

export function shouldActivateAcceptanceGate(input: AcceptanceGateInput): boolean {
	if (!input.agentMode) return false;
	if (input.hasLock) return false;
	if (input.wroteLockableThisTurn) return false;
	if (input.orchestrateCards) return false;
	if (!input.startTestsGreen) return false;
	if (input.hasNonCardSpec) return false;
	return true;
}

export function orchestrateCardsForTask(task: string, cardCount: number): boolean {
	return shouldOrchestrateCards(task, cardCount, false);
}

export function runWorkspaceCommand(
	root: string,
	command: string,
	timeoutMs = 60_000
): Promise<{ exitCode: number; output: string }> {
	const isWin = process.platform === 'win32';
	return new Promise(resolve => {
		const child = spawn(isWin ? 'cmd.exe' : '/bin/bash', isWin ? ['/d', '/s', '/c', command] : ['-lc', command], {
			cwd: root,
			windowsHide: true,
			env: process.env,
		});
		let output = '';
		const take = (chunk: Buffer | string) => {
			output += String(chunk);
		};
		child.stdout?.on('data', take);
		child.stderr?.on('data', take);
		let timedOut = false;
		const timer = setTimeout(() => {
			timedOut = true;
			child.kill();
		}, timeoutMs);
		child.on('error', err => {
			clearTimeout(timer);
			resolve({ exitCode: 1, output: `${output}\n${err.message}` });
		});
		child.on('close', code => {
			clearTimeout(timer);
			if (timedOut) {
				resolve({ exitCode: 124, output: `${output}\n(timed out)` });
				return;
			}
			resolve({ exitCode: code ?? 1, output });
		});
	});
}

function quoteArg(p: string): string {
	return /\s/.test(p) ? `"${p.replace(/"/g, '\\"')}"` : p;
}

function nearestCsproj(root: string, relFile: string): string | undefined {
	let dir = path.dirname(path.join(root, relFile));
	const stop = path.resolve(root);
	for (;;) {
		try {
			const hit = fs.readdirSync(dir).find(n => /\.csproj$/i.test(n));
			if (hit) return path.relative(root, path.join(dir, hit)).replace(/\\/g, '/');
		} catch {
			return undefined;
		}
		const parent = path.dirname(dir);
		if (parent === dir || path.resolve(dir) === stop) break;
		dir = parent;
	}
	return undefined;
}

/** Stack-derived command for locked test paths. Undefined when no command can be derived. */
export function lockedCheckCommand(root: string | undefined, lockedPaths: readonly string[]): string | undefined {
	if (!root || !lockedPaths.length) return undefined;
	const tests = lockedPaths.map(normalizeRelPath).filter(p => isLockableCheckPath(p) && !p.toLowerCase().startsWith('.codeforge/'));
	if (!tests.length) return stackDefaultTestCommand(root);
	if (fs.existsSync(path.join(root, 'package.json'))) {
		return `node --test ${tests.map(quoteArg).join(' ')}`;
	}
	if (tests.some(t => /\.cs$/i.test(t)) || fs.readdirSync(root).some(n => /\.(sln|csproj)$/i.test(n))) {
		const projects = [...new Set(tests.map(t => nearestCsproj(root, t)).filter((p): p is string => !!p))];
		if (projects.length === 1) return `dotnet test ${quoteArg(projects[0])}`;
		if (projects.length > 1) return projects.map(p => `dotnet test ${quoteArg(p)}`).join(' && ');
		return 'dotnet test';
	}
	if (fs.existsSync(path.join(root, 'Cargo.toml'))) return 'cargo test';
	if (fs.existsSync(path.join(root, 'go.mod'))) return 'go test ./...';
	if (fs.existsSync(path.join(root, 'pyproject.toml')) || fs.existsSync(path.join(root, 'requirements.txt'))) {
		return `python -m pytest ${tests.map(quoteArg).join(' ')}`;
	}
	return undefined;
}

export function stackDefaultTestCommand(root: string | undefined): string | undefined {
	if (!root) return undefined;
	const tests = listWorkspaceTestFiles(root);
	if (fs.existsSync(path.join(root, 'package.json'))) {
		try {
			const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as {
				scripts?: { test?: string };
			};
			if (pkg.scripts?.test) return 'npm test';
		} catch {
			/* fall through */
		}
		if (tests.length) return `node --test ${tests.map(quoteArg).join(' ')}`;
		return undefined;
	}
	if (fs.existsSync(path.join(root, 'Cargo.toml'))) return 'cargo test';
	if (fs.existsSync(path.join(root, 'go.mod'))) return 'go test ./...';
	if (
		fs.readdirSync(root).some(n => /\.(sln|csproj)$/i.test(n)) ||
		tests.some(t => /\.cs$/i.test(t))
	) {
		return 'dotnet test';
	}
	if (fs.existsSync(path.join(root, 'pyproject.toml')) || fs.existsSync(path.join(root, 'requirements.txt'))) {
		return tests.length ? 'python -m pytest' : undefined;
	}
	return undefined;
}

async function stackDefaultTestCommandAsync(root: string | undefined): Promise<string | undefined> {
	if (!root) return undefined;
	const tests = await listWorkspaceTestFilesAsync(root);
	if (fs.existsSync(path.join(root, 'package.json'))) {
		try {
			const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as {
				scripts?: { test?: string };
			};
			if (pkg.scripts?.test) return 'npm test';
		} catch {
			/* fall through */
		}
		if (tests.length) return `node --test ${tests.map(quoteArg).join(' ')}`;
		return undefined;
	}
	if (fs.existsSync(path.join(root, 'Cargo.toml'))) return 'cargo test';
	if (fs.existsSync(path.join(root, 'go.mod'))) return 'go test ./...';
	if (
		fs.readdirSync(root).some(n => /\.(sln|csproj)$/i.test(n)) ||
		tests.some(t => /\.cs$/i.test(t))
	) {
		return 'dotnet test';
	}
	if (fs.existsSync(path.join(root, 'pyproject.toml')) || fs.existsSync(path.join(root, 'requirements.txt'))) {
		return tests.length ? 'python -m pytest' : undefined;
	}
	return undefined;
}

export function startVerificationCommands(root: string | undefined): string[] {
	if (!root) return [];
	const oracle = detectOracle(root, nodeOracleFs);
	if (oracle?.commands.length) return oracle.commands;
	if (oracle?.none) return [];
	const fallback = stackDefaultTestCommand(root);
	return fallback ? [fallback] : [];
}

async function startVerificationCommandsAsync(root: string | undefined): Promise<string[]> {
	if (!root) return [];
	const oracle = detectOracle(root, nodeOracleFs);
	if (oracle?.commands.length) return oracle.commands;
	if (oracle?.none) return [];
	const fallback = await stackDefaultTestCommandAsync(root);
	return fallback ? [fallback] : [];
}

async function computeStartTestsAreGreen(root: string): Promise<boolean> {
	const tests = await listWorkspaceTestFilesAsync(root);
	if (!tests.length && !detectOracle(root, nodeOracleFs)?.commands.length) return false;
	const commands = await startVerificationCommandsAsync(root);
	if (!commands.length) return false;
	if (!tests.length) return false;
	for (const command of commands) {
		const r = await runWorkspaceCommand(root, command);
		if (r.exitCode !== 0) return false;
	}
	return true;
}

/** True only when a recorded oracle or stack test command exists, test files exist, and every command exits 0. */
export async function startTestsAreGreen(root: string | undefined): Promise<boolean> {
	if (!root) return false;
	const commands = await startVerificationCommandsAsync(root);
	const commandsKey = commands.join('\n');
	const key = cacheRootKey(root);
	const hit = startTestsCache.get(key);
	if (hit && hit.commandsKey === commandsKey) return hit.green;
	const pending = startTestsInflight.get(key);
	if (pending) return pending;
	const run = computeStartTestsAreGreen(root)
		.then(green => {
			if (startTestsInflight.get(key) === run) {
				startTestsCache.set(key, { commandsKey, green });
			}
			return green;
		})
		.finally(() => {
			if (startTestsInflight.get(key) === run) startTestsInflight.delete(key);
		});
	startTestsInflight.set(key, run);
	return run;
}

export function productionWriteRefusal(relPath: string): string {
	return [
		`Not applied: ${relPath} is a production path, and this Agent turn has no locked acceptance checks.`,
		'Write lockable checks first (a test file or a file under .CodeForge/loop/).',
		'The harness runs those checks and locks them only after they fail against the current code.',
	].join(' ');
}

export function checksStillGreenRefusal(command: string): string {
	return [
		`Checks ran (\`${command}\`) and passed against the current code, so they are not a spec.`,
		'Add a check that fails on the missing behavior, then the harness can lock it.',
	].join(' ');
}

export function checksNotRunRefusal(): string {
	return 'Not locked: no stack command could run the new checks. Finish stays blocked until a check command can be derived.';
}

export async function evaluateGateActivation(opts: {
	workspaceRoot: string | undefined;
	task: string;
	agentMode: boolean;
}): Promise<{ active: boolean; disk: AcceptanceDisk; startTestsGreen: boolean }> {
	const disk = await inspectAcceptanceDisk(opts.workspaceRoot);
	let startTestsGreen = false;
	if (opts.agentMode) {
		const diskBlocksGate =
			disk.hasLock ||
			disk.hasNonCardSpec ||
			orchestrateCardsForTask(opts.task, disk.cardCount);
		if (!diskBlocksGate) {
			startTestsGreen = await startTestsAreGreen(opts.workspaceRoot);
		}
	}
	const active = shouldActivateAcceptanceGate({
		agentMode: opts.agentMode,
		hasLock: disk.hasLock,
		wroteLockableThisTurn: false,
		orchestrateCards: orchestrateCardsForTask(opts.task, disk.cardCount),
		startTestsGreen,
		hasNonCardSpec: disk.hasNonCardSpec,
	});
	return { active, disk, startTestsGreen };
}

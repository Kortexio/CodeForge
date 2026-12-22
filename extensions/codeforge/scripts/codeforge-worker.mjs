#!/usr/bin/env node
/**
 * Local / remote CodeForge worker. Runs outside the IDE window.
 *
 *   node scripts/codeforge-worker.mjs run --workspace <dir> --task <text> [--session id]
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module from 'node:module';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

function findExtensionRoot() {
	const candidates = [
		path.resolve(HERE, '..'),
		path.resolve(HERE, '..', 'extensions', 'codeforge'),
	];
	return candidates.find(
		dir =>
			fs.existsSync(path.join(dir, 'package.json')) &&
			fs.existsSync(path.join(dir, 'out', 'worker', 'localWorker.js'))
	);
}

function parseFlags(argv) {
	const flags = {};
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (!a.startsWith('--')) continue;
		const key = a.slice(2);
		const next = argv[i + 1];
		if (next && !next.startsWith('--')) {
			flags[key] = next;
			i++;
		} else {
			flags[key] = true;
		}
	}
	return flags;
}

function die(msg, code = 2) {
	console.error(`NotRun: ${msg}`);
	process.exit(code);
}

function isLoopbackUrl(baseUrl) {
	try {
		const host = new URL(String(baseUrl || '')).hostname.toLowerCase();
		return host === 'localhost' || host === '127.0.0.1' || host === '::1';
	} catch {
		return false;
	}
}

function installVscodeMock(workspaceRoot, mockPath) {
	const original = Module._resolveFilename;
	Module._resolveFilename = function (request, parent, isMain, options) {
		if (request === 'vscode') return mockPath;
		return original.call(this, request, parent, isMain, options);
	};
	const require = createRequire(import.meta.url);
	const mock = require(mockPath);
	mock.__setWorkspace(workspaceRoot);
	mock.__setConfig({
		'codeforge.ai.shellSandbox': 'isolated',
		'codeforge.ai.fullAgentFreedom': false,
		'codeforge.ai.autoApproveEdits': true,
		'codeforge.ai.previewEdits': false,
	});
}

function loadServer(flags, extOut) {
	const home = process.env.CODEFORGE_HOME?.trim() || path.join(os.homedir(), '.CodeForge');
	const settingsFile = path.join(home, 'ai', 'settings.json');
	if (!fs.existsSync(settingsFile) && !flags.baseUrl && !process.env.CODEFORGE_MODEL_BASE_URL) {
		die(`settings file missing: ${settingsFile}`);
	}
	const state = fs.existsSync(settingsFile) ? JSON.parse(fs.readFileSync(settingsFile, 'utf8')) : { servers: [] };
	const serverId = flags.server || state.activeServerId;
	const server = (state.servers || []).find(s => s.id === serverId) || state.servers?.[0];
	const baseUrl = String(flags.baseUrl || process.env.CODEFORGE_MODEL_BASE_URL || server?.baseUrl || '').replace(/\/$/, '');
	const model = String(flags.model || state.activeModel || server?.models?.[0] || '');
	if (!baseUrl) die('no model server URL');
	if (!model) die('no model selected');
	const require = createRequire(import.meta.url);
	const { resolveWorkerApiKey } = require(path.join(extOut, 'worker', 'localWorker.js'));
	const apiKey = resolveWorkerApiKey(server?.id || 'default', server?.apiKey);
	if (!apiKey && !isLoopbackUrl(baseUrl)) die('server API key is missing');
	return {
		provider: server?.kind || 'openai',
		apiKey,
		baseUrl,
		model,
		serverId: server?.id || 'default',
	};
}

const flags = parseFlags(process.argv.slice(2));
if (process.argv[2] !== 'run') {
	die('usage: codeforge-worker.mjs run --workspace <dir> --task <text>');
}
const workspace = flags.workspace ? path.resolve(String(flags.workspace)) : process.cwd();
const task = flags.task ? String(flags.task) : '';
if (!task) die('--task is required');
if (!fs.existsSync(workspace)) die(`workspace not found: ${workspace}`);

const extRoot = findExtensionRoot();
if (!extRoot) die('worker build missing');
const extOut = process.env.CODEFORGE_EXT_OUT?.trim() || path.join(extRoot, 'out');
const mockPath = [
	path.join(extRoot, 'scripts', 'vscode-worker-mock.js'),
	path.join(HERE, 'vscode-worker-mock.js'),
].find(file => fs.existsSync(file));
if (!mockPath) die('worker vscode mock is missing');
if (!fs.existsSync(path.join(extOut, 'worker', 'localWorker.js'))) {
	die(`worker build missing: ${extOut}`);
}

process.env.CODEFORGE_WORKER = '1';
if (!process.env.CODEFORGE_HOME?.trim()) {
	process.env.CODEFORGE_HOME = path.join(os.homedir(), '.CodeForge');
}
installVscodeMock(workspace, mockPath);
const llm = loadServer(flags, extOut);
const require = createRequire(path.join(extRoot, 'package.json'));
const { runLocalWorker } = require(path.join(extOut, 'worker', 'localWorker.js'));
const result = await runLocalWorker({
	workspace,
	task,
	sessionId: flags.session ? String(flags.session) : undefined,
	...llm,
});
if (!result.ok) {
	console.error(result.detail);
	process.exit(1);
}
console.log(result.reply);
process.exit(0);

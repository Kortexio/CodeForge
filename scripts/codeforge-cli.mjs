#!/usr/bin/env node
/**
 * Minimal CodeForge CLI.
 *
 *   codeforge statusline
 *   codeforge config
 *   codeforge agent run --workspace <dir> --task <text>
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const HOME = process.env.CODEFORGE_HOME?.trim() || path.join(os.homedir(), '.CodeForge');
const CONFIG = path.join(HOME, 'cli-config.json');
const SETTINGS = path.join(HOME, 'ai', 'settings.json');

function readJson(file, fallback) {
	try {
		return JSON.parse(fs.readFileSync(file, 'utf8'));
	} catch {
		return fallback;
	}
}

function cliConfig() {
	const raw = readJson(CONFIG, {});
	return {
		statusline: String(raw.statusline || 'codeforge {model} {workspace}'),
		model: raw.model ? String(raw.model) : undefined,
		serverId: raw.serverId ? String(raw.serverId) : undefined,
	};
}

function activeModel(cfg) {
	const settings = readJson(SETTINGS, {});
	const serverId = cfg.serverId || settings.activeServerId;
	const server = (settings.servers || []).find(s => s.id === serverId) || settings.servers?.[0];
	return {
		model: cfg.model || settings.activeModel || server?.models?.[0] || '-',
		server: server?.name || serverId || '-',
	};
}

function formatStatusline(workspace) {
	const cfg = cliConfig();
	const active = activeModel(cfg);
	return cfg.statusline
		.replace(/\{model\}/g, active.model)
		.replace(/\{workspace\}/g, workspace || process.cwd())
		.replace(/\{server\}/g, active.server)
		.replace(/\{home\}/g, HOME);
}

function parseFlags(argv) {
	const flags = {};
	const rest = [];
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (a.startsWith('--')) {
			const key = a.slice(2);
			const next = argv[i + 1];
			if (next && !next.startsWith('--')) {
				flags[key] = next;
				i++;
			} else {
				flags[key] = true;
			}
		} else {
			rest.push(a);
		}
	}
	return { flags, rest };
}

function usage() {
	console.log(`CodeForge CLI
  codeforge statusline [--workspace dir]
  codeforge config
  codeforge agent run --workspace <dir> --task <text>
  codeforge worker run --workspace <dir> --task <text> [--session id]
  codeforge worker status --session <id>`);
}

function runAgent(flags) {
	const workspace = flags.workspace ? path.resolve(String(flags.workspace)) : process.cwd();
	const task = flags.task ? String(flags.task) : '';
	if (!task) {
		console.error('NotRun: --task is required');
		process.exit(2);
	}
	if (!fs.existsSync(workspace)) {
		console.error(`NotRun: workspace not found: ${workspace}`);
		process.exit(2);
	}
	console.log(formatStatusline(workspace));
	const headless = path.join(REPO, 'benchmarks', 'headlessAgent.mjs');
	if (!fs.existsSync(headless)) {
		console.error(`NotRun: headless runner missing: ${headless}`);
		process.exit(2);
	}
	const cfg = cliConfig();
	const args = [headless, '--workspace', workspace, '--task', task];
	if (cfg.serverId) args.push('--server', cfg.serverId);
	if (cfg.model) args.push('--model', cfg.model);
	const result = spawnSync(process.execPath, args, { stdio: 'inherit', cwd: workspace });
	process.exit(result.status ?? 1);
}

const argv = process.argv.slice(2);
if (!argv.length || argv[0] === '-h' || argv[0] === '--help') {
	usage();
	process.exit(0);
}

if (argv[0] === 'statusline') {
	const { flags } = parseFlags(argv.slice(1));
	console.log(formatStatusline(flags.workspace ? String(flags.workspace) : process.cwd()));
	process.exit(0);
}

if (argv[0] === 'config') {
	if (!fs.existsSync(CONFIG)) {
		fs.mkdirSync(HOME, { recursive: true });
		fs.writeFileSync(
			CONFIG,
			`${JSON.stringify({ statusline: 'codeforge {model} {workspace}' }, null, 2)}\n`
		);
	}
	console.log(fs.readFileSync(CONFIG, 'utf8'));
	process.exit(0);
}

if (argv[0] === 'agent' && argv[1] === 'run') {
	const { flags } = parseFlags(argv.slice(2));
	runAgent(flags);
}

if (argv[0] === 'worker' && argv[1] === 'run') {
	const worker = path.join(REPO, 'scripts', 'codeforge-worker.mjs');
	if (!fs.existsSync(worker)) {
		console.error(`NotRun: worker missing: ${worker}`);
		process.exit(2);
	}
	const result = spawnSync(process.execPath, [worker, 'run', ...argv.slice(2)], {
		stdio: 'inherit',
		cwd: process.cwd(),
		env: { ...process.env, CODEFORGE_WORKER: '1' },
	});
	process.exit(result.status ?? 1);
}

if (argv[0] === 'worker' && argv[1] === 'status') {
	const { flags } = parseFlags(argv.slice(2));
	const sessionId = flags.session ? String(flags.session) : '';
	if (!sessionId) {
		console.error('NotRun: --session is required');
		process.exit(2);
	}
	const file = path.join(HOME, 'ai', 'workers', `${sessionId}.json`);
	if (!fs.existsSync(file)) {
		console.error(`NotRun: no worker record for ${sessionId}`);
		process.exit(2);
	}
	console.log(fs.readFileSync(file, 'utf8'));
	process.exit(0);
}

usage();
process.exit(2);

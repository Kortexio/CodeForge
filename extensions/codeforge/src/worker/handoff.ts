/**
 * Hand a chat session to the local worker and refuse a second writer on that session.
 */

import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { writeWorkerSecret, workerOwnsSession } from './workerRecord';

export function workerScriptPath(extensionPath: string): string | undefined {
	const candidates = [
		path.join(extensionPath, '..', '..', 'scripts', 'codeforge-worker.mjs'),
		path.join(extensionPath, 'scripts', 'codeforge-worker.mjs'),
	];
	return candidates.find(file => fs.existsSync(file));
}

export function handoffSessionToWorker(input: {
	extensionPath: string;
	workspace: string;
	sessionId: string;
	task: string;
	serverId: string;
	apiKey?: string;
	model?: string;
}): { ok: true; pid: number } | { ok: false; detail: string } {
	if (workerOwnsSession(input.sessionId)) {
		return { ok: false, detail: 'A worker already owns this session.' };
	}
	const script = workerScriptPath(input.extensionPath);
	if (!script) {
		return { ok: false, detail: 'NotRun: worker script is missing.' };
	}
	if (input.apiKey?.trim()) {
		writeWorkerSecret(input.serverId, input.apiKey.trim());
	}
	const child = spawn(
		process.execPath,
		[
			script,
			'run',
			'--workspace',
			input.workspace,
			'--task',
			input.task,
			'--session',
			input.sessionId,
			'--server',
			input.serverId,
			...(input.model ? ['--model', input.model] : []),
		],
		{
			cwd: input.workspace,
			detached: true,
			stdio: 'ignore',
			windowsHide: true,
			env: {
				...process.env,
				CODEFORGE_WORKER: '1',
				...(input.apiKey?.trim() ? { CODEFORGE_WORKER_API_KEY: input.apiKey.trim() } : {}),
			},
		}
	);
	child.unref();
	if (!child.pid) {
		return { ok: false, detail: 'NotRun: worker process did not start.' };
	}
	return { ok: true, pid: child.pid };
}

/** Starts a worker for one coordinator thread and waits until that process exits. */
export function runThreadWorker(input: {
	extensionPath: string;
	workspace: string;
	task: string;
	serverId: string;
	apiKey?: string;
	model?: string;
}): Promise<{ ok: boolean; report: string }> {
	const script = workerScriptPath(input.extensionPath);
	if (!script) {
		return Promise.resolve({ ok: false, report: 'NotRun: worker script is missing.' });
	}
	if (input.apiKey?.trim()) {
		writeWorkerSecret(input.serverId, input.apiKey.trim());
	}
	return new Promise(resolve => {
		const child = spawn(
			process.execPath,
			[
				script,
				'run',
				'--workspace',
				input.workspace,
				'--task',
				input.task,
				'--server',
				input.serverId,
				...(input.model ? ['--model', input.model] : []),
			],
			{
				cwd: input.workspace,
				stdio: ['ignore', 'pipe', 'pipe'],
				windowsHide: true,
				env: {
					...process.env,
					CODEFORGE_WORKER: '1',
					...(input.apiKey?.trim() ? { CODEFORGE_WORKER_API_KEY: input.apiKey.trim() } : {}),
				},
			}
		);
		let out = '';
		child.stdout?.on('data', chunk => {
			out += String(chunk);
		});
		child.stderr?.on('data', chunk => {
			out += String(chunk);
		});
		child.on('error', err => {
			resolve({ ok: false, report: err.message });
		});
		child.on('close', code => {
			resolve({
				ok: code === 0,
				report: out.trim() || (code === 0 ? 'thread finished' : `thread worker exit ${code ?? 1}`),
			});
		});
	});
}

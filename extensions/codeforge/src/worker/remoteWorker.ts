/**
 * Optional remote worker: same local worker binary on another machine.
 * The laptop SecretStorage is not read. The remote machine supplies its own model URL and key.
 */

import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { copyHarnessFiles } from './copyHarnessFiles';

export interface RemoteWorkerRequest {
	host: string;
	repoUrl: string;
	branch: string;
	task: string;
	modelBaseUrl: string;
	modelApiKey: string;
	sourceWorkspace: string;
}

export interface RemoteWorkerResult {
	ok: boolean;
	branch: string;
	oracleLog: string;
	detail: string;
}

export function remoteCloneDir(): string {
	return fs.mkdtempSync(path.join(os.tmpdir(), 'cf-remote-clone-'));
}

export function prepareRemoteWorkspace(sourceWorkspace: string, cloneDir: string): string[] {
	return copyHarnessFiles(sourceWorkspace, cloneDir);
}

export function runRemoteWorker(request: RemoteWorkerRequest): RemoteWorkerResult {
	if (!request.host.trim() || !request.repoUrl.trim()) {
		return { ok: false, branch: request.branch, oracleLog: '', detail: 'NotRun: host and repo URL are required' };
	}
	if (!request.modelBaseUrl.trim()) {
		return { ok: false, branch: request.branch, oracleLog: '', detail: 'NotRun: remote model URL is required' };
	}
	const remoteDir = `/tmp/codeforge-remote-${Date.now()}`;
	const clone = spawnSync(
		'ssh',
		[request.host, `git clone --branch ${shellQuote(request.branch)} ${shellQuote(request.repoUrl)} ${shellQuote(remoteDir)}`],
		{ encoding: 'utf8', windowsHide: true }
	);
	if (clone.status !== 0) {
		return {
			ok: false,
			branch: request.branch,
			oracleLog: '',
			detail: `NotRun: remote clone failed: ${(clone.stderr || clone.stdout || '').trim()}`,
		};
	}
	const staging = remoteCloneDir();
	try {
		copyHarnessFiles(request.sourceWorkspace, staging);
		for (const rel of ['.CodeForge/oracle.json', '.CodeForge/loop/checks.lock']) {
			const local = path.join(staging, rel);
			if (!fs.existsSync(local)) continue;
			const remotePath = `${remoteDir}/${rel.replace(/\\/g, '/')}`;
			spawnSync('ssh', [request.host, `mkdir -p ${shellQuote(path.posix.dirname(remotePath))}`], {
				windowsHide: true,
			});
			const copied = spawnSync('scp', [local, `${request.host}:${remotePath}`], {
				encoding: 'utf8',
				windowsHide: true,
			});
			if (copied.status !== 0) {
				return {
					ok: false,
					branch: request.branch,
					oracleLog: '',
					detail: `NotRun: could not copy ${rel} to the remote workspace`,
				};
			}
		}
		const keyExport = request.modelApiKey
			? `CODEFORGE_WORKER_API_KEY=${shellQuote(request.modelApiKey)} `
			: '';
		const run = spawnSync(
			'ssh',
			[
				request.host,
				`${keyExport}CODEFORGE_MODEL_BASE_URL=${shellQuote(request.modelBaseUrl)} codeforge worker run --workspace ${shellQuote(remoteDir)} --task ${shellQuote(request.task)}`,
			],
			{ encoding: 'utf8', windowsHide: true }
		);
		const log = `${run.stdout || ''}${run.stderr || ''}`;
		return {
			ok: run.status === 0,
			branch: request.branch,
			oracleLog: log,
			detail: run.status === 0 ? 'remote worker finished' : `remote worker exit ${run.status ?? 1}`,
		};
	} finally {
		fs.rmSync(staging, { recursive: true, force: true });
	}
}

function shellQuote(value: string): string {
	return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

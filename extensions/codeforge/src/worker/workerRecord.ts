/**
 * On-disk record of a local worker that owns one chat session.
 */

import * as fs from 'fs';
import * as path from 'path';
import { homeRoot } from '../storage/paths';

export interface WorkerRecord {
	sessionId: string;
	workspace: string;
	pid: number;
	startedAt: string;
	state: 'running' | 'completed' | 'failed';
	task: string;
}

export function workersDir(): string {
	return path.join(homeRoot(), 'ai', 'workers');
}

export function workerRecordPath(sessionId: string): string {
	return path.join(workersDir(), `${sessionId}.json`);
}

export function workerSecretsPath(): string {
	return path.join(homeRoot(), 'ai', 'worker-secrets.json');
}

export function readWorkerRecord(sessionId: string): WorkerRecord | undefined {
	try {
		const raw = JSON.parse(fs.readFileSync(workerRecordPath(sessionId), 'utf8')) as WorkerRecord;
		if (!raw?.sessionId || !raw.pid) return undefined;
		return raw;
	} catch {
		return undefined;
	}
}

export function writeWorkerRecord(record: WorkerRecord): void {
	fs.mkdirSync(workersDir(), { recursive: true });
	fs.writeFileSync(workerRecordPath(record.sessionId), `${JSON.stringify(record, null, 2)}\n`, 'utf8');
}

export function pidAlive(pid: number): boolean {
	if (!Number.isInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

export function workerOwnsSession(sessionId: string): boolean {
	const record = readWorkerRecord(sessionId);
	return !!record && record.state === 'running' && pidAlive(record.pid);
}

export function readWorkerSecret(serverId: string): string | undefined {
	const fromEnv = process.env.CODEFORGE_WORKER_API_KEY?.trim();
	if (fromEnv) return fromEnv;
	try {
		const raw = JSON.parse(fs.readFileSync(workerSecretsPath(), 'utf8')) as Record<string, unknown>;
		const value = raw[serverId];
		return typeof value === 'string' && value.trim() ? value.trim() : undefined;
	} catch {
		return undefined;
	}
}

export function writeWorkerSecret(serverId: string, apiKey: string): void {
	const file = workerSecretsPath();
	fs.mkdirSync(path.dirname(file), { recursive: true });
	let current: Record<string, string> = {};
	try {
		current = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, string>;
	} catch {
		current = {};
	}
	current[serverId] = apiKey;
	fs.writeFileSync(file, `${JSON.stringify(current, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
}

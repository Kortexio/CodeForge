/**
 * Hash of lines an agent write added, and a report that scores later git commits.
 */

import { createHash } from 'crypto';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { hasAiLine, recordAiLine, saveScoredCommit } from '../storage/stateDb';

const exec = promisify(execFile);

export function lineHash(line: string): string {
	return createHash('sha256').update(line.trim()).digest('hex');
}

/** Lines present in `after` that were not already in `before` (trimmed). */
export function addedLines(before: string, after: string): string[] {
	const counts = new Map<string, number>();
	for (const line of before.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		counts.set(trimmed, (counts.get(trimmed) ?? 0) + 1);
	}
	const added: string[] = [];
	for (const line of after.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		const left = counts.get(trimmed) ?? 0;
		if (left > 0) counts.set(trimmed, left - 1);
		else added.push(trimmed);
	}
	return added;
}

export function recordAddedLines(
	before: string,
	after: string,
	filePath: string,
	sessionId: string | undefined,
	model: string | undefined
): void {
	for (const line of addedLines(before, after)) {
		recordAiLine(lineHash(line), filePath, sessionId, model);
	}
}

export interface ScoredCommit {
	sha: string;
	linesAdded: number;
	aiLines: number;
	humanLines: number;
	pct: number;
}

export async function scoreRecentCommits(repo: string, count = 20): Promise<ScoredCommit[]> {
	const log = await exec('git', ['log', '-n', String(Math.max(1, count)), '--pretty=%H'], { cwd: repo });
	const shas = log.stdout.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
	const scored: ScoredCommit[] = [];
	for (const sha of shas) {
		const show = await exec('git', ['show', '--unified=0', '--format=', sha], { cwd: repo });
		const added = show.stdout
			.split(/\r?\n/)
			.filter(line => line.startsWith('+') && !line.startsWith('+++'))
			.map(line => line.slice(1).trim())
			.filter(Boolean);
		let aiLines = 0;
		for (const line of added) {
			if (hasAiLine(lineHash(line))) aiLines++;
		}
		const row: ScoredCommit = {
			sha,
			linesAdded: added.length,
			aiLines,
			humanLines: added.length - aiLines,
			pct: added.length ? Math.round((aiLines / added.length) * 100) : 0,
		};
		saveScoredCommit(row);
		scored.push(row);
	}
	return scored;
}

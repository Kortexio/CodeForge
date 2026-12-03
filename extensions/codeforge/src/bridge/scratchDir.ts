/**
 * Per-run scratch directory for one-off probes (outside the workspace, removed when the run ends).
 *
 * The agent runs a probe to check boundary values. Without a known place for it, every probe cost a
 * mkdir, a cleanup call, an approval dialog for each write outside the workspace, and path-quoting
 * retries. The harness owns this directory: writes inside it need no approval and the harness
 * deletes it when the run ends, so the model has no cleanup call to make.
 */

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const SCRATCH_ROOT_NAME = 'codeforge-scratch';

/** Scratch directories created by live runs. Only these are exempt from the outside-workspace gate. */
const live = new Set<string>();

export function scratchRoot(): string {
	return path.join(os.tmpdir(), SCRATCH_ROOT_NAME);
}

function isInside(parent: string, target: string): boolean {
	const rel = path.relative(path.resolve(parent), path.resolve(target));
	return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** Create and register a fresh scratch directory for one run. */
export function createScratchDir(): string {
	const dir = path.join(scratchRoot(), `${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`);
	fs.mkdirSync(dir, { recursive: true });
	live.add(dir);
	return dir;
}

/** True when `absPath` is the scratch directory of a live run, or inside it. */
export function isInsideScratch(absPath: string): boolean {
	if (!absPath) return false;
	const target = path.resolve(absPath);
	for (const dir of live) {
		if (path.resolve(dir) === target || isInside(dir, target)) return true;
	}
	return false;
}

/** Unregister and delete a scratch directory. Deletes only directories this module created. */
export function removeScratchDir(dir: string | undefined): void {
	if (!dir) return;
	const wasLive = live.delete(dir);
	if (!wasLive || !isInside(scratchRoot(), dir)) return;
	try {
		fs.rmSync(dir, { recursive: true, force: true });
	} catch {
		/* best effort: the OS temp dir is cleaned eventually */
	}
}

export function liveScratchDirsForTests(): string[] {
	return [...live];
}

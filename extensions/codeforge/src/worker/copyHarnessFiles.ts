/**
 * checks.lock and oracle.json live under .CodeForge/, which git ignores.
 * A worktree or a fresh clone does not receive them unless they are copied.
 */

import * as fs from 'fs';
import * as path from 'path';

const HARNESS_FILES = ['.CodeForge/oracle.json', '.CodeForge/loop/checks.lock'];

export function copyHarnessFiles(sourceRoot: string, targetRoot: string): string[] {
	const copied: string[] = [];
	for (const rel of HARNESS_FILES) {
		const from = path.join(sourceRoot, rel);
		if (!fs.existsSync(from)) continue;
		const to = path.join(targetRoot, rel);
		fs.mkdirSync(path.dirname(to), { recursive: true });
		fs.copyFileSync(from, to);
		copied.push(rel);
	}
	return copied;
}

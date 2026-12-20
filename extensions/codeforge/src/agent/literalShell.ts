/**
 * Run a literal /shell command in the workspace and return combined output.
 */

import { spawn } from 'child_process';

export function runLiteralShell(
	command: string,
	cwd: string,
	timeoutMs = 120_000
): Promise<{ code: number | null; output: string }> {
	const cmd = command.trim();
	if (!cmd) {
		return Promise.resolve({ code: 1, output: 'Error: /shell needs a command.' });
	}
	return new Promise(resolve => {
		const child = spawn(cmd, {
			cwd,
			shell: true,
			windowsHide: true,
		});
		let output = '';
		const take = (chunk: Buffer | string) => {
			output += String(chunk);
			if (output.length > 80_000) output = output.slice(0, 80_000) + '\n…[clipped]';
		};
		child.stdout?.on('data', take);
		child.stderr?.on('data', take);
		const timer = setTimeout(() => {
			child.kill();
			resolve({ code: null, output: `${output}\nError: /shell timed out after ${timeoutMs}ms`.trim() });
		}, timeoutMs);
		child.on('error', err => {
			clearTimeout(timer);
			resolve({ code: 1, output: `Error: ${err.message}` });
		});
		child.on('close', code => {
			clearTimeout(timer);
			resolve({ code, output: output.trim() || `(exit ${code ?? 'null'})` });
		});
	});
}

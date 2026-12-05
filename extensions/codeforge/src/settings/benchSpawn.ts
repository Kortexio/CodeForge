/**
 * The installed editor's process.execPath is CodeForge.exe, not node.
 * Benchmarks spawn that binary, so the child must run as Node.
 */

export function isNodeBinary(execPath: string): boolean {
	return /[/\\]node(\.exe)?$/i.test(execPath);
}

export function benchProcessEnv(
	base: NodeJS.ProcessEnv,
	execPath: string,
	extra: NodeJS.ProcessEnv
): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = { ...base, ...extra };
	if (!isNodeBinary(execPath)) {
		env.ELECTRON_RUN_AS_NODE = '1';
	}
	return env;
}

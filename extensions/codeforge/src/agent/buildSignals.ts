/**
 * Build/test commands and output across toolchains. Pure — no vscode.
 * One table per concern so no stack gets special treatment in the callers.
 */

const BUILD_OR_TEST_COMMAND: readonly RegExp[] = [
	/\bdotnet\s+(build|test)\b/,
	/\bnpm\s+(test|run\s+(build|test\S*|typecheck|lint))\b/,
	/\byarn\s+(build|test|typecheck)\b/,
	/\bpnpm\s+(run\s+)?(build|test|typecheck)\b/,
	/\bbun\s+(run\s+)?(build|test)\b/,
	/\bnpx\s+(vitest|jest|tsc|mocha|playwright\s+test)\b/,
	/\b(vitest|jest|mocha)\b(\s+run)?/,
	/\btsc\b/,
	/\bnode\s+--test\b/,
	/\bpytest\b/,
	/\bpython[0-9.]*\s+-m\s+(pytest|unittest)\b/,
	/\bmvn\s+(-B\s+)?(package|test|verify)\b/,
	/\bgradlew?\s+(build|test)\b/,
	/\bcargo\s+(build|test|check)\b/,
	/\bgo\s+(build|test|vet)\b/,
	/\bmake(\s+(test|check|build))?\s*$/,
];

const TEST_COMMAND: readonly RegExp[] = [
	/\bdotnet\s+test\b/,
	/\bnpm\s+(test|run\s+test\S*)\b/,
	/\byarn\s+test\b/,
	/\bpnpm\s+(run\s+)?test\b/,
	/\bbun\s+(run\s+)?test\b/,
	/\bnpx\s+(vitest|jest|mocha|playwright\s+test)\b/,
	/\b(vitest|jest|mocha)\b/,
	/\bnode\s+--test\b/,
	/\bpytest\b/,
	/\bpython[0-9.]*\s+-m\s+(pytest|unittest)\b/,
	/\bmvn\s+(-B\s+)?test\b/,
	/\bgradlew?\s+test\b/,
	/\bcargo\s+test\b/,
	/\bgo\s+test\b/,
	/\bmake\s+(test|check)\b/,
];

export function isBuildOrTestCommand(command: unknown): boolean {
	const c = String(command ?? '').toLowerCase();
	return BUILD_OR_TEST_COMMAND.some(re => re.test(c));
}

export function isTestCommand(command: unknown): boolean {
	const c = String(command ?? '').toLowerCase();
	return TEST_COMMAND.some(re => re.test(c));
}

/** A compiler error carrying its own code: one line is enough to call the output a build log. */
const CODED_ERROR_LINE: readonly RegExp[] = [
	/\berror\s+[A-Z]{1,6}\d+\b/i, // CS0246, TS2304, MSB1003, NU1101, RZ3906, C2065
	/\berror\[E\d+\]/, // rustc
];

/** One error/failure line from a compiler or test runner. */
const ERROR_LINE: readonly RegExp[] = [
	...CODED_ERROR_LINE,
	/:\s*(fatal\s+)?error\b/i, // gcc/clang/javac/go and many linters
	/^\s*(FAIL|FAILED)\b/, // vitest/jest file line, pytest summary, go package
	/^\s*---\s+FAIL:/, // go test
	/^\s*Failed\s+\S+\s*\[/, // dotnet test
	/^\s*not ok \d+/, // TAP / node --test
	/^\s*[×✗✕]\s+\S/, // vitest/jest/mocha failing test
	/^\s*E\s{2,}\S/, // pytest assertion detail
	/\b(No test suite found|No tests? (found|were found)|Cannot find module|Module not found)\b/i,
	/^\s*(\w*Error|\w*Exception):\s/, // uncaught JS/Python/Java errors
];

/** Final summary lines worth keeping even when the run passed. */
const SUMMARY_LINE: readonly RegExp[] = [
	/Build (succeeded|FAILED)/i,
	/\d+\s+(Warning|Error)\(s\)/,
	/\bTotal tests\b/i,
	/^\s*(Passed|Failed|Skipped|Total):/,
	/\bFailed!|\bPassed!/,
	/^\s*Tests?( Files)?\s+.*\b(passed|failed)\b/i, // vitest/jest
	/^\s*Tests:\s+\d+/, // jest
	/=+\s.*\b(passed|failed|error)\b.*\s=+/i, // pytest
	/\btest result: (ok|FAILED)\b/, // cargo
	/^\s*(ok|FAIL)\s+\S+\s+[\d.]+s/, // go test package line
	/^\s*\d+\s+(passing|failing|pending)\b/, // mocha
	/^# (pass|fail|tests) \d+/, // TAP
	/Found \d+ errors?/i, // tsc
	/\bexit\s+\d+\b/,
];

export function isErrorLine(line: string): boolean {
	return ERROR_LINE.some(re => re.test(line));
}

/** Final count / pass-fail summary lines (safe to keep when exit 0). */
export function isSummaryLine(line: string): boolean {
	return SUMMARY_LINE.some(re => re.test(line));
}

/** Lines a build/test run must never lose when clipped: errors, failures and the summary. */
export function isSignalLine(line: string): boolean {
	return isErrorLine(line) || isSummaryLine(line) || /Assert\.|Expected:|Actual:|Received:/.test(line);
}

/**
 * True when output looks like a compiler/test log that should keep its signal lines.
 * Generic JSON/CLI dumps often contain the word "error", so one weak line is not enough.
 */
export function looksLikeBuildTestOutput(text: string): boolean {
	const lines = String(text ?? '').split(/\r?\n/);
	let errors = 0;
	for (const line of lines) {
		if (SUMMARY_LINE.slice(0, -1).some(re => re.test(line))) return true;
		if (CODED_ERROR_LINE.some(re => re.test(line))) return true;
		if (isErrorLine(line)) errors += 1;
		if (errors >= 2) return true;
	}
	return false;
}

/** Error/failure lines from build or test output, deduplicated, capped at `limit`. */
export function extractBuildErrorLines(output: string, limit = 20): string[] {
	const all = String(output ?? '')
		.split(/\r?\n/)
		.map(l => l.trim().replace(/\s+\[[^\]]+\.(cs|fs|vb)proj\]$/i, ''));
	const lines = all.filter(isErrorLine);
	const generic = lines.length ? [] : all.filter(l => /\berror\b/i.test(l));
	return [...new Set([...lines, ...generic])].slice(0, limit);
}

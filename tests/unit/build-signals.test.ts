/**
 * Build/test output from non-.NET toolchains keeps its error lines when clipped and feeds the
 * build-error list. Fails if detection falls back to .NET-only patterns.
 */
import { clipToolOutput } from '../../extensions/codeforge/src/agent/clip';
import {
	extractBuildErrorLines,
	isBuildOrTestCommand,
	isTestCommand,
	looksLikeBuildTestOutput,
} from '../../extensions/codeforge/src/agent/buildSignals';
import { detectWorkspaceStacks } from '../../extensions/codeforge/src/agent/stackMarkers';
import { extractFactsFromTool } from '../../extensions/codeforge/src/agent/stableFacts';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';

const filler = Array.from({ length: 400 }, (_, i) => `  log line ${i} with some padding text`).join('\n');

const vitestFail = [
	' RUN  v2.1.0 /repo/clone/sim',
	filler,
	' FAIL  test/rng.test.ts [ test/rng.test.ts ]',
	'Error: No test suite found in file /repo/clone/sim/test/rng.test.ts',
	' Test Files  1 failed (1)',
	'      Tests  no tests',
].join('\n');

const tscFail = [
	filler,
	"src/index.ts(3,7): error TS2304: Cannot find name 'createRng'.",
	'Found 1 error in src/index.ts:3',
].join('\n');

describe('buildSignals', () => {
	it('recognizes vitest and tsc output as build/test output', () => {
		expect(looksLikeBuildTestOutput(vitestFail)).toBe(true);
		expect(looksLikeBuildTestOutput(tscFail)).toBe(true);
		expect(looksLikeBuildTestOutput('{"status":"error","items":[1,2,3]}')).toBe(false);
	});

	it('clipping keeps the failing lines from the middle of a long log', () => {
		const vit = clipToolOutput('shell', vitestFail, 2000);
		expect(vit).toContain('FAIL  test/rng.test.ts');
		expect(vit).toContain('No test suite found');
		const ts = clipToolOutput('shell', tscFail, 2000);
		expect(ts).toContain('error TS2304');
	});

	it('extracts error lines from vitest, tsc, pytest and go', () => {
		expect(extractBuildErrorLines(vitestFail)).toEqual(
			expect.arrayContaining([expect.stringContaining('FAIL  test/rng.test.ts')])
		);
		expect(extractBuildErrorLines(tscFail)).toEqual([
			"src/index.ts(3,7): error TS2304: Cannot find name 'createRng'.",
		]);
		expect(extractBuildErrorLines('FAILED tests/test_a.py::test_x - assert 1 == 2')).toHaveLength(1);
		expect(extractBuildErrorLines('--- FAIL: TestAdd (0.00s)')).toHaveLength(1);
	});

	it('recognizes build/test commands across stacks', () => {
		for (const c of ['npx vitest run', 'cd clone/sim && npm test', 'python -m pytest -q', 'cargo test', 'go test ./...', 'dotnet test']) {
			expect(isTestCommand(c)).toBe(true);
		}
		for (const c of ['npx tsc --noEmit', 'npm run build', 'cargo check', 'dotnet build']) {
			expect(isBuildOrTestCommand(c)).toBe(true);
		}
		expect(isBuildOrTestCommand('dir /b')).toBe(false);
	});
});

describe('stable facts stack hints', () => {
	it('a dotnet command in a Node workspace does not add a .NET stack hint', () => {
		const facts = extractFactsFromTool(
			undefined,
			'shell',
			{ command: 'dotnet test clone/sim' },
			'MSBUILD : error MSB1003: Specify a project or solution file.\nexit 1',
			false,
			'C:/ws'
		);
		expect(facts.stackHints).toEqual([]);
		expect(facts.openErrors).toEqual(['MSBUILD : error MSB1003: Specify a project or solution file.']);
	});
});

describe('stackMarkers', () => {
	it('finds markers below the root and skips node_modules', async () => {
		const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cf-stack-'));
		await fs.mkdir(path.join(root, 'src', 'App'), { recursive: true });
		await fs.writeFile(path.join(root, 'src', 'App', 'App.csproj'), '<Project/>');
		await fs.mkdir(path.join(root, 'node_modules', 'x'), { recursive: true });
		await fs.writeFile(path.join(root, 'node_modules', 'x', 'Cargo.toml'), '');
		const s = await detectWorkspaceStacks(root);
		expect([...s.stacks]).toEqual(['dotnet']);
		expect(s.hints).toEqual(['.NET project: src/App/App.csproj']);
		expect(s.projectDirs).toEqual(['src/App']);
	});
});

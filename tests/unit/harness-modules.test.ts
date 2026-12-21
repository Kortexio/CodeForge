/**
 * Unit tests for the pure harness modules: clip, read memory, edit, oracle, toolsets, nudges.
 */

import * as path from 'path';
import { clipBuildOutput, clipData, clipToolOutput } from '../../extensions/codeforge/src/agent/clip';
import {
	formatFileRead,
	invalidatePaths,
	normalizeReadRange,
	rangeStillInContext,
	readAliasesFor,
	readBodyIntact,
	readCoversWholeFile,
	READ_MIN_RANGE_LINES,
	READ_WHOLE_FILE_MAX_CHARS,
	rememberedReadWindow,
	wholeReadIntactFor,
} from '../../extensions/codeforge/src/agent/readMemory';
import { exploreStepBudget, formatSubagentReport } from '../../extensions/codeforge/src/agent/exploreMode';
import { applyEdit, excerptAround } from '../../extensions/codeforge/src/agent/editTool';
import {
	detectOracle,
	formatOracleResult,
	commandNotFound,
	parseCompilerErrors,
	parseOracleConfig,
	serializeOracleConfig,
	parseFailedTests,
	runOracle,
	type OracleFs,
} from '../../extensions/codeforge/src/agent/oracle';
import {
	buildDotnetCommand,
	currentPhase,
	isPartialRewrite,
	isStatusQuestion,
	mentionsErrorFile,
	toolNamesFor,
} from '../../extensions/codeforge/src/agent/toolsets';
import {
	isCanvasScreenshotPunt,
	luminanceGrid,
	parseBlockedClaim,
	specSelfCheckNote,
	unsupportedEvidenceNote,
} from '../../extensions/codeforge/src/agent/nudges';
import {
	appendProjectStatus,
	buildDigest,
	buildHarnessEntry,
	finishTurn,
	formatStatusForPrompt,
	formatStatusMarkdown,
	HISTORY_MAX,
	loadProjectStatus,
	normalizeStatusFile,
	parseRepoSnapshot,
	saveProjectStatus,
	salvageSessionProgress,
	shouldRequireStatusUpdate,
	stalenessLine,
} from '../../extensions/codeforge/src/agent/projectStatus';
import { assembleContext, DEFAULT_BUDGET } from '../../extensions/codeforge/src/context/engine';
import { chunkFile } from '../../extensions/codeforge/src/intelligence/chunker';
import { buildRerankPrompt, parseKeepIndices } from '../../extensions/codeforge/src/intelligence/rerank';
import { formatOutlineBlock } from '../../extensions/codeforge/src/intelligence/lspBridge';
import { pathsNeedingReindex } from '../../extensions/codeforge/src/intelligence/workspaceIndex';
import {
	formatReadLedger,
	midCompactMessages,
	sameToolResultText,
	softCompactToolResults,
	toWireToolArguments,
} from '../../extensions/codeforge/src/agent/toolHistory';
import { parseToolArguments } from '../../extensions/codeforge/src/agent/agentLoop';
import { EXPLORE_MODE } from '../../extensions/codeforge/src/agent/exploreMode';
import { extractBuildErrorLines } from '../../extensions/codeforge/src/governance/guardrailEngine';
import { buildPriorAgentTranscript } from '../../extensions/codeforge/src/agent/priorContext';
import {
	cookbookLines,
	matchSkills,
	parseFrontmatter,
	type SkillDoc,
} from '../../extensions/codeforge/src/skills/skillsRulesLoader';
import { homeRoot, projectMemoryDir } from '../../extensions/codeforge/src/storage/paths';
import * as os from 'os';
import * as fs from 'fs';

const SKILLS_DIR = path.join(__dirname, '..', '..', 'extensions', 'codeforge', 'resources', 'skills');

function diskSkills(): SkillDoc[] {
	return fs.readdirSync(SKILLS_DIR).map(name => {
		const parsed = parseFrontmatter(fs.readFileSync(path.join(SKILLS_DIR, name), 'utf8'));
		const title = String(parsed.meta.name ?? name);
		return {
			id: `global:${title}`,
			scope: 'global' as const,
			title,
			content: parsed.body,
			description: String(parsed.meta.description ?? ''),
			triggers: [title, ...((parsed.meta.triggers as string[]) ?? [])],
		};
	});
}

describe('disk skills', () => {
	const skills = diskSkills();

	it('every skill has a name, description, triggers and fits a prompt block whole', () => {
		expect(skills.length).toBeGreaterThanOrEqual(30);
		for (const s of skills) {
			expect(s.description).toBeTruthy();
			expect(s.triggers.length).toBeGreaterThan(2);
			expect(s.content.length).toBeLessThan(2600);
		}
	});

	it('ships no stack playbook: generic coding requests match no skill', () => {
		const names = (q: string) => matchSkills(skills, q).map(s => s.title).sort();
		expect(skills.map(s => s.title).join(' ')).not.toMatch(/\.NET|xUnit|dotnet/i);
		expect(names('cria um value object Sku com guard clause')).toEqual([]);
		expect(names('adiciona testes unitários para a entity')).toEqual([]);
		expect(names('cria a solution e o scaffold do projeto')).toEqual([]);
		expect(names('muda a cor do botão na página')).toEqual([]);
	});

	it('matches on whole trigger phrases only', () => {
		const synthetic = [
			{ id: 's1', scope: 'global' as const, title: 'Solution setup', content: '', triggers: ['Solution setup', 'solution'] },
		];
		const names = (q: string) => matchSkills(synthetic, q).map(s => s.title);
		expect(names('create the solution')).toEqual(['Solution setup']);
		// "solution" must not match "solutions" / "resolution"
		expect(names('the resolution of the image')).toEqual([]);
	});

	it('cookbook returns one fix line per error code present', () => {
		const synthetic = [
			{
				id: 'c1',
				scope: 'global' as const,
				title: 'Cookbook',
				triggers: ['Cookbook'],
				content: '- E0425 unresolved name → import it.\n- TS2304 cannot find name → add the import.',
			},
		];
		const lines = cookbookLines(synthetic, ['TS2304', 'E0425', 'TS2304', 'TS9999']);
		expect(lines).toHaveLength(2);
		expect(lines[0]).toMatch(/^TS2304 /);
		expect(lines[1]).toMatch(/^E0425 /);
	});
});

describe('clip', () => {
	it('clipData keeps short text and marks cuts on line boundaries', () => {
		expect(clipData('abc', 10)).toBe('abc');
		const text = Array.from({ length: 50 }, (_, i) => `line ${i + 1}`).join('\n');
		const out = clipData(text, 60);
		expect(out).toMatch(/…\[clipped: showing lines 1-\d+ of 50; \d+ chars omitted\]$/);
		expect(out.split('\n').slice(0, -1).every(l => /^line \d+$/.test(l))).toBe(true);
	});

	it('clipBuildOutput never drops compiler errors or the summary', () => {
		const noise = Array.from({ length: 400 }, (_, i) => `  Restoring package ${i} ...`);
		const text = [
			'exit 1',
			...noise.slice(0, 200),
			'src/A/Foo.cs(12,5): error CS0246: The type or namespace name Bar could not be found',
			...noise.slice(200),
			'Build FAILED.',
			'    1 Error(s)',
		].join('\n');
		const out = clipBuildOutput(text, 1500);
		expect(out.length).toBeLessThan(2000);
		expect(out).toContain('error CS0246');
		expect(out).toContain('Build FAILED.');
		expect(out).toContain('1 Error(s)');
		expect(out).toMatch(/…\[\d+ lines omitted\]/);
	});

	it('clipToolOutput uses build clipping for shell output', () => {
		const text = ['exit 1', ...Array.from({ length: 300 }, () => 'x'.repeat(30)), 'error CS1002: ; expected'].join('\n');
		expect(clipToolOutput('shell', text, 800)).toContain('error CS1002');
		expect(clipToolOutput('read', 'y'.repeat(50) + '\n' + 'z'.repeat(50), 60)).toContain('…[clipped');
	});
});

describe('whole-file read', () => {
	it('returns a 200-line file in one call when no range is asked', () => {
		const text = Array.from({ length: 200 }, (_, i) => `line ${i + 1}`).join('\n');
		const out = formatFileRead({ path: 'src/main.ts', text });
		expect(out).toContain('lines 1-200/200');
		expect(out).toContain('line 200');
		expect(out).toContain('(end of file — 200 lines)');
		expect(out).not.toContain('more: startLine');
		expect(readCoversWholeFile(out)).toBe(true);
		expect(readBodyIntact(out)).toBe(true);
	});

	it('honors a real range instead of expanding it to the whole file', () => {
		const text = Array.from({ length: 200 }, (_, i) => `line ${i + 1}`).join('\n');
		const out = formatFileRead({ path: 'src/main.ts', text, startLine: 1, limit: 120 });
		expect(out).toContain('lines 1-120/200');
		expect(out).toContain('line 120');
		expect(out).not.toContain('line 200');
		expect(out).toContain('(lines 1-120 of 200)');
		expect(out).not.toContain('more: startLine');
		expect(readCoversWholeFile(out)).toBe(false);
		expect(readBodyIntact(out)).toBe(false);
	});

	it('strong contract returns the whole file when it fits, even if the call asked for 100 lines', () => {
		const text = Array.from({ length: 200 }, (_, i) => `line ${i + 1}`).join('\n');
		const out = formatFileRead({
			path: 'src/main.ts',
			text,
			startLine: 1,
			limit: 100,
			wholeWhenFits: true,
		});
		expect(out).toContain('lines 1-200/200');
		expect(out).toContain('line 200');
		expect(readCoversWholeFile(out)).toBe(true);
		expect(readBodyIntact(out)).toBe(true);
	});

	it('strong contract still returns one range when the file exceeds the cap', () => {
		const line = 'a'.repeat(80);
		const text = Array.from({ length: 2000 }, () => line).join('\n');
		expect(text.length).toBeGreaterThan(READ_WHOLE_FILE_MAX_CHARS);
		const out = formatFileRead({
			path: 'huge.ts',
			text,
			startLine: 10,
			limit: 80,
			wholeWhenFits: true,
		});
		expect(out).toContain('lines 10-89/2000');
		expect(out).not.toContain('exceeds the read cap');
		expect(readCoversWholeFile(out)).toBe(false);
	});

	it('refuses a file over the character cap without a body or a next page', () => {
		const text = 'x'.repeat(READ_WHOLE_FILE_MAX_CHARS + 1);
		const out = formatFileRead({ path: 'huge.ts', text });
		expect(out).toContain('exceeds the read cap');
		expect(out).toContain(String(text.length));
		expect(out).not.toContain('more: startLine');
		expect(out).not.toContain('x'.repeat(40));
		expect(readCoversWholeFile(out)).toBe(false);
	});

	it('drops a 1-line offset walk so formatFileRead returns the whole file', () => {
		expect(normalizeReadRange({ offset: 1075, limit: 1 })).toEqual({ droppedWindow: true });
		expect(normalizeReadRange({ startLine: 10, limit: READ_MIN_RANGE_LINES })).toEqual({
			droppedWindow: false,
			startLine: 10,
			limit: READ_MIN_RANGE_LINES,
		});
		const text = Array.from({ length: 50 }, (_, i) => `line ${i + 1}`).join('\n');
		const out = formatFileRead({ path: 'src/main.ts', text, startLine: 1075, limit: 1 });
		expect(out).toContain('lines 1-50/50');
		expect(readCoversWholeFile(out)).toBe(true);
	});

	it('returns one explicit range of an oversized file without a next page', () => {
		const line = 'a'.repeat(80);
		const text = Array.from({ length: 2000 }, () => line).join('\n');
		expect(text.length).toBeGreaterThan(READ_WHOLE_FILE_MAX_CHARS);
		const out = formatFileRead({ path: 'huge.ts', text, startLine: 10, limit: 3 });
		expect(out).toContain('lines 10-12/2000');
		expect(out).toContain('(lines 10-12 of 2000)');
		expect(out).not.toContain('more: startLine');
		expect(out.split('\n').filter(l => /^\s+\d+\|/.test(l))).toHaveLength(3);
	});

	it('a clipped whole-file body is not still in context, and a later write clears it', () => {
		const text = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join('\n');
		const full = formatFileRead({ path: 'src/main.ts', text });
		const clipped = clipData(full, 80);
		expect(readCoversWholeFile(clipped)).toBe(true);
		expect(readBodyIntact(clipped)).toBe(false);
		const messages = [
			{ role: 'tool', name: 'read', content: full },
		];
		expect(wholeReadIntactFor(messages, ['src/main.ts'])).toBe(true);
		expect(wholeReadIntactFor([{ role: 'tool', name: 'read', content: clipped }], ['src/main.ts'])).toBe(false);
		expect(
			wholeReadIntactFor(
				[
					...messages,
					{
						role: 'assistant',
						content: '',
						tool_calls: [
							{
								function: {
									name: 'edit',
									arguments: JSON.stringify({ path: 'src/main.ts', old_string: 'a', new_string: 'b' }),
								},
							},
						],
					},
				],
				['src/main.ts']
			)
		).toBe(false);
	});

	it('a range still in the prompt is already in context; a clipped or other range is not', () => {
		const text = Array.from({ length: 200 }, (_, i) => `line ${i + 1}`).join('\n');
		const head = formatFileRead({ path: 'src/main.ts', text, startLine: 1, limit: 100 });
		const tail = formatFileRead({ path: 'src/main.ts', text, startLine: 101, limit: 100 });
		const messages = [{ role: 'tool', name: 'read', content: head }];
		expect(rangeStillInContext(messages, ['src/main.ts'], 1, 100)).toBe(true);
		expect(rangeStillInContext(messages, ['src/main.ts'], 101, 200)).toBe(false);
		expect(rangeStillInContext([{ role: 'tool', name: 'read', content: clipData(head, 80) }], ['src/main.ts'], 1, 100)).toBe(
			false
		);
		expect(
			rangeStillInContext(
				[
					...messages,
					{
						role: 'assistant',
						content: '',
						tool_calls: [
							{ function: { name: 'edit', arguments: JSON.stringify({ path: 'src/main.ts' }) } },
						],
					},
					{ role: 'tool', name: 'read', content: tail },
				],
				['src/main.ts'],
				1,
				100
			)
		).toBe(false);
		expect(rangeStillInContext([{ role: 'tool', name: 'read', content: tail }], ['src/main.ts'], 101, 250)).toBe(true);
	});
});

describe('soft compact no-op', () => {
	it('does not count as a change when every tool result is already under the cap', () => {
		const messages = [
			{ role: 'tool' as const, name: 'read', content: 'FILE a.ts lines 1-1/1\n   1|const x = 1;' },
			{ role: 'user' as const, content: 'go on' },
		];
		const trimmed = softCompactToolResults(messages, 500);
		expect(sameToolResultText(messages, trimmed)).toBe(true);
		const bulky = [
			{ role: 'tool' as const, name: 'read', content: 'x'.repeat(4000) },
			...Array.from({ length: 8 }, () => ({ role: 'tool' as const, name: 'read', content: 'recent' })),
		];
		expect(sameToolResultText(bulky, softCompactToolResults(bulky, 200, 8, 200))).toBe(false);
	});
});

describe('explore subagent report', () => {
	it('keeps the findings and drops a pasted file body', () => {
		const reply = [
			'findings: totals live in Cart.cs',
			'- Services/Cart.cs:40-88',
			'FILE src/a.ts lines 1-2/2',
			'   1|alpha',
			'   2|beta',
			'(end of file — 2 lines)',
			'',
			'done',
		].join('\n');
		const out = formatSubagentReport(reply, 4);
		expect(out).toContain('Subagent report (4 tools)');
		expect(out).toContain('findings: totals live in Cart.cs');
		expect(out).toContain('done');
		expect(out).not.toMatch(/FILE .+ lines/);
		expect(out).not.toContain('alpha');
		expect(exploreStepBudget('quick')).toBe(6);
		expect(exploreStepBudget('very thorough')).toBe(24);
		expect(exploreStepBudget(undefined)).toBe(12);
	});
});

describe('read memory', () => {
	const cache = new Map<string, string>();
	cache.set(
		'readwin:src/a.cs@1@3',
		'FILE src/a.cs lines 1-3/5\n   1|one\n   2|two\n   3|three\n(more: startLine=4)'
	);
	cache.set('readwin:src/a.cs@4@2', 'FILE src/a.cs lines 4-5/5\n   4|four\n   5|five\n(end of file — 5 lines)');

	it('rebuilds a window from earlier reads', () => {
		const out = rememberedReadWindow(cache, ['src/a.cs'], 2, 4);
		expect(out).toContain('lines 2-5/5');
		expect(out).toContain('   2|two');
		expect(out).toContain('   5|five');
		expect(out).toContain('end of file');
		expect(out).not.toContain('more: startLine');
	});

	it('a partial remembered window does not name the next page', () => {
		const out = rememberedReadWindow(cache, ['src/a.cs'], 1, 2);
		expect(out).toContain('(lines 1-2 of 5)');
		expect(out).not.toContain('more: startLine');
	});

	it('returns undefined when a line is missing', () => {
		expect(rememberedReadWindow(cache, ['src/b.cs'], 1, 3)).toBeUndefined();
	});

	it('invalidates a path after it changes', () => {
		const c = new Map(cache);
		const seen = new Set(['src/a.cs']);
		const maxEnd = new Map([['src/a.cs', 5]]);
		invalidatePaths(c, seen, maxEnd, ['src/a.cs']);
		expect([...c.keys()].some(k => k.includes('src/a.cs'))).toBe(false);
		expect(seen.size).toBe(0);
	});

	it('aliases docs/ cards', () => {
		expect(readAliasesFor('c01.md')).toEqual(['c01.md', 'docs/c01.md']);
		expect(readAliasesFor('docs/c01.md')).toEqual(['docs/c01.md', 'c01.md']);
	});
});

describe('edit tool', () => {
	const file = 'class A\n{\n    int X = 1;   \n    int Y = 2;\n}\n';

	it('replaces a unique match', () => {
		const r = applyEdit(file, 'int Y = 2;', 'int Y = 3;');
		expect(r.ok).toBe(true);
		if (r.ok) {
			expect(r.text).toContain('int Y = 3;');
			expect(r.firstLine).toBe(4);
		}
	});

	it('strips read line-number prefixes and tolerates trailing whitespace', () => {
		const r = applyEdit(file, '   3|    int X = 1;', '    int X = 5;');
		expect(r.ok).toBe(true);
		if (r.ok) expect(r.text).toContain('int X = 5;');
	});

	it('keeps CRLF files CRLF', () => {
		const crlf = file.replace(/\n/g, '\r\n');
		const r = applyEdit(crlf, 'int X = 1;   \n    int Y = 2;', 'int X = 1;\n    int Y = 9;');
		expect(r.ok).toBe(true);
		if (r.ok) expect(r.text).toContain('int X = 1;\r\n    int Y = 9;');
	});

	it('reports closest lines when not found', () => {
		const r = applyEdit(file, 'int Z = 2;', 'int Z = 3;');
		expect(r.ok).toBe(false);
		if (!r.ok) {
			expect(r.error).toContain('not found');
			expect(r.error).not.toContain('must match exactly');
			expect(r.error).toContain('Closest window:');
			expect(r.error).toMatch(/\d+\|\s+int [XY]/);
		}
	});

	it('asks for replace_all on multiple matches', () => {
		const r = applyEdit('a\nb\na\n', 'a', 'c');
		expect(r.ok).toBe(false);
		if (!r.ok) expect(r.error).toContain('lines 1, 3');
		const all = applyEdit('a\nb\na\n', 'a', 'c', true);
		expect(all.ok && all.text).toBe('c\nb\nc\n');
		expect(all.ok && all.count).toBe(2);
	});

	it('excerpt caps long spans', () => {
		const text = Array.from({ length: 100 }, (_, i) => `l${i + 1}`).join('\n');
		const ex = excerptAround(text, 10, Array.from({ length: 60 }, () => 'n').join('\n'));
		expect(ex.split('\n').length).toBeLessThanOrEqual(31);
		expect(ex).toContain('lines omitted');
	});
});

describe('oracle', () => {
	function memFs(files: Record<string, string>, dirs: string[] = []): OracleFs {
		const norm = (p: string) => p.replace(/\\/g, '/');
		const root = '/ws';
		const abs = (rel: string) => norm(path.join(root, rel));
		const fileMap = new Map(Object.entries(files).map(([k, v]) => [abs(k), v]));
		const dirSet = new Set([norm(root), ...dirs.map(abs)]);
		for (const f of Object.keys(files)) {
			let d = path.posix.dirname(f);
			while (d && d !== '.') {
				dirSet.add(abs(d));
				d = path.posix.dirname(d);
			}
		}
		return {
			exists: p => fileMap.has(norm(p)) || dirSet.has(norm(p)),
			readText: p => fileMap.get(norm(p)),
			isDir: p => dirSet.has(norm(p)),
			list: p => {
				const base = norm(p).replace(/\/$/, '');
				const names = new Set<string>();
				for (const k of [...fileMap.keys(), ...dirSet]) {
					if (k.startsWith(base + '/')) names.add(k.slice(base.length + 1).split('/')[0]);
				}
				return [...names];
			},
		};
	}

	it('reads only the declared verification in .CodeForge/oracle.json', () => {
		expect(detectOracle('/ws', memFs({ '.CodeForge/oracle.json': '{"command":"make check"}' }))).toEqual({
			commands: ['make check'],
		});
		expect(
			detectOracle('/ws', memFs({ '.CodeForge/oracle.json': '{"commands":["cargo build"," cargo test ",""]}' }))
		).toEqual({ commands: ['cargo build', 'cargo test'] });
		expect(detectOracle('/ws', memFs({ '.CodeForge/oracle.json': '{"none":"static site, no build"}' }))).toEqual({
			commands: [],
			none: 'static site, no build',
		});
		expect(detectOracle('/ws', memFs({ '.CodeForge/oracle.json': '{"commands":[]}' }))).toBeUndefined();
		expect(detectOracle('/ws', memFs({ '.CodeForge/oracle.json': 'not json' }))).toBeUndefined();
	});

	it('does not guess a verification from build files of any stack', () => {
		const stacks: Array<Record<string, string>> = [
			{ 'Acme.slnx': '', 'src/Lib/Lib.csproj': '<Project/>' },
			{ 'package.json': JSON.stringify({ scripts: { build: 'tsc', test: 'node --test' } }) },
			{ 'pyproject.toml': '[project]\nname = "x"', 'tests/test_x.py': '' },
			{ 'go.mod': 'module x', 'x_test.go': '' },
			{ 'Cargo.toml': '[package]\nname = "x"' },
		];
		for (const files of stacks) {
			expect(detectOracle('/ws', memFs(files))).toBeUndefined();
		}
	});

	it('round-trips the recorded config', () => {
		expect(parseOracleConfig(JSON.parse(serializeOracleConfig({ commands: ['go build ./...', 'go test ./...'] })))).toEqual({
			commands: ['go build ./...', 'go test ./...'],
		});
		expect(parseOracleConfig(JSON.parse(serializeOracleConfig({ commands: [], none: 'docs only' })))).toEqual({
			commands: [],
			none: 'docs only',
		});
	});

	it('tells a missing program from a failing one', () => {
		expect(commandNotFound("exit 9009\n'pytest' is not recognized as an internal or external command,")).toBe(true);
		expect(commandNotFound('exit 127\nbash: cargo: command not found')).toBe(true);
		expect(commandNotFound('exit 1\nFAILED tests/test_cart.py::test_total - assert 3 == 4')).toBe(false);
		expect(commandNotFound('exit 0\nok')).toBe(false);
		// Clean pt-BR UTF-8 (exit 1, not 9009 — common on localized Windows).
		expect(
			commandNotFound(
				"exit 1\n'cf-no-such-program-xyz' não é reconhecido como um comando interno\nou externo, um programa operável ou um arquivo em lotes."
			)
		).toBe(true);
		// OEM bytes decoded as UTF-8 → U+FFFD between letters (A/B sandbox path).
		expect(
			commandNotFound(
				"exit 1\n'cf-no-such-program-xyz' n\uFFFDo \uFFFD reconhecido como um comando interno\nou externo"
			)
		).toBe(true);
		// latin1 mojibake of the same message.
		expect(
			commandNotFound(
				"exit 1\n'x' nÃ£o Ã© reconhecido como um comando interno"
			)
		).toBe(true);
	});

	it('parses compiler errors and failed tests from several toolchains', () => {
		const out = [
			'C:\\ws\\src\\Foo.cs(12,5): error CS0246: Type Bar not found [C:\\ws\\src\\Lib.csproj]',
			'C:\\ws\\src\\Foo.cs(12,5): error CS0246: Type Bar not found [C:\\ws\\src\\Lib.csproj]',
			'src/app.ts(3,7): error TS2304: Cannot find name \'x\'.',
			'src/main.c:10:5: error: expected \';\' before \'}\' token',
			'src/lib.rs:4:9: error[E0425]: cannot find value `y` in this scope',
			'error NU1101: Unable to find package Foo.Bar',
			'  Failed Acme.Tests.CartTests.Total_IncludesTax [12 ms]',
			'not ok 3 - totals round half up',
			'FAILED tests/test_cart.py::test_total - assert 3 == 4',
			'--- FAIL: TestTotal (0.00s)',
		].join('\n');
		const errors = parseCompilerErrors(out);
		expect(errors.map(e => `${e.file}:${e.line}:${e.code}`)).toEqual([
			'C:/ws/src/Foo.cs:12:CS0246',
			'src/app.ts:3:TS2304',
			'src/main.c:10:',
			'src/lib.rs:4:E0425',
			':0:NU1101',
		]);
		expect(parseFailedTests(out)).toEqual([
			'Acme.Tests.CartTests.Total_IncludesTax',
			'totals round half up',
			'tests/test_cart.py::test_total',
			'TestTotal',
		]);
	});

	it('runOracle stops at the first failing command', async () => {
		const ran: string[] = [];
		const r = await runOracle({ commands: ['build', 'test'] }, async c => {
			ran.push(c);
			return 'exit 1\nsrc/A.cs(3,1): error CS1002: ; expected';
		});
		expect(ran).toEqual(['build']);
		expect(r.ok).toBe(false);
		const text = formatOracleResult(r, 'finish');
		expect(text).toContain('RED');
		expect(text).toContain('src/A.cs:3 CS1002');
		const green = await runOracle({ commands: ['build'] }, async () => 'exit 0\nok');
		expect(formatOracleResult(green, 'finish')).toContain('GREEN');
	});
});

describe('toolsets', () => {
	const all = ['read', 'retrieve', 'list', 'search', 'edit', 'write', 'dotnet', 'shell', 'git_status', 'wiki_read', 'mcp_call', 'diagnostics'];

	it('picks the phase from task and build state', () => {
		expect(currentPhase('Encontre os bugs em Cart.cs', { buildRed: false })).toBe('review');
		expect(currentPhase('Implementa o card C01', { buildRed: true })).toBe('fix');
		expect(currentPhase('Implementa o card C01', { buildRed: false })).toBe('implement');
		expect(currentPhase('o que faz este projeto?', { buildRed: false })).toBe('explore');
	});

	it('returns CORE (+ groups/mcp); status questions only get update_status', () => {
		const coreOnly = toolNamesFor('explore', 'o que faz?', {
			weakProfile: true,
			allNames: all,
			mcpAvailable: true,
		});
		expect(coreOnly.has('write')).toBe(true);
		expect(coreOnly.has('shell')).toBe(true);
		expect(coreOnly.has('mcp_call')).toBe(true);
		expect(coreOnly.has('git_status')).toBe(false);
		expect(coreOnly.has('wiki_read')).toBe(false);
		const withGit = toolNamesFor('implement', 'faz commit no git', {
			weakProfile: true,
			allNames: all,
			mcpAvailable: true,
			toolGroups: ['git'],
		});
		expect(withGit.has('git_status')).toBe(true);
		expect(withGit.has('mcp_call')).toBe(true);
		const statusOnly = toolNamesFor('explore', 'onde paramos no projeto?', {
			weakProfile: false,
			allNames: [...all, 'update_status', 'shell', 'git_status'],
		});
		expect([...statusOnly]).toEqual(['update_status']);
		expect(isStatusQuestion('onde paramos?')).toBe(true);
		expect(isStatusQuestion('continua de onde paramos')).toBe(false);
		expect(
			isStatusQuestion('analise os documentos e o código e me diga em que ponto estamos')
		).toBe(false);
		const analyzeStatus = toolNamesFor(
			'explore',
			'analise os documentos e o código e me diga em que ponto estamos',
			{ weakProfile: false, allNames: [...all, 'update_status', 'read', 'shell'] }
		);
		expect(analyzeStatus.has('read')).toBe(true);
		expect(analyzeStatus.has('update_status')).toBe(true);
	});
	it('detects partial rewrites', () => {
		const old = Array.from({ length: 20 }, (_, i) => `var line${i} = ${i};`).join('\n');
		const partial = old.split('\n').slice(0, 15).join('\n') + '\nvar extra = 1;';
		expect(isPartialRewrite(old, partial)).toBe(true);
		expect(isPartialRewrite(old, 'totally\nnew\ncontent here')).toBe(false);
	});

	it('recognises reads of files named in errors', () => {
		const errs = ['src/Acme/Cart.cs(3,1): error CS1002: ; expected'];
		expect(mentionsErrorFile('src\\Acme\\Cart.cs', errs)).toBe(true);
		expect(mentionsErrorFile('Cart.cs', errs)).toBe(true);
		expect(mentionsErrorFile('src/Other.cs', errs)).toBe(false);
	});

	it('builds dotnet commands and rejects invalid input', () => {
		expect(buildDotnetCommand({ action: 'new', template: 'classlib', name: 'Acme.Core', output: 'src/Acme Core' })).toEqual({
			command: 'dotnet new classlib -n Acme.Core -o "src/Acme Core"',
		});
		expect(buildDotnetCommand({ action: 'test', project: 'Acme.slnx', filter: 'Cart' })).toEqual({
			command: 'dotnet test Acme.slnx -nologo -v q --filter Cart',
		});
		expect(buildDotnetCommand({ action: 'new', template: 'solution', output: 'Acme.Router.sln' })).toEqual({
			command: 'dotnet new solution --format sln -n Acme.Router',
		});
		expect(buildDotnetCommand({ action: 'new', template: 'sln', name: 'Acme.Router.slnx' })).toEqual({
			command: 'dotnet new sln --format slnx -n Acme.Router',
		});
		expect(buildDotnetCommand({ action: 'new', template: 'sln', output: 'build/Acme.slnx' })).toEqual({
			command: 'dotnet new sln --format slnx -n Acme -o build',
		});
		expect(buildDotnetCommand({ action: 'new', template: 'sln', name: 'Acme' })).toEqual({
			command: 'dotnet new sln -n Acme',
		});
		expect('error' in buildDotnetCommand({ action: 'new' })).toBe(true);
		expect('error' in buildDotnetCommand({ action: 'publish' })).toBe(true);
	});
});

describe('nudges', () => {
	it('parses blocked claims', () => {
		expect(parseBlockedClaim('Resumo...\nblocked: falta o SDK .NET 9')).toBe('falta o SDK .NET 9');
		expect(parseBlockedClaim('bloqueado: sem acesso à rede')).toBe('sem acesso à rede');
		expect(parseBlockedClaim('not blocked here')).toBeUndefined();
	});

	it('rejects a blocked finish that punts a captured canvas to the user', () => {
		expect(
			isCanvasScreenshotPunt(
				'browser tools cannot capture the canvas-based rendering (Three.js). Open the URL in your browser to test'
			)
		).toBe(true);
		expect(isCanvasScreenshotPunt('falta o SDK .NET 9')).toBe(false);
	});

	it('rejects a finish that invents a coordinate or a move the screenshot did not show', () => {
		const grid = '............\n............\n............\n............\n............\n............';
		const shot = `Luminance grid (left to right):\n${grid}\n`;
		expect(luminanceGrid(shot)).toBe(grid);
		const lie = 'P1 se moveu de (2.5, 3.5) para (3.5, 3.5).';
		expect(unsupportedEvidenceNote(lie, shot, { previous: grid, latest: grid })).toMatch(/2\.5, 3\.5/);
		expect(unsupportedEvidenceNote(lie, `${shot} (2.5, 3.5) (3.5, 3.5)`, { previous: 'a', latest: 'b' })).toBeUndefined();
		expect(unsupportedEvidenceNote('The build passed.', shot)).toBeUndefined();
	});

	it('spec self-check requires executing boundary values, not re-reading', () => {
		const note = specSelfCheckNote({
			sourcePaths: ['src/pricing/coupons.js'],
			specPaths: ['docs/pricing.md'],
			testPaths: [],
		});
		expect(note).toContain('src/pricing/coupons.js');
		expect(note).toContain('docs/pricing.md');
		expect(note).toMatch(/Reading the code is not proof/);
		expect(note).toMatch(/execute the code at the exact boundary value/);
		expect(note).toMatch(/parse to midnight/);
		expect(note).toMatch(/Do not create, edit or delete any file under a test directory/);
		expect(note).toMatch(/outside the workspace \(OS temp dir\) and delete it before finishing/);
		expect(note).toMatch(/do not scaffold a new project or test file/);
		expect(note).not.toMatch(/do not modify existing test files/);
		expect(note).not.toMatch(/update tests if needed/);
	});
});

describe('prior context after writes', () => {
	const t = (name: string, args: Record<string, unknown>, output: string) => ({
		id: `${name}-${Math.random()}`,
		name,
		arguments: args,
		output,
		success: true,
		durationMs: 1,
		timestamp: new Date().toISOString(),
	});

	it('does not show a read body for a file that was edited afterwards', () => {
		const traces = [
			t('read', { path: 'src/Cart.cs' }, 'FILE src/Cart.cs lines 1-1/1\n   1|OLD BODY'),
			t('edit', { path: 'src/Cart.cs', old_string: 'OLD', new_string: 'NEW' }, 'Edited src/Cart.cs'),
			t('list', { path: 'src' }, 'Cart.cs'),
		];
		const text = buildPriorAgentTranscript(traces, 20000, 32000) ?? '';
		expect(text).not.toContain('OLD BODY');
		expect(text).toContain('Edited src/Cart.cs');
	});
});

describe('guardrail error lines', () => {
	it('keeps compiler errors and failed tests, deduplicated', () => {
		const out = [
			'src/A.cs(1,1): error CS1002: ; expected [src/A.csproj]',
			'src/A.cs(1,1): error CS1002: ; expected [src/A.csproj]',
			'  Failed Acme.Tests.X [3 ms]',
			'some error text in a log line',
		].join('\n');
		expect(extractBuildErrorLines(out)).toEqual(['src/A.cs(1,1): error CS1002: ; expected', 'Failed Acme.Tests.X [3 ms]']);
	});
});

describe('project status', () => {
	it('formats the standing note and requires one update before the final reply', () => {
		const file = normalizeStatusFile({
			version: 2,
			current: {
				updatedAt: '2026-09-25T00:00:00.000Z',
				source: 'model',
				objective: 'Ship the cart',
				stoppedAt: 'Cart total is implemented; tests not run',
				next: 'Run the cart tests',
				blockers: '',
				files: ['src/Cart.cs'],
				outcome: 'done',
			},
			history: [],
			digest: 'Cart work in progress',
		});
		expect(file).not.toBeNull();
		const block = formatStatusForPrompt(file!, { statusQuestion: true });
		expect(block).toContain('Stopped at: Cart total is implemented');
		expect(block).toContain('src/Cart.cs');
		expect(block).toContain('Digest');
		// Soft preference only — harness no longer hard-requires update_status before finish.
		expect(shouldRequireStatusUpdate({ alreadyUpdated: false, nudges: 0 })).toBe(false);
		expect(shouldRequireStatusUpdate({ alreadyUpdated: true, nudges: 0 })).toBe(false);
		expect(shouldRequireStatusUpdate({ isolated: true, alreadyUpdated: false, nudges: 0 })).toBe(false);
		expect(shouldRequireStatusUpdate({ alreadyUpdated: false, nudges: 1 })).toBe(false);
	});

	it('promotes flat v1 on disk to v2 current and appends history', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-status-'));
		const mem = projectMemoryDir(root);
		fs.mkdirSync(mem, { recursive: true });
		fs.writeFileSync(
			path.join(mem, 'status.json'),
			JSON.stringify({
				updatedAt: '2026-01-01T00:00:00.000Z',
				objective: 'v1',
				stoppedAt: 'legacy stop',
				next: '',
				blockers: '',
				files: [],
			}),
			'utf8'
		);
		const loaded = await loadProjectStatus(root);
		expect(loaded?.version).toBe(2);
		expect(loaded?.current.stoppedAt).toBe('legacy stop');
		await saveProjectStatus(root, {
			objective: 'v2',
			stoppedAt: 'new stop',
			next: 'continue',
		});
		const next = await loadProjectStatus(root);
		expect(next?.current.stoppedAt).toBe('new stop');
		expect(next?.history[0]?.stoppedAt).toBe('legacy stop');
		fs.rmSync(root, { recursive: true, force: true });
	});

	it('caps history and prefers rolling summary for the digest', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-status-'));
		for (let i = 0; i < HISTORY_MAX + 5; i++) {
			await appendProjectStatus(root, {
				source: 'harness',
				outcome: 'done',
				objective: `t${i}`,
				stoppedAt: `stop-${i}`,
			});
		}
		const file = await loadProjectStatus(root);
		expect(file?.history.length).toBeLessThanOrEqual(HISTORY_MAX);
		expect(buildDigest({ rollingSummary: 'Rolling story of the cart.', entries: file!.history })).toContain(
			'Rolling story'
		);
		expect(buildDigest({ entries: [{ stoppedAt: 'a' }, { stoppedAt: 'b' }] as never })).toContain('a');
		fs.rmSync(root, { recursive: true, force: true });
	});

	it('builds a mechanical harness entry and finishTurn writes once per turn', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-status-'));
		const entry = buildHarnessEntry({
			task: 'Ship cart',
			actionsSummary: 'Progress: writes=1',
			files: ['src/Cart.cs'],
			openErrors: ['CS1002'],
			outcome: 'max-steps',
		});
		expect(entry.source).toBe('harness');
		expect(entry.files).toContain('src/Cart.cs');
		expect(entry.outcome).toBe('max-steps');

		expect(
			await finishTurn({
				workspaceRoot: root,
				task: 'Ship cart',
				modelUpdated: false,
				actionsSummary: 'Progress: writes=1',
				files: ['src/Cart.cs'],
				outcome: 'max-steps',
			})
		).toBe('written');
		expect(
			await finishTurn({
				workspaceRoot: root,
				isolated: true,
				task: 'ignored',
				modelUpdated: false,
				actionsSummary: 'x',
				files: [],
				outcome: 'done',
			})
		).toBe('skipped');
		expect(
			await finishTurn({
				workspaceRoot: root,
				depth: 1,
				task: 'ignored',
				modelUpdated: false,
				actionsSummary: 'x',
				files: [],
				outcome: 'done',
			})
		).toBe('skipped');

		await saveProjectStatus(root, {
			objective: 'model wrote',
			stoppedAt: 'model stop',
			next: 'n',
			files: ['a.cs'],
		});
		expect(
			await finishTurn({
				workspaceRoot: root,
				task: 'Ship cart',
				modelUpdated: true,
				actionsSummary: 'Progress: writes=2',
				files: ['b.cs'],
				outcome: 'done',
			})
		).toBe('merged');
		const after = await loadProjectStatus(root);
		expect(after?.current.stoppedAt).toBe('model stop');
		expect(after?.current.files).toEqual(expect.arrayContaining(['a.cs', 'b.cs']));
		fs.rmSync(root, { recursive: true, force: true });
	});

	it('serialises concurrent appends without dropping entries', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-status-'));
		await Promise.all(
			[1, 2, 3, 4, 5].map(i =>
				appendProjectStatus(root, {
					source: 'harness',
					outcome: 'done',
					objective: `o${i}`,
					stoppedAt: `s${i}`,
				})
			)
		);
		const file = await loadProjectStatus(root);
		expect(file?.current.stoppedAt).toMatch(/^s\d$/);
		expect((file?.history.length ?? 0) + 1).toBe(5);
		fs.rmSync(root, { recursive: true, force: true });
	});

	it('marks staleness when HEAD differs and writes status.md', async () => {
		const saved = parseRepoSnapshot({
			head: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
			statusShort: '## main\n M src/A.cs',
		})!;
		const live = parseRepoSnapshot({
			head: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
			statusShort: '## main\n M src/B.cs',
		})!;
		expect(stalenessLine(saved, live)).toContain('status is from');
		expect(stalenessLine(saved, saved)).toBe('');

		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-status-'));
		await saveProjectStatus(root, {
			objective: 'Cart',
			stoppedAt: 'Totals are in',
			next: 'Tests',
		});
		const md = fs.readFileSync(path.join(projectMemoryDir(root), 'status.md'), 'utf8');
		expect(md).toContain('Totals are in');
		expect(formatStatusMarkdown((await loadProjectStatus(root))!)).toContain('Totals are in');
		fs.rmSync(root, { recursive: true, force: true });
	});

	it('includes status in assembleContext budget', () => {
		expect(DEFAULT_BUDGET.alloc.status).toBeGreaterThan(0);
		const assembled = assembleContext(
			[{ kind: 'status', priority: 96, content: '## PROJECT STATUS\nStopped at: here' }],
			DEFAULT_BUDGET
		);
		expect(assembled.included).toContain('status');
		expect(assembled.markdown).toContain('Stopped at: here');
	});

	it('keeps a project stop point when the session text would replace it, and writes one when the file is empty', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-status-'));
		await saveProjectStatus(root, {
			objective: 'Cart',
			stoppedAt: 'Totals are in',
			next: 'Tests',
		});
		expect(
			await salvageSessionProgress({
				workspaceFolder: root,
				task: 'other chat',
				rollingSummary: 'session-only note',
			})
		).toBe('kept');
		expect((await loadProjectStatus(root))?.current.stoppedAt).toBe('Totals are in');

		const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-status-'));
		expect(
			await salvageSessionProgress({
				workspaceFolder: empty,
				task: 'Cart',
				lastAssistant: 'Stopped after the total method.',
			})
		).toBe('written');
		expect((await loadProjectStatus(empty))?.current.stoppedAt).toBe('Stopped after the total method.');
		fs.rmSync(root, { recursive: true, force: true });
		fs.rmSync(empty, { recursive: true, force: true });
	});
});

describe('chunker', () => {
	it('chunks by symbols when provided', () => {
		const lines = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`);
		const text = lines.join('\n');
		const chunks = chunkFile('Src/Cart.cs', text, [
			{ name: 'Cart', startLine: 1, endLine: 40 },
			{ name: 'Total', startLine: 10, endLine: 25, parents: ['Cart'] },
		]);
		expect(chunks.length).toBeGreaterThan(0);
		expect(chunks.some(c => c.symbol === 'Cart.Total' || c.header.includes('Cart.Total'))).toBe(true);
		expect(chunks[0].text).toContain('Src/Cart.cs');
	});

	it('falls back to blank-line blocks without symbols', () => {
		const blockA = Array.from({ length: 25 }, (_, i) => `a${i}`).join('\n');
		const blockB = Array.from({ length: 25 }, (_, i) => `b${i}`).join('\n');
		const text = `${blockA}\n\n${blockB}`;
		const chunks = chunkFile('a.ts', text);
		expect(chunks.length).toBeGreaterThanOrEqual(1);
		expect(chunks.every(c => c.endLine >= c.startLine)).toBe(true);
	});
});

describe('index incremental', () => {
	it('skips paths whose hash is unchanged', () => {
		expect(
			pathsNeedingReindex(
				[
					{ path: 'a.ts', hash: 'aaa' },
					{ path: 'b.ts', hash: 'bbb' },
				],
				[
					{ path: 'a.ts', hash: 'aaa' },
					{ path: 'b.ts', hash: 'BBB' },
					{ path: 'c.ts', hash: 'ccc' },
				]
			)
		).toEqual(['b.ts', 'c.ts']);
	});
});

describe('rerank', () => {
	it('builds a prompt and parses keep indices', () => {
		const prompt = buildRerankPrompt(
			'cart total',
			[
				{ path: 'a.ts', startLine: 1, endLine: 10, text: 'function total() {}' },
				{ path: 'b.ts', startLine: 5, endLine: 20, text: 'unrelated' },
			],
			2
		);
		expect(prompt).toContain('cart total');
		expect(prompt).toContain('[0]');
		expect(parseKeepIndices('{"keep":[1,0]}', 2)).toEqual([1, 0]);
		expect(parseKeepIndices('not json', 2)).toEqual([]);
		expect(parseKeepIndices('{"keep":[9]}', 2)).toEqual([]);
	});
});

describe('outline format', () => {
	it('formats symbol ranges for read tool', () => {
		const block = formatOutlineBlock(
			[
				{ name: 'Cart', kind: 'Class', startLine: 1, endLine: 80, depth: 0 },
				{ name: 'Total', kind: 'Method', startLine: 10, endLine: 25, depth: 1 },
			],
			40
		);
		expect(block).toContain('OUTLINE');
		expect(block).toContain('Cart (Class) L1-80');
		expect(block).toContain('Total (Method) L10-25');
	});
});

describe('assembleContext items', () => {
	it('drops low-priority items instead of truncating mid-item', () => {
		const assembled = assembleContext(
			[
				{
					kind: 'retrieve',
					priority: 70,
					content: '### RETRIEVE',
					items: [
						{ text: '### RETRIEVE', priority: 200 },
						{ text: 'HIT_HIGH ' + 'x'.repeat(200), priority: 90 },
						{ text: 'HIT_LOW ' + 'y'.repeat(200), priority: 10 },
					],
				},
			],
			{ total: 200, alloc: { retrieve: 0.5 } }
		);
		expect(assembled.markdown).toContain('HIT_HIGH');
		// With a tiny budget, the low-priority hit may be omitted entirely.
		expect(assembled.included).toContain('retrieve');
	});

	it('does not truncate status when noTruncate is set', () => {
		const long = 'STATUS ' + 'z'.repeat(5000);
		const assembled = assembleContext(
			[{ kind: 'status', priority: 96, content: long, noTruncate: true }],
			{ total: 100, alloc: { status: 0.01 } }
		);
		expect(assembled.markdown).toBe(long);
		expect(assembled.markdown).not.toContain('truncated');
	});
});

describe('FILES ALREADY READ ledger', () => {
	it('merges overlapping ranges', () => {
		const ledger = formatReadLedger(
			new Map([
				[
					'src/a.ts',
					[
						{ start: 1, end: 120 },
						{ start: 100, end: 200 },
						{ start: 300, end: 380 },
					],
				],
			])
		);
		expect(ledger).toContain('src/a.ts: L1-200, L300-380');
	});

	it('embeds ledger in mid compact digest', () => {
		const messages: Array<{
			role: 'system' | 'user' | 'assistant' | 'tool';
			content: string;
			tool_call_id?: string;
			name?: string;
			tool_calls?: Array<{
				id: string;
				type: 'function';
				function: { name: string; arguments: string };
			}>;
		}> = [{ role: 'system', content: 'sys' }];
		for (let i = 0; i < 10; i++) {
			const id = `c${i}`;
			messages.push({
				role: 'assistant',
				content: '',
				tool_calls: [
					{
						id,
						type: 'function',
						function: { name: 'read', arguments: `{"path":"f${i}.ts"}` },
					},
				],
			});
			messages.push({
				role: 'tool',
				tool_call_id: id,
				name: 'read',
				content: `FILE f${i}.ts lines 1-10/10\n1|x`,
			});
		}
		messages.push({ role: 'assistant', content: 'done' });
		const next = midCompactMessages(messages, 'sys', {
			readLedger: 'src/a.ts: L1-120',
		});
		const user = next.find(m => m.role === 'user');
		expect(String(user?.content)).toContain('FILES ALREADY READ');
		expect(String(user?.content)).toContain('src/a.ts: L1-120');
	});
});

describe('wire-safe tool arguments', () => {
	const isObjectJson = (s: string) => {
		const v = JSON.parse(s) as unknown;
		return !!v && typeof v === 'object' && !Array.isArray(v);
	};

	it('passes valid arguments through unchanged', () => {
		const raw = '{"path":"a.ts","content":"x"}';
		expect(toWireToolArguments(raw, parseToolArguments)).toBe(raw);
	});

	it('repairs a write cut off mid-string and clips the huge content', () => {
		const body = '<!DOCTYPE html>\\n<html lang=\\"pt-BR\\">\\n' + 'x'.repeat(35000);
		const raw = `{"path":"index.html","content":"${body}`;
		expect(() => JSON.parse(raw)).toThrow();
		const wire = toWireToolArguments(raw, parseToolArguments);
		expect(isObjectJson(wire)).toBe(true);
		const parsed = JSON.parse(wire) as { path: string; content: string };
		expect(parsed.path).toBe('index.html');
		expect(parsed.content.length).toBeLessThan(2500);
		expect(parsed.content).toContain('…[clipped:');
	});

	it('replaces unrepairable arguments with a valid stand-in', () => {
		const raw = '<parameter=path>a.ts</parameter> {{{"';
		const wire = toWireToolArguments(raw, () => {
			throw new Error('nope');
		});
		expect(isObjectJson(wire)).toBe(true);
		expect(wire).toContain('not valid JSON');
	});
});

describe('explore mode', () => {
	it('registers as a read-oriented mode definition', () => {
		expect(EXPLORE_MODE.id).toBe('explore');
		expect(EXPLORE_MODE.systemPrompt).toMatch(/read-only/i);
		expect(EXPLORE_MODE.systemPrompt).toMatch(/path:startLine-endLine/);
	});
});

describe('homeRoot', () => {
	const prev = process.env.CODEFORGE_HOME;
	afterEach(() => {
		if (prev === undefined) delete process.env.CODEFORGE_HOME;
		else process.env.CODEFORGE_HOME = prev;
	});

	it('respects CODEFORGE_HOME override', () => {
		const override = path.join(os.tmpdir(), 'cf-home-override-test');
		process.env.CODEFORGE_HOME = override;
		expect(homeRoot()).toBe(override);
	});

	it('trims CODEFORGE_HOME and falls back when empty', () => {
		process.env.CODEFORGE_HOME = '  ';
		expect(homeRoot()).toBe(path.join(os.homedir(), '.CodeForge'));
	});
});

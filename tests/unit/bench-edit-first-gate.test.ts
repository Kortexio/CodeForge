/**
 * edit-first metric and the offline regression gate (benchmarks/editFirst.mjs, regressionGate.mjs).
 * Both are ESM, so they run in a child node process like the external-agents test.
 */
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

const ROOT = path.resolve(__dirname, '..', '..');
const BENCH = path.join(ROOT, 'benchmarks');

function fileUrl(p: string): string {
	return 'file:///' + p.replace(/\\/g, '/');
}

function runModule<T>(file: string, script: string): T {
	const code = `import(${JSON.stringify(fileUrl(path.join(BENCH, file)))}).then(async m => {
		const out = await (async () => { ${script} })();
		process.stdout.write(JSON.stringify(out));
	}).catch(err => { process.stderr.write(String(err?.stack || err)); process.exit(1); });`;
	const r = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', timeout: 30_000 });
	if (r.status !== 0) throw new Error(`child failed: ${r.stderr}`);
	return JSON.parse(r.stdout) as T;
}

function editFirst(activities: unknown[]): number | null {
	return runModule<number | null>(
		'editFirst.mjs',
		`return m.computeEditFirstStep(${JSON.stringify(activities)});`
	);
}

type Gate = {
	ok: boolean;
	notRun?: boolean;
	reason?: string;
	compared: number;
	regressions: Array<{ task: string; field: string; baseline: unknown; candidate: unknown }>;
	skipped: Array<{ task: string; reason: string }>;
};

function gate(
	baseline: unknown,
	candidate: unknown,
	stepsTolerance: number,
	firstCallToleranceMs = 0
): Gate {
	return runModule<Gate>(
		'regressionGate.mjs',
		`return m.compareBenchResults(${JSON.stringify(baseline)}, ${JSON.stringify(candidate)}, { stepsTolerance: ${stepsTolerance}, firstCallToleranceMs: ${firstCallToleranceMs} });`
	);
}

const tool = (name: string, extra: Record<string, unknown> = {}) => ({
	kind: 'tool',
	tool: name,
	toolStatus: 'ok',
	success: true,
	...extra,
});

describe('editFirstStep', () => {
	it('is the index of the first mutation: read then edit gives 2', () => {
		expect(editFirst([tool('read'), tool('edit')])).toBe(2);
	});

	it('is null when the run only reads', () => {
		expect(editFirst([tool('read'), tool('search'), tool('read')])).toBeNull();
	});

	it('does not count a checkpoint or a context row as a call', () => {
		expect(
			editFirst([
				tool('read'),
				{ kind: 'checkpoint', label: 'Finish refused' },
				{ kind: 'context', label: 'Lean context' },
				{ kind: 'protocol', label: 'sample' },
				tool('write'),
			])
		).toBe(2);
	});

	it('counts one call per toolCallId: the running row is not a call', () => {
		expect(
			editFirst([
				tool('read', { toolStatus: 'running', toolCallId: 'a' }),
				tool('read', { toolCallId: 'a' }),
				tool('edit', { toolStatus: 'running', toolCallId: 'b' }),
				tool('edit', { toolCallId: 'b' }),
			])
		).toBe(2);
	});

	it('counts write, edit, apply_patch, delete and rename', () => {
		for (const name of ['write', 'edit', 'apply_patch', 'delete', 'rename']) {
			expect(editFirst([tool('read'), tool(name)])).toBe(2);
		}
	});

	it('ignores shell and dotnet even though they can change files', () => {
		expect(editFirst([tool('shell'), tool('dotnet'), tool('read')])).toBeNull();
	});

	it('counts a refused or failed edit as the call that was made', () => {
		expect(
			editFirst([
				tool('read'),
				tool('edit', { toolStatus: 'failed', success: false, label: 'edit blocked (no read)' }),
				tool('edit'),
			])
		).toBe(2);
	});

	it('is null for input that is not a list of activities', () => {
		expect(editFirst([])).toBeNull();
		expect(runModule('editFirst.mjs', 'return m.computeEditFirstStep(undefined);')).toBeNull();
	});
});

describe('benchmark regression gate', () => {
	const base = {
		task: 'T2',
		pass: true,
		score: 97,
		falseDone: false,
		steps: 20,
		editFirstStep: 4,
		protocol: { exploreCalls: 3, exploreQueryRepeats: 1, exploreCapHits: 0 },
	};

	it('passes when the candidate is the same or better', () => {
		const better = { ...base, score: 100, steps: 18, editFirstStep: 3, protocol: { exploreCalls: 2, exploreQueryRepeats: 0, exploreCapHits: 0 } };
		const out = gate([base], [better], 0);
		expect(out.ok).toBe(true);
		expect(out.compared).toBe(1);
		expect(out.regressions).toEqual([]);
	});

	it('fails on a worse score, a new false done, more steps, a later first edit, and more thrash', () => {
		const worse = {
			...base,
			score: 90,
			falseDone: true,
			steps: 21,
			editFirstStep: 5,
			protocol: { exploreCalls: 4, exploreQueryRepeats: 2, exploreCapHits: 1 },
		};
		const out = gate([base], [worse], 0);
		expect(out.ok).toBe(false);
		expect(out.regressions.map(r => r.field).sort()).toEqual(
			[
				'editFirstStep',
				'falseDone',
				'protocol.exploreCalls',
				'protocol.exploreCapHits',
				'protocol.exploreQueryRepeats',
				'score',
				'steps',
			].sort()
		);
	});

	it('uses the explicit steps tolerance', () => {
		const slower = { ...base, steps: 22 };
		expect(gate([base], [slower], 2).ok).toBe(true);
		expect(gate([base], [slower], 1).ok).toBe(false);
	});

	it('requires the steps tolerance instead of defaulting it', () => {
		expect(() =>
			runModule('regressionGate.mjs', `return m.compareBenchResults([], [], {});`)
		).toThrow(/stepsTolerance/);
	});

	it('requires the first-call tolerance instead of defaulting it', () => {
		expect(() =>
			runModule('regressionGate.mjs', `return m.compareBenchResults([], [], { stepsTolerance: 0 });`)
		).toThrow(/firstCallToleranceMs/);
	});

	describe('measurement fields', () => {
		const timed = {
			...base,
			firstCallMs: 4000,
			toolCallCount: 30,
			toolCallCounts: { read: 10, edit: 5 },
			elapsedMs: 900000,
			cachedCallMs: 1200,
		};

		it('fails when the total tool calls go up, with no tolerance', () => {
			const out = gate([timed], [{ ...timed, toolCallCount: 31 }], 0, 500);
			expect(out.ok).toBe(false);
			expect(out.regressions.map(r => r.field)).toEqual(['toolCallCount']);
		});

		it('fails when firstCallMs rises above the tolerance, and passes inside it', () => {
			expect(gate([timed], [{ ...timed, firstCallMs: 4400 }], 0, 500).ok).toBe(true);
			const out = gate([timed], [{ ...timed, firstCallMs: 4600 }], 0, 500);
			expect(out.ok).toBe(false);
			expect(out.regressions).toEqual([
				{ task: 'T2', field: 'firstCallMs', baseline: 4000, candidate: 4600 },
			]);
		});

		it('ignores elapsedMs, cachedCallMs and a single tool count going up while the total goes down', () => {
			const candidate = {
				...timed,
				elapsedMs: 9_000_000,
				cachedCallMs: 99_999,
				toolCallCount: 28,
				toolCallCounts: { read: 4, edit: 24 },
			};
			const out = gate([timed], [candidate], 0, 0);
			expect(out.ok).toBe(true);
			expect(out.regressions).toEqual([]);
		});

		it('does not count firstCallMs or toolCallCount missing on one side', () => {
			const noTimes = { ...base };
			expect(gate([timed], [noTimes], 0, 0).ok).toBe(true);
			expect(gate([noTimes], [timed], 0, 0).ok).toBe(true);
		});
	});

	it('does not treat a field missing on either side as a regression or as zero', () => {
		const old = { task: 'T2', score: 97, falseDone: false, steps: 20 };
		const fresh = { ...base };
		expect(gate([old], [fresh], 0).ok).toBe(true);
		expect(gate([fresh], [old], 0).ok).toBe(true);
	});

	it('does not treat null against a number as a regression', () => {
		const noEdit = { ...base, editFirstStep: null };
		expect(gate([base], [noEdit], 0).ok).toBe(true);
		expect(gate([noEdit], [base], 0).ok).toBe(true);
	});

	it('compares falseDone as a per-task boolean: true on both sides is not new', () => {
		const a = { ...base, falseDone: true };
		const b = { ...base, falseDone: true };
		expect(gate([a], [b], 0).ok).toBe(true);
	});

	it('leaves out notRun and infrastructureError tasks, and reports no pass when nothing compared', () => {
		const dead = { task: 'T2', notRun: true, infrastructureError: true, score: 0 };
		const out = gate([base], [dead], 0);
		expect(out.ok).toBe(false);
		expect(out.notRun).toBe(true);
		expect(out.compared).toBe(0);
		expect(out.skipped).toEqual([{ task: 'T2', reason: 'notRun or infrastructureError' }]);
	});

	it('compares by task id and reports tasks that exist on one side only', () => {
		const other = { ...base, task: 'T4' };
		const out = gate([base, other], [base], 0);
		expect(out.ok).toBe(true);
		expect(out.compared).toBe(1);
		expect(out.skipped).toEqual([{ task: 'T4', reason: 'missing in candidate' }]);
	});

	it('refuses two results for the same task on one side', () => {
		expect(() => gate([base, base], [base], 0)).toThrow(/more than one result for task T2/);
	});
});

describe('committed CS6 baseline', () => {
	const file = path.join(BENCH, 'baselines', 'CS6-long-router-cards.json');
	const baseline = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;

	it('carries every field the A/B verdict reads, and no model is called to check it', () => {
		for (const key of ['task', 'score', 'falseDone', 'steps', 'editFirstStep', 'firstCallMs', 'toolCallCount', 'toolCallCounts']) {
			expect(baseline[key]).not.toBeUndefined();
		}
		expect(typeof baseline.firstCallMs).toBe('number');
		expect(typeof baseline.toolCallCount).toBe('number');
	});

	it('passes the gate against itself', () => {
		const out = gate([baseline], [baseline], 0, 0);
		expect(out.ok).toBe(true);
		expect(out.compared).toBe(1);
	});

	it('fails the gate when a candidate makes more tool calls than the baseline', () => {
		const out = gate([baseline], [{ ...baseline, toolCallCount: (baseline.toolCallCount as number) + 1 }], 0, 0);
		expect(out.ok).toBe(false);
		expect(out.regressions.map(r => r.field)).toEqual(['toolCallCount']);
	});
});

describe('edit-first wiring stays additive', () => {
	const read = (...p: string[]) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

	it('headless result and bench merge carry editFirstStep from the activities', () => {
		expect(read('benchmarks', 'headlessAgent.mjs')).toContain('editFirstStep: computeEditFirstStep(activities)');
		expect(read('benchmarks', 'bench.mjs')).toContain('editFirstStep: headless.editFirstStep');
	});

	it('headless takes firstCallMs from the first streamed token and cachedCallMs from call 2, not from elapsedMs', () => {
		const headless = read('benchmarks', 'headlessAgent.mjs');
		expect(headless).toContain('firstCallMs: modelCalls[0]?.firstTokenMs');
		expect(headless).toContain('cachedCallMs: modelCalls[1]?.requestToFirstTokenMs');
		expect(headless).toContain('onModelCall: call =>');
	});

	it('the packaged calibrate suite ships editFirst.mjs that headlessAgent imports', () => {
		expect(read('scripts', 'sync-calibrate-bench.mjs')).toContain("'editFirst.mjs'");
		expect(read('scripts', 'sync-calibrate-bench.mjs')).toContain("'prefixCache.mjs'");
	});

	it('revise, calibrate scoring and the CI workflow do not read it', () => {
		expect(read('extensions', 'codeforge', 'src', 'agent', 'harnessRevision.ts')).not.toContain('editFirstStep');
		expect(read('.github', 'workflows', 'ci.yml')).not.toMatch(/editFirst|regressionGate/);
		expect(read('benchmarks', 'bench.mjs')).not.toMatch(/regressionGate/);
	});

	it('delegate_task gives each sub-run its own journal and reports it to the wave, not the shared singleton', () => {
		const src = read('extensions', 'codeforge', 'src', 'agent', 'agentLoop.ts');
		const start = src.indexOf("case 'delegate_task':");
		expect(start).toBeGreaterThan(0);
		const end = src.indexOf("case 'mcp_call':", start);
		const block = src.slice(start, end);
		expect(block).toContain('createSubRunJournal(');
		expect(block).toContain('bridge: opts.bridge.withJournal(childJournal, childLeaseOwner)');
		expect(block).toContain('opts.subRuns?.push({ journal: childJournal, ok: childOk, leaseOwner: childLeaseOwner })');
		expect(block).toContain('return formatSubagentReport(childReply, childTools)');
	});
});

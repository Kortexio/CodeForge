/**
 * Prefix and cache totals for the headless bench (benchmarks/prefixCache.mjs).
 * A missing cache field stays absent. A pair across two isolated runs is not a break.
 */
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import {
	outboundPrefixContinues,
	snapshotOutboundPrefix,
} from '../../extensions/codeforge/src/agent/outboundPrefix';

const ROOT = path.resolve(__dirname, '..', '..');
const BENCH = path.join(ROOT, 'benchmarks');

function fileUrl(p: string): string {
	return 'file:///' + p.replace(/\\/g, '/');
}

function summarize(modelCalls: unknown): Record<string, unknown> {
	const code = `import(${JSON.stringify(fileUrl(path.join(BENCH, 'prefixCache.mjs')))}).then(m => {
		process.stdout.write(JSON.stringify(m.summarizePrefixCache(${JSON.stringify(modelCalls)})));
	}).catch(err => { process.stderr.write(String(err?.stack || err)); process.exit(1); });`;
	const r = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', timeout: 30_000 });
	if (r.status !== 0) throw new Error(`child failed: ${r.stderr}`);
	return JSON.parse(r.stdout) as Record<string, unknown>;
}

describe('outbound prefix continuation', () => {
	it('accepts an appended message and rejects a rewritten earlier message', () => {
		const tools = [{ type: 'function', function: { name: 'read' } }];
		const first = snapshotOutboundPrefix(
			[
				{ role: 'system', content: 'stable' },
				{ role: 'user', content: 'read a.ts' },
			],
			tools
		);
		const appended = snapshotOutboundPrefix(
			[
				{ role: 'system', content: 'stable' },
				{ role: 'user', content: 'read a.ts' },
				{ role: 'assistant', content: 'done' },
			],
			tools
		);
		const rewritten = snapshotOutboundPrefix(
			[
				{ role: 'system', content: 'changed' },
				{ role: 'user', content: 'read a.ts' },
				{ role: 'assistant', content: 'done' },
			],
			tools
		);
		expect(outboundPrefixContinues(first, appended)).toBe(true);
		expect(outboundPrefixContinues(first, rewritten)).toBe(false);
		expect(appended.digest).not.toBe(first.digest);
	});
});

describe('bench prefix and cache totals', () => {
	it('counts a stable pair and leaves cachedTokensCall2 absent when the server is silent', () => {
		const out = summarize([
			{
				index: 1,
				prefixRun: 1,
				prefixDigest: 'aaa',
				prefixMessageCount: 2,
				cacheKnown: false,
				promptTokens: 100,
			},
			{
				index: 2,
				prefixRun: 1,
				prefixDigest: 'bbb',
				prefixMessageCount: 4,
				prefixEqualsPrevious: true,
				cacheKnown: false,
				promptTokens: 140,
			},
		]);
		expect(out.prefixPairs).toBe(1);
		expect(out.prefixStablePairs).toBe(1);
		expect(out.prefixBreaks).toBe(0);
		expect(out.cacheUnknownCalls).toBe(2);
		expect(out.promptTokensCall2).toBe(140);
		expect(out.cacheCall2Known).toBe(false);
		expect(out.cachedTokensCall2).toBeUndefined();
	});

	it('records cachedTokensCall2 only when the server reported the hit', () => {
		const out = summarize([
			{ index: 1, prefixRun: 1, cacheKnown: true, cachedTokens: 0, promptTokens: 100 },
			{
				index: 2,
				prefixRun: 1,
				prefixEqualsPrevious: true,
				cacheKnown: true,
				cachedTokens: 96,
				promptTokens: 140,
			},
		]);
		expect(out.cachedTokensCall2).toBe(96);
		expect(out.cacheCall2Known).toBeUndefined();
		expect(out.cacheKnownCalls).toBe(2);
	});

	it('does not treat a new isolated run as a prefix break', () => {
		const out = summarize([
			{ index: 1, prefixRun: 1, prefixEqualsPrevious: undefined, cacheKnown: true, cachedTokens: 0 },
			{ index: 2, prefixRun: 1, prefixEqualsPrevious: true, cacheKnown: true, cachedTokens: 80 },
			{ index: 1, prefixRun: 2, cacheKnown: true, cachedTokens: 0 },
			{ index: 2, prefixRun: 2, prefixEqualsPrevious: false, cacheKnown: true, cachedTokens: 10 },
		]);
		expect(out.prefixPairs).toBe(2);
		expect(out.prefixStablePairs).toBe(1);
		expect(out.prefixBreaks).toBe(1);
		expect(out.cachedTokensCall2).toBe(80);
	});

	it('headless and bench persist the prefix and cache fields', () => {
		const headless = fs.readFileSync(path.join(BENCH, 'headlessAgent.mjs'), 'utf8');
		const bench = fs.readFileSync(path.join(BENCH, 'bench.mjs'), 'utf8');
		expect(headless).toContain("from './prefixCache.mjs'");
		expect(headless).toContain('...summarizePrefixCache(modelCalls)');
		expect(bench).toContain('cachedTokensCall2: headless.cachedTokensCall2');
		expect(bench).toContain('prefixStablePairs: headless.prefixStablePairs');
		expect(fs.readFileSync(path.join(ROOT, 'scripts', 'sync-calibrate-bench.mjs'), 'utf8')).toContain(
			"'prefixCache.mjs'"
		);
	});
});

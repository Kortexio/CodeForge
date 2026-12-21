import * as fs from 'fs';
import * as path from 'path';
import {
	COMPACTION_DONE_LABEL,
	COMPACTION_STARTED_LABEL,
	compactionActivityLabel,
	isProtocolNoiseLabel,
	shortenLiveStatusLabel,
	toolActivityPath,
	toolActivityTarget,
} from '../../extensions/codeforge/src/agent/activityUi';
import { getChatViewHtml } from '../../extensions/codeforge/src/views/chatViewHtml';

const root = path.resolve(__dirname, '../..');

describe('activityUi — chat progress helpers', () => {
	it('keeps Grepping / Running targets instead of collapsing to a verb', () => {
		expect(shortenLiveStatusLabel('Grepping renderThinking')).toBe('Grepping renderThinking');
		expect(shortenLiveStatusLabel('Running npm test --watch')).toBe('Running npm test --watch');
		expect(shortenLiveStatusLabel('Reading extensions/codeforge/src/views/chatView.ts')).toBe(
			'Reading chatView.ts'
		);
	});

	it('extracts display target and openable path separately', () => {
		expect(toolActivityTarget('read', { path: 'src/views/chatView.ts' })).toBe('chatView.ts');
		expect(toolActivityPath({ path: 'src/views/chatView.ts' })).toBe('src/views/chatView.ts');
		expect(toolActivityTarget('search', { pattern: 'renderThinking' })).toBe('renderThinking');
		expect(toolActivityPath({ pattern: 'renderThinking' })).toBeUndefined();
		expect(toolActivityTarget('shell', { command: 'npm test --ci' })).toBe('npm test --ci');
	});

	it('filters protocol noise but keeps work checkpoints', () => {
		expect(isProtocolNoiseLabel('contextBudget 12k')).toBe(true);
		expect(isProtocolNoiseLabel('Parsed tool JSON')).toBe(true);
		expect(isProtocolNoiseLabel('Nuked stale grant')).toBe(true);
		expect(isProtocolNoiseLabel('Oracle: checking build')).toBe(false);
		expect(isProtocolNoiseLabel('Phase: plan')).toBe(false);
		expect(isProtocolNoiseLabel('Lean context (step 1)')).toBe(false);
	});

	it('maps compact labels to the Codex/Cline wording', () => {
		expect(shortenLiveStatusLabel('Compacting…')).toBe(COMPACTION_STARTED_LABEL);
		expect(shortenLiveStatusLabel('Hard compact (budget 80000)…')).toBe(COMPACTION_STARTED_LABEL);
		expect(compactionActivityLabel('running', 'Mid compact…')).toBe(COMPACTION_STARTED_LABEL);
		expect(compactionActivityLabel('ok', 'Context compacted')).toBe(COMPACTION_DONE_LABEL);
		expect(compactionActivityLabel('ok')).toBe(COMPACTION_DONE_LABEL);
	});
});

describe('chat webview — compaction divider', () => {
	const html = getChatViewHtml({
		cspSource: 'vscode-resource:',
		cspNonce: 'test',
		markedJs: '',
		hljsJs: '',
		dompurifyJs: '',
		hljsCss: '',
		katexJs: '',
		katexCss: '',
		katexAutoRenderJs: '',
		mermaidJs: '',
	});

	it('ships the compact-divider style and label', () => {
		expect(html).toContain('.compact-divider');
		expect(html).toContain('Context compacted');
		expect(html).toContain('Compacting context');
	});
});

describe('chat webview — progress look', () => {
	const html = getChatViewHtml({
		cspSource: 'vscode-resource:',
		cspNonce: 'test',
		markedJs: '',
		hljsJs: '',
		dompurifyJs: '',
		hljsCss: '',
		katexJs: '',
		katexCss: '',
		katexAutoRenderJs: '',
		mermaidJs: '',
	});

	it('does not fade the pending turn', () => {
		expect(html).toMatch(/\.msg\.pending\s*\{[^}]*opacity:\s*1/);
		expect(html).not.toMatch(/\.msg\.pending\s*\{[^}]*opacity:\s*0\.85/);
	});

	it('uses a neutral Stop control (not error red)', () => {
		expect(html).toMatch(/\.stop\s*\{[^}]*button-secondaryBackground/);
		expect(html).not.toMatch(/\.stop\s*\{[^}]*inputValidation-errorBackground/);
	});

	it('wires step-target openPath and keeps Now line while streaming', () => {
		expect(html).toContain("type: 'openPath'");
		expect(html).toContain('step-target');
		expect(html).toContain('ensureThinkingLive');
		expect(html).toContain('turnPaintHtml');
		expect(html).toContain('turnHasRunningTool');
		// The wait line is omitted when a tool is running or the answer body is non-empty.
		expect(html).toMatch(/if \(hideLive \|\| hasBody\) return '';/);
		expect(html).not.toMatch(/if \(live\) live\.remove\(\);\s*if \(!bodyEl\)/);
	});

	it('collapses completed explore and shell rows while the turn is pending, and leaves the running call outside the group', () => {
		expect(html).toContain('turnPaintHtml(turnItems || [], bodyInner, true, last.liveStatus)');
		expect(html).toContain('collapse: true');
		expect(html).not.toContain('collapse: !isPending');
		expect(html).toContain("st === 'ok'");
		expect(html).toContain('open: shell && !!detail');
	});
});

describe('chatView host — progress contract', () => {
	const src = fs.readFileSync(
		path.join(root, 'extensions/codeforge/src/views/chatView.ts'),
		'utf8'
	);

	it('does not clear liveStatus when prose streams, and an empty stream applies before the throttle', () => {
		// Only the body of pushStreamingText: the next method (setPendingLiveStatus) clears liveStatus on purpose.
		const body = src.match(/private pushStreamingText\([\s\S]*?\r?\n\t\}\r?\n/)?.[0] ?? '';
		expect(body).toContain('stripCheckpointForChat(text)');
		expect(body).toContain('last.content = next;');
		expect(body).not.toMatch(/delete last\.liveStatus/);
		const emptyAt = body.indexOf('!String(text');
		const throttleAt = body.indexOf('_lastStreamPaint < 50');
		expect(emptyAt).toBeGreaterThan(-1);
		expect(throttleAt).toBeGreaterThan(emptyAt);
	});

	it('does not reset tool completion to Thinking', () => {
		expect(src).not.toMatch(/toolStatus === 'ok'[\s\S]{0,120}Thinking…/);
		expect(src).toContain('never reset to generic Thinking');
		expect(src).toContain('startStallTimer');
		expect(src).toContain("case 'openPath'");
	});
});

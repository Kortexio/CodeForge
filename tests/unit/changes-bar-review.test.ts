/**
 * Changes bar: per-file Accept/Reject only when edits still need review.
 */
import { getChatViewHtml } from '../../extensions/codeforge/src/views/chatViewHtml';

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

function renderFileList(editSummary: Record<string, unknown>): string {
	const start = html.indexOf('function syncChangesBar()');
	const end = html.indexOf('function sendOrStop()', start);
	expect(start).toBeGreaterThan(-1);
	expect(end).toBeGreaterThan(start);
	const fileList = { innerHTML: '', querySelectorAll: () => [] as unknown[] };
	const classList = { add: () => undefined, remove: () => undefined };
	// eslint-disable-next-line @typescript-eslint/no-implied-eval
	const run = new Function(
		'editSummary',
		'changesBarWrap',
		'changesSummary',
		'changesFileList',
		'escapeHtml',
		'vscode',
		`${html.slice(start, end)}\nsyncChangesBar();`
	) as (...args: unknown[]) => void;
	run(editSummary, { classList }, { innerHTML: '' }, fileList, (s: string) => s, { postMessage: () => undefined });
	return fileList.innerHTML;
}

describe('changes bar review buttons', () => {
	const summary = { files: 1, fileCount: 1, added: 3, removed: 1, paths: ['src/game/ai.ts'] };

	it('shows Accept/Reject while edits need review', () => {
		const out = renderFileList({ ...summary, reviewPerFile: true });
		expect(out).toContain('src/game/ai.ts');
		expect(out).toContain('data-act="accept"');
		expect(out).toContain('data-act="reject"');
	});

	it('lists the file without Accept/Reject when edits are already allowed', () => {
		const out = renderFileList({ ...summary, reviewPerFile: false });
		expect(out).toContain('src/game/ai.ts');
		expect(out).not.toContain('data-act=');
	});
});

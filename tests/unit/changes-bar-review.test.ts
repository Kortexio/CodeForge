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

function renderBar(
	editSummary: Record<string, unknown>,
	listOpen = false
): { list: string; listOpen: boolean; summary: string } {
	const start = html.indexOf('function syncChangesBar()');
	const end = html.indexOf('function sendOrStop()', start);
	expect(start).toBeGreaterThan(-1);
	expect(end).toBeGreaterThan(start);
	const listClasses = new Set<string>();
	const fileList = {
		innerHTML: '',
		querySelectorAll: () => [] as unknown[],
		classList: { toggle: (c: string, on: boolean) => (on ? listClasses.add(c) : listClasses.delete(c)) },
	};
	const summaryEl = { innerHTML: '', setAttribute: () => undefined };
	const classList = { add: () => undefined, remove: () => undefined };
	// eslint-disable-next-line @typescript-eslint/no-implied-eval
	const run = new Function(
		'editSummary',
		'changesBarWrap',
		'changesSummary',
		'changesFileList',
		'escapeHtml',
		'vscode',
		'changesListOpen',
		`${html.slice(start, end)}\nsyncChangesBar();`
	) as (...args: unknown[]) => void;
	run(editSummary, { classList }, summaryEl, fileList, (s: string) => s, { postMessage: () => undefined }, listOpen);
	return { list: fileList.innerHTML, listOpen: listClasses.has('open'), summary: summaryEl.innerHTML };
}

function renderFileList(editSummary: Record<string, unknown>): string {
	return renderBar(editSummary).list;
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

	it('the file list starts closed; the summary shows the count and opens it', () => {
		const closed = renderBar({ ...summary, reviewPerFile: true });
		expect(closed.listOpen).toBe(false);
		expect(closed.summary).toContain('▸ 1 file');
		const open = renderBar({ ...summary, reviewPerFile: true }, true);
		expect(open.listOpen).toBe(true);
		expect(open.summary).toContain('▾ 1 file');
	});
});

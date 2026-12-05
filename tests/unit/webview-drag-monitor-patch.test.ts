import * as fs from 'fs';
import * as path from 'path';

const root = path.resolve(__dirname, '../..');
const monitorRel = 'src/vs/workbench/contrib/webview/browser/webviewWindowDragMonitor.ts';

type DragLike = { shiftKey: boolean; dataTransfer?: { types: string[] } };

/** Compiles the patched `dragReachesWebview` arrow out of the TS source (type annotation stripped). */
function loadDragReachesWebview(source: string): (event: DragLike) => boolean {
	const match = source.match(/const dragReachesWebview = \(event: DragEvent\) => (\{[\s\S]*?\n\t\t\});/);
	if (!match) throw new Error('dragReachesWebview not found');
	return new Function('event', match[1].slice(1, -1)) as (event: DragLike) => boolean;
}

describe('webview drag monitor patch (Explorer → Agent drop)', () => {
	const patchScript = fs.readFileSync(path.join(root, 'scripts/apply-vscode-patches.mjs'), 'utf8');

	it('is a persistent patch on webviewWindowDragMonitor.ts, not the removed webviewElement anchor', () => {
		expect(patchScript).toContain(`'${monitorRel}'`);
		expect(patchScript).not.toContain(`'src/vs/workbench/contrib/webview/browser/webviewElement.ts'`);
		expect(patchScript).toContain('DOM.EventType.DRAG, (event) => {\\n\\t\\t\\tif (dragReachesWebview(event)) {');
		expect(patchScript).toContain('DOM.EventType.DRAG_OVER, (event) => {\\n\\t\\t\\tif (dragReachesWebview(event)) {');
	});

	const monitorPath = path.join(root, 'vscode', monitorRel);
	const run = fs.existsSync(monitorPath) ? it : it.skip;

	run('lets file and Explorer drags through and keeps editor-tab drags blocked', () => {
		const source = fs.readFileSync(monitorPath, 'utf8');
		expect(source).not.toMatch(/if \(event\.shiftKey\) \{\s*onDragEnd\(\);/);
		const reaches = loadDragReachesWebview(source);

		expect(reaches({ shiftKey: false, dataTransfer: { types: ['Files'] } })).toBe(true);
		expect(reaches({ shiftKey: false, dataTransfer: { types: ['text/uri-list', 'text/plain'] } })).toBe(true);
		expect(reaches({ shiftKey: false, dataTransfer: { types: ['application/vnd.code.uri-list'] } })).toBe(true);
		expect(reaches({ shiftKey: false, dataTransfer: { types: ['ResourceURLs'] } })).toBe(true);

		expect(reaches({ shiftKey: false, dataTransfer: { types: ['CodeEditors', 'text/plain'] } })).toBe(false);
		expect(reaches({ shiftKey: false })).toBe(false);
		expect(reaches({ shiftKey: true, dataTransfer: { types: ['CodeEditors'] } })).toBe(true);
	});
});

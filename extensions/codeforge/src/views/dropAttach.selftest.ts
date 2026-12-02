/**
 * Drop must not attach the same file twice (FileList + uri-list), and Explorer
 * uri-list must win over empty FileList stubs.
 *
 * Run: npx tsx src/views/dropAttach.selftest.ts
 */
import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';

const html = fs.readFileSync(path.join(__dirname, 'chatViewHtml.ts'), 'utf8');

assert.ok(
	/var uriList = collectUriList\(dt\);[\s\S]*?attachUris[\s\S]*?return;[\s\S]*?usableDroppedFiles/.test(html),
	'drop prefers Explorer uri-list and returns before blob attach'
);
assert.ok(html.includes('usableDroppedFiles'), 'OS FileList filtered to readable files only');
assert.ok(html.includes("dropEffect = 'copy'"), 'dragover advertises copy so the cursor is not blocked');
assert.ok(html.includes('looksLikeUriList'), 'plain-text fallback gated to URI-like payloads');
assert.ok(
	html.includes('application/vnd.code.uri-list'),
	'Explorer drops expose the internal uri-list mime'
);
assert.ok(html.includes("addEventListener('dragend'"), 'dragend clears a stuck drop overlay');

// parseDroppedUriList (pure path parsing — mirror the export without loading vscode)
function parseDroppedUriList(raw: string): string[] {
	return raw
		.split(/\r?\n/)
		.map(s => s.trim())
		.filter(s => s && !s.startsWith('#'))
		.filter(line => /^([a-zA-Z]:[\\/]|\\\\|file:|https?:|\/)/i.test(line));
}

const win = parseDroppedUriList('C:\\Development\\CodeForge\\README.md');
assert.equal(win.length, 1, 'Windows path becomes one Uri');
assert.ok(/readme\.md$/i.test(win[0] || ''), 'Windows Uri points at README');

const listed = parseDroppedUriList('file:///C:/tmp/a.ts\n# comment\nfile:///C:/tmp/b.ts');
assert.equal(listed.length, 2, 'uri-list keeps file:// lines');

console.log('dropAttach.selftest: ok');

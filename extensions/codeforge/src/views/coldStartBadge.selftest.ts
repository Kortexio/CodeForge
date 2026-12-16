/**
 * Cold-start indexed badge must stay wired: watcher → chatView → webview,
 * and config must keep Explore mode (not collapse to Agent).
 */
import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';

const root = path.join(__dirname);
const chatView = fs.readFileSync(path.join(root, 'chatView.ts'), 'utf8');
const chatHtml = fs.readFileSync(path.join(root, 'chatViewHtml.ts'), 'utf8');
const watcher = fs.readFileSync(
	path.join(root, '..', 'intelligence', 'indexWatcher.ts'),
	'utf8'
);

assert.ok(
	watcher.includes('onWorkspaceIndexReady'),
	'indexWatcher exports onWorkspaceIndexReady'
);
assert.ok(
	watcher.includes('indexReadyEmitter.fire'),
	'refreshWorkspaceIndex fires index-ready after cold-start'
);
assert.ok(
	watcher.includes('onDidChangeWorkspaceFolders'),
	'folder change reindexes so badge can refresh'
);

assert.ok(
	chatView.includes('onWorkspaceIndexReady'),
	'chatView subscribes to index-ready'
);
assert.ok(
	chatView.includes('onDidChangeWorkspaceFolders') && chatView.includes('rebindChatToWorkspace'),
	'folder change rebinds Agent chat to the current workspace session'
);
assert.ok(
	/onWorkspaceIndexReady\(\(\{\s*indexed\s*\}\)\s*=>\s*\{[\s\S]*?pushConfig\(\)/.test(
		chatView
	),
	'index-ready updates badge then pushConfig (not silent)'
);
assert.ok(
	chatView.includes('badge: this._contextBadge'),
	'pushConfig sends badge to webview'
);

assert.ok(
	/msg\.mode === 'explore'\s*\?\s*'explore'/.test(chatHtml),
	'config handler keeps explore mode (must not collapse to agent)'
);
assert.ok(chatHtml.includes('syncIndexBadge'), 'webview syncs indexed badge');
assert.ok(chatHtml.includes('id="indexBadge"'), 'index badge element present');
assert.ok(
	/indexed\s*<=\s*0[\s\S]*?classList\.remove\('visible'\)/.test(chatHtml) ||
		/if \(indexed <= 0\)[\s\S]*?remove\('visible'\)/.test(chatHtml),
	'badge stays hidden at 0 — no fake “indexed” label'
);
assert.ok(
	chatHtml.includes("indexed + ' indexed'") ||
		chatHtml.includes('indexed + " indexed"'),
	'badge text shows real indexed count when > 0'
);

console.log('coldStartBadge.selftest: ok');

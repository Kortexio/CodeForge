/**
 * Explore thrash chip: observe before snapshot, push thrash in config, hide at zeros.
 */
import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';

const root = path.join(__dirname);
const chatView = fs.readFileSync(path.join(root, 'chatView.ts'), 'utf8');
const chatHtml = fs.readFileSync(path.join(root, 'chatViewHtml.ts'), 'utf8');

assert.ok(
	/_protocolAgg\?\.observe\(ev\)[\s\S]*?pushActivity\(ev\)/.test(chatView),
	'observeActivity observes protocol before pushActivity'
);
assert.ok(
	chatView.includes('thrash: this._protocolThrash'),
	'pushConfig sends thrash counters to webview'
);
assert.ok(
	/exploreCalls[\s\S]*exploreQueryRepeats[\s\S]*exploreCapHits/.test(chatView),
	'thrash snapshot includes exploreCalls, repeats, and cap hits'
);
assert.ok(
	chatView.includes('_protocolThrash = { exploreCalls: 0, exploreQueryRepeats: 0, exploreCapHits: 0 }'),
	'turn start clears thrash chip counters'
);

assert.ok(chatHtml.includes('id="thrashBadge"'), 'thrash badge element present');
assert.ok(chatHtml.includes('syncThrashBadge'), 'webview syncs thrash badge');
assert.ok(
	/explore <= 0 && repeats <= 0 && cap <= 0[\s\S]*?remove\('visible'\)/.test(chatHtml),
	'thrash badge stays hidden when all counters are 0'
);
assert.ok(
	chatHtml.includes("'explore ' + explore") || chatHtml.includes('"explore " + explore'),
	'thrash badge shows real exploreCalls when > 0'
);
assert.ok(
	/if \(msg\.type === 'protocol'\) return|t\.kind === 'protocol'/.test(chatHtml),
	'protocol events stay off the timeline'
);

console.log('thrashBadge.selftest: ok');

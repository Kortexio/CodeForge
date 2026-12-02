import * as assert from 'assert';
import { createExploreCap, EXPLORE_CAP_REFUSAL } from './exploreCap';

const off = createExploreCap({ enabled: false, limit: 3 });
for (let i = 0; i < 20; i++) {
	assert.equal(off.onTool('search', false), 'ok', 'disabled never caps');
}

const cap = createExploreCap({ enabled: true, limit: 3, refuseAfter: 2 });
assert.equal(cap.onTool('search', false), 'ok');
assert.equal(cap.onTool('retrieve', false), 'ok');
assert.equal(cap.onTool('read', false), 'escalate', '3rd explore escalates');
assert.equal(cap.onTool('list', false), 'ok');
assert.equal(cap.onTool('search', false), 'refuse', 'limit+refuseAfter refuses');
assert.ok(EXPLORE_CAP_REFUSAL.includes('explore-only'));

cap.reset();
assert.equal(cap.onTool('search', false), 'ok');
assert.equal(cap.onTool('edit', true), 'ok', 'effectful resets');
assert.equal(cap.streak(), 0);

const strongPath = createExploreCap({ enabled: false });
assert.equal(strongPath.onTool('search', false), 'ok');

console.log('exploreCap.selftest: ok');

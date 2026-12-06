import * as assert from 'assert';
import { createExploreCap, EXPLORE_CAP_REFUSAL, exploreCapEnabled } from './exploreCap';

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
assert.equal(strongPath.shouldRefuse(), false, 'disabled cap never refuses');

const threshold = createExploreCap({ enabled: true, limit: 8, refuseAfter: 4 });
for (let i = 0; i < 11; i++) threshold.onTool('read', false);
assert.equal(threshold.shouldRefuse(), false, 'one below limit+refuseAfter');
threshold.onTool('read', false);
assert.equal(threshold.streak(), 12);
assert.equal(threshold.shouldRefuse(), true, 'refuse threshold is the cap itself');

assert.equal(exploreCapEnabled(true, { loop: { exploreCap: false } }), true, 'weak harness always caps');
assert.equal(exploreCapEnabled(false, { loop: { exploreCap: true } }), true, 'profile knob caps the strong path');
assert.equal(exploreCapEnabled(false, { loop: { exploreCap: false } }), false);
assert.equal(exploreCapEnabled(false, {}), false, 'missing knob stays off');

console.log('exploreCap.selftest: ok');

/**
 * Build/ci shell timeouts are not explore tools — they must not raise exploreCap streak
 * or count as exploreCalls.
 */
import * as assert from 'assert';
import { createExploreCap } from './exploreCap';
import { isExploreToolName } from './loopDetector';
import { isEffectfulTool } from './finishGate';

assert.equal(isExploreToolName('shell'), false, 'shell is not an explore tool');
assert.equal(isExploreToolName('search'), true);

const cap = createExploreCap({ enabled: true, limit: 3, refuseAfter: 2 });
// Failed/timed-out npm run build: not effectful success, not explore → streak unchanged.
assert.equal(cap.onTool('shell', false), 'ok');
assert.equal(cap.streak(), 0);

// Successful explore tools still count.
assert.equal(cap.onTool('search', false), 'ok');
assert.equal(cap.streak(), 1);

// Mutating shell resets (when counted effectful).
assert.ok(isEffectfulTool('shell', 'npm run build'));
assert.equal(cap.onTool('shell', true), 'ok');
assert.equal(cap.streak(), 0);

console.log('exploreCapBuildTimeout.selftest: ok');

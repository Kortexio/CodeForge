/**
 * A covered re-read omits the body. An unread tail still runs. A write clears that file.
 * The gate does not order a write and does not stop the turn.
 */
import * as assert from 'assert';
import { createReadLoop } from './readLoop';

const loop = createReadLoop();
loop.noteRead('src/game/fighter.ts', 1, 120, 183);
assert.equal(loop.decideRead('src/game/fighter.ts', 121, 120), 'run', 'unread tail still runs');

loop.noteRead('src/game/constants.ts', 1, 116, 116);
assert.equal(loop.decideRead('src/game/constants.ts', 89, 40), 'refuse', 'shifted window skips the body');

const lines = ['FILE big.ts lines 80-160/400'];
for (let n = 80; n <= 160; n++) lines.push(`${String(n).padStart(4, ' ')}|line-${n}`);
const big = createReadLoop();
big.noteRead('big.ts', 1, 120, 400);
const shown = big.trimRead('big.ts', lines.join('\n'));
assert.ok(shown.includes('Omitted lines already in this conversation: 80-120'), shown);
assert.ok(/^\s*121\|/m.test(shown), 'new tail is kept');
assert.ok(!/^\s*90\|/m.test(shown), 'covered lines are not sent again');
assert.ok(!/edit or write/i.test(shown), 'overlap note does not order a write');
assert.ok(shown.length < lines.join('\n').length / 2, 'overlap is shorter than the re-read');

loop.noteEffectful('src/game/constants.ts');
assert.equal(loop.decideRead('src/game/constants.ts', 1, 116), 'run', 'write clears that file');

const off = createReadLoop({ enabled: false });
off.noteRead('a.ts', 1, 10, 10);
assert.equal(off.decideRead('a.ts', 1, 10), 'run');

console.log('readLoop.selftest: ok');

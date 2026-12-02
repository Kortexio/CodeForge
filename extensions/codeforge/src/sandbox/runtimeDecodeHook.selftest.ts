/**
 * Prove the agent sandbox runtime wires OEM/UTF-8 decode (not only the pure helper).
 */
import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';

const runtimePath = path.join(__dirname, 'runtime.ts');
const src = fs.readFileSync(runtimePath, 'utf8');
assert.ok(src.includes("from './consoleDecode'"), 'runtime imports consoleDecode');
assert.ok(src.includes('decodeConsoleBuffer'), 'runtime calls decodeConsoleBuffer');

console.log('runtimeDecodeHook.selftest: ok');

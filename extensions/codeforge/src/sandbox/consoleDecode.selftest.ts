import * as assert from 'assert';
import { decodeConsoleBuffer } from './consoleDecode';

const utf8 = Buffer.from("'x' não é reconhecido como um comando interno", 'utf8');
assert.equal(decodeConsoleBuffer(utf8), "'x' não é reconhecido como um comando interno");

// OEM CP850 bytes from the A/B capture (ã=0xC6, é=0x82).
const oem = Buffer.from([
	0x27, 0x78, 0x27, 0x20, 0x6e, 0xc6, 0x6f, 0x20, 0x82, 0x20, 0x72, 0x65, 0x63, 0x6f, 0x6e, 0x68,
	0x65, 0x63, 0x69, 0x64, 0x6f, 0x20, 0x63, 0x6f, 0x6d, 0x6f, 0x20, 0x75, 0x6d, 0x20, 0x63, 0x6f,
	0x6d, 0x61, 0x6e, 0x64, 0x6f,
]);
const decoded = decodeConsoleBuffer(oem);
assert.ok(decoded.includes('não'), `expected ã letter, got ${JSON.stringify(decoded)}`);
assert.ok(decoded.includes('é'), `expected é letter, got ${JSON.stringify(decoded)}`);
assert.ok(decoded.includes('reconhecido como um comando'));

console.log('consoleDecode.selftest: ok');

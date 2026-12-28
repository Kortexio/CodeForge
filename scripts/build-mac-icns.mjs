/**
 * Pack CodeForge PNG icons into a macOS .icns file.
 * Usage: node scripts/build-mac-icns.mjs
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const outDir = path.join(root, 'resources', 'icons', 'mac');
const outFile = path.join(outDir, 'code.icns');

const sources = [
	['icp4', path.join(root, 'resources', 'icons', 'win', 'codeforge-16.png')],
	['icp5', path.join(root, 'resources', 'icons', 'win', 'codeforge-32.png')],
	['ic11', path.join(root, 'resources', 'icons', 'win', 'codeforge-32.png')],
	['icp6', path.join(root, 'resources', 'icons', 'win', 'codeforge-64.png')],
	['ic12', path.join(root, 'resources', 'icons', 'win', 'codeforge-64.png')],
	['ic07', path.join(root, 'resources', 'icons', 'win', 'codeforge-128.png')],
	['ic08', path.join(root, 'resources', 'icons', 'win', 'codeforge-256.png')],
	['ic13', path.join(root, 'resources', 'icons', 'win', 'codeforge-256.png')],
	['ic09', path.join(root, 'resources', 'icons', 'win', 'codeforge-512.png')],
	['ic14', path.join(root, 'resources', 'icons', 'win', 'codeforge-512.png')],
];

function chunk(type, data) {
	const header = Buffer.alloc(8);
	header.write(type, 0, 4, 'ascii');
	header.writeUInt32BE(8 + data.length, 4);
	return Buffer.concat([header, data]);
}

const parts = [];
for (const [type, file] of sources) {
	if (!fs.existsSync(file)) {
		throw new Error(`Mac icon source missing: ${path.relative(root, file)}`);
	}
	const png = fs.readFileSync(file);
	if (png.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') {
		throw new Error(`Mac icon source is not a PNG: ${path.relative(root, file)}`);
	}
	parts.push(chunk(type, png));
}

const body = Buffer.concat(parts);
const header = Buffer.alloc(8);
header.write('icns', 0, 4, 'ascii');
header.writeUInt32BE(8 + body.length, 4);

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(outFile, Buffer.concat([header, body]));
console.log(`Wrote ${path.relative(root, outFile)} (${fs.statSync(outFile).size} bytes)`);

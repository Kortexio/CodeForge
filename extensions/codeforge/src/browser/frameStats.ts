/**
 * Text readout of a Playwright PNG. Canvas and WebGL pixels are in the image;
 * a text model can use the size and the luminance grid without vision.
 */

import { inflateSync } from 'zlib';

const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function describeScreenshotPng(buf: Buffer): string {
	const frame = decodePngGrid(buf);
	if (!frame) {
		return `Screenshot image is ${buf.length} bytes. Those bytes are the visual frame, including canvas and WebGL. The text snapshot does not contain them.`;
	}
	const pct = Math.round(frame.differRatio * 100);
	const flat =
		frame.differRatio < 0.02
			? 'The frame is nearly one color. Wait and call browser_screenshot again. Do not ask the user to open the URL.'
			: 'This grid is the painted frame. The text snapshot does not contain it.';
	return [
		`Visual frame ${frame.width}x${frame.height}, ${buf.length} bytes. ${pct}% of sampled pixels differ from the corner color.`,
		'Luminance grid (left to right, top to bottom; . dark, # light):',
		frame.grid,
		flat,
	].join('\n');
}

type FrameGrid = { width: number; height: number; differRatio: number; grid: string };

function decodePngGrid(buf: Buffer): FrameGrid | undefined {
	if (buf.length < 8 || !buf.subarray(0, 8).equals(SIG)) return undefined;
	let width = 0;
	let height = 0;
	let colorType = -1;
	let interlace = 0;
	const idat: Buffer[] = [];
	let offset = 8;
	while (offset + 8 <= buf.length) {
		const len = buf.readUInt32BE(offset);
		const type = buf.toString('ascii', offset + 4, offset + 8);
		const start = offset + 8;
		const end = start + len;
		if (end + 4 > buf.length) return undefined;
		const data = buf.subarray(start, end);
		if (type === 'IHDR' && data.length >= 13) {
			width = data.readUInt32BE(0);
			height = data.readUInt32BE(4);
			const bitDepth = data[8];
			colorType = data[9];
			interlace = data[12];
			if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) return undefined;
		} else if (type === 'IDAT') {
			idat.push(data);
		} else if (type === 'IEND') {
			break;
		}
		offset = end + 4;
	}
	if (!width || !height || !idat.length || interlace !== 0) return undefined;
	const channels = colorType === 6 ? 4 : 3;
	let raw: Buffer;
	try {
		raw = inflateSync(Buffer.concat(idat));
	} catch {
		return undefined;
	}
	const stride = width * channels;
	const expected = height * (stride + 1);
	if (raw.length < expected) return undefined;

	const cols = 12;
	const rows = 6;
	const sums = new Float64Array(cols * rows);
	const counts = new Uint32Array(cols * rows);
	let corner = 0;
	let sampled = 0;
	let differ = 0;
	let prev = Buffer.alloc(stride);
	let src = 0;
	for (let y = 0; y < height; y++) {
		const filter = raw[src++];
		const row = Buffer.alloc(stride);
		for (let x = 0; x < stride; x++) {
			const left = x >= channels ? row[x - channels] : 0;
			const up = prev[x];
			const upLeft = x >= channels ? prev[x - channels] : 0;
			const v = raw[src++];
			row[x] = (v + recon(filter, left, up, upLeft)) & 0xff;
		}
		prev = row;
		const gy = Math.min(rows - 1, Math.floor((y * rows) / height));
		for (let x = 0; x < width; x++) {
			const i = x * channels;
			const lum = 0.2126 * row[i] + 0.7152 * row[i + 1] + 0.0722 * row[i + 2];
			if (x === 0 && y === 0) corner = lum;
			const gx = Math.min(cols - 1, Math.floor((x * cols) / width));
			const cell = gy * cols + gx;
			sums[cell] += lum;
			counts[cell] += 1;
			sampled += 1;
			if (Math.abs(lum - corner) > 18) differ += 1;
		}
	}
	if (!sampled) return undefined;
	const glyphs = '.:-=+*#%@';
	const lines: string[] = [];
	for (let gy = 0; gy < rows; gy++) {
		let line = '';
		for (let gx = 0; gx < cols; gx++) {
			const cell = gy * cols + gx;
			const avg = counts[cell] ? sums[cell] / counts[cell] : 0;
			const idx = Math.max(0, Math.min(glyphs.length - 1, Math.floor((avg / 255) * (glyphs.length - 1))));
			line += glyphs[idx];
		}
		lines.push(line);
	}
	return { width, height, differRatio: differ / sampled, grid: lines.join('\n') };
}

function recon(filter: number, left: number, up: number, upLeft: number): number {
	if (filter === 1) return left;
	if (filter === 2) return up;
	if (filter === 3) return Math.floor((left + up) / 2);
	if (filter === 4) {
		const p = left + up - upLeft;
		const pa = Math.abs(p - left);
		const pb = Math.abs(p - up);
		const pc = Math.abs(p - upLeft);
		if (pa <= pb && pa <= pc) return left;
		if (pb <= pc) return up;
		return upLeft;
	}
	return 0;
}

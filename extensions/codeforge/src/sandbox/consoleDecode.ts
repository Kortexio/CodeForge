/**
 * Decode console stdout/stderr buffers. Prefer UTF-8; when the buffer is not
 * valid UTF-8 (typical OEM/CP850 cmd.exe on Windows), decode as CP850 so
 * localized messages stay readable for the model and for commandNotFound.
 */

/** CP850 (DOS Latin-1) high bytes used in Western European cmd.exe text. */
const CP850_HI: Record<number, string> = {
	0x80: 'Ç',
	0x81: 'ü',
	0x82: 'é',
	0x83: 'â',
	0x84: 'ä',
	0x85: 'à',
	0x86: 'å',
	0x87: 'ç',
	0x88: 'ê',
	0x89: 'ë',
	0x8a: 'è',
	0x8b: 'ï',
	0x8c: 'î',
	0x8d: 'ì',
	0x8e: 'Ä',
	0x8f: 'Å',
	0x90: 'É',
	0x91: 'æ',
	0x92: 'Æ',
	0x93: 'ô',
	0x94: 'ö',
	0x95: 'ò',
	0x96: 'û',
	0x97: 'ù',
	0x98: 'ÿ',
	0x99: 'Ö',
	0x9a: 'Ü',
	0x9b: 'ø',
	0x9c: '£',
	0x9d: 'Ø',
	0x9e: '×',
	0x9f: 'ƒ',
	0xa0: 'á',
	0xa1: 'í',
	0xa2: 'ó',
	0xa3: 'ú',
	0xa4: 'ñ',
	0xa5: 'Ñ',
	0xa6: 'ª',
	0xa7: 'º',
	0xa8: '¿',
	0xc6: 'ã',
	0xc7: 'Ã',
};

function decodeCp850(buf: Buffer): string {
	let out = '';
	for (let i = 0; i < buf.length; i++) {
		const b = buf[i];
		if (b < 0x80) out += String.fromCharCode(b);
		else out += CP850_HI[b] ?? String.fromCharCode(b);
	}
	return out;
}

function isValidUtf8(buf: Buffer): boolean {
	try {
		new TextDecoder('utf-8', { fatal: true }).decode(buf);
		return true;
	} catch {
		return false;
	}
}

/** Decode a console chunk for the agent sandbox. */
export function decodeConsoleBuffer(buf: Buffer): string {
	if (!buf.length) return '';
	if (isValidUtf8(buf)) return buf.toString('utf8');
	return decodeCp850(buf);
}

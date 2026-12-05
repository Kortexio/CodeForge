import { createReadLoop } from '../../extensions/codeforge/src/agent/readLoop';
import { coveredListRefusal, coveredReadRefusal } from '../../extensions/codeforge/src/agent/nudges';

describe('readLoop', () => {
	it('allows the first read and an unread tail, and skips a shifted window without a second copy', () => {
		const loop = createReadLoop();
		loop.noteRead('src/game/fighter.ts', 1, 120, 183);
		expect(loop.decideRead('src/game/fighter.ts', 121, 120)).toBe('run');

		loop.noteRead('src/game/constants.ts', 1, 116, 116);
		expect(loop.decideRead('src/game/constants.ts', 89, 40)).toBe('refuse');
		expect(loop.decideRead('src/game/constants.ts', 50, 30)).toBe('refuse');
		expect(loop.coveredCount()).toBe(2);
	});

	it('drops lines already returned when a long read overlaps them', () => {
		const loop = createReadLoop();
		loop.noteRead('big.ts', 1, 100, 500);
		const lines = ['FILE big.ts lines 1-150/500'];
		for (let n = 1; n <= 150; n++) lines.push(`${String(n).padStart(4, ' ')}|${'x'.repeat(40)}`);
		const body = lines.join('\n');
		const shown = loop.trimRead('big.ts', body);
		expect(shown).toMatch(/Omitted lines already in this conversation: 1-100/);
		expect(shown).toMatch(/^\s*101\|/m);
		expect(shown).not.toMatch(/^\s*50\|/m);
		expect(shown.length).toBeLessThan(body.length / 2);
		expect(shown).not.toMatch(/edit or write/);
	});

	it('a write clears that file so a later read can see the new text', () => {
		const loop = createReadLoop();
		loop.noteRead('src/main.ts', 1, 40, 40);
		expect(loop.decideRead('src/main.ts', 1, 40)).toBe('refuse');
		loop.noteEffectful('src/main.ts');
		expect(loop.coveredCount()).toBe(0);
		expect(loop.decideRead('src/main.ts', 1, 40)).toBe('run');
	});

	it('skips a repeated listing without closing other directories', () => {
		const loop = createReadLoop();
		loop.noteList('src');
		expect(loop.decideList('src')).toBe('refuse');
		expect(loop.decideList('src/game')).toBe('run');
	});

	it('stays open when the gate is disabled', () => {
		const loop = createReadLoop({ enabled: false });
		loop.noteRead('a.ts', 1, 10, 10);
		for (let i = 0; i < 6; i++) {
			expect(loop.decideRead('a.ts', 1, 10)).toBe('run');
		}
		expect(loop.coveredCount()).toBe(0);
	});

	it('the note says the body was not sent again and does not order a write', () => {
		const text = coveredReadRefusal('src/game/constants.ts', 89, 116);
		expect(text).toMatch(/already in this conversation/);
		expect(text).toMatch(/not sent again/i);
		expect(text).not.toMatch(/export const COLS/);
		expect(text).not.toMatch(/edit or write/i);
		expect(text).not.toMatch(/next:/i);
		expect(coveredListRefusal('src')).not.toMatch(/edit or write/i);
		expect(coveredListRefusal('src')).toMatch(/not sent again/i);
	});
});

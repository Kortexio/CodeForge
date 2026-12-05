import { createReadLoop } from '../../extensions/codeforge/src/agent/readLoop';
import { applyDumpTrim, coveredDumpNote, parseFileDumps } from '../../extensions/codeforge/src/agent/shellDump';

const GET =
	'powershell -NoProfile -Command "Get-Content src\\game\\projectile.ts | Select-Object -Skip 105 | Out-String -Width 200"';

describe('shell file dumps', () => {
	it('parses Get-Content -Skip and leaves dir, npm, and mixed chains alone', () => {
		const dump = parseFileDumps(GET);
		expect(dump).toEqual([{ path: 'src\\game\\projectile.ts', startLine: 106 }]);
		expect(parseFileDumps('type src\\game\\constants.ts')).toEqual([
			{ path: 'src\\game\\constants.ts', startLine: 1 },
		]);
		expect(parseFileDumps('npm test')).toBeNull();
		expect(parseFileDumps('dir /s /b src')).toBeNull();
		expect(parseFileDumps('dir /s /b src && type package.json')).toBeNull();
		expect(parseFileDumps('npx tsc --noEmit')).toBeNull();
		expect(parseFileDumps('more +120 src\\game\\projectile.ts')).toEqual([
			{ path: 'src\\game\\projectile.ts', startLine: 120 },
		]);
		expect(parseFileDumps('type src\\core\\audio.ts | more +50')).toEqual([
			{ path: 'src\\core\\audio.ts', startLine: 50 },
		]);
		expect(
			parseFileDumps(
				'more +97 src\\game\\arenaMesh.ts && echo ====AI==== && type src\\game\\ai.ts && echo ====HUD==== && type src\\game\\hud.ts'
			)
		).toEqual([
			{ path: 'src\\game\\arenaMesh.ts', startLine: 97 },
			{ path: 'src\\game\\ai.ts', startLine: 1 },
			{ path: 'src\\game\\hud.ts', startLine: 1 },
		]);
	});

	it('does not send a Get-Content body for lines already read', () => {
		const loop = createReadLoop();
		loop.noteRead('src/game/projectile.ts', 1, 180, 180);
		const note = coveredDumpNote(loop, GET);
		expect(note).toMatch(/already in this conversation/);
		expect(note).toMatch(/not sent again/i);
		expect(note).not.toMatch(/edit or write/i);
		expect(note).not.toMatch(/export /);
		expect(note).toMatch(/106-180/);
	});

	it('keeps only the new tail of a shell dump and remembers it', () => {
		const loop = createReadLoop();
		loop.noteRead('src/game/projectile.ts', 1, 140, 180);
		const lines = Array.from({ length: 60 }, (_, i) => `line-${121 + i}`);
		const output = `exit 0\ncwd: c:\\repo\nsandbox: unrestricted\n\n${lines.join('\n')}\n`;
		const command =
			'powershell -NoProfile -Command "Get-Content src\\game\\projectile.ts | Select-Object -Skip 120"';
		const shown = applyDumpTrim(loop, command, output);
		expect(shown).toMatch(/Omitted lines already in this conversation: 121-140/);
		expect(shown).not.toMatch(/line-121/);
		expect(shown).toMatch(/line-141/);
		expect(shown).toMatch(/line-180/);
		expect(shown.length).toBeLessThan(output.length);
		expect(shown).not.toMatch(/edit or write/i);
		expect(coveredDumpNote(loop, command)).toMatch(/not sent again/i);
	});

	it('omits files already in context inside a more/type chain', () => {
		const loop = createReadLoop();
		loop.noteRead('src/game/ai.ts', 1, 3, 3);
		loop.noteRead('src/game/hud.ts', 1, 2, 2);
		const command =
			'more +2 src\\game\\arenaMesh.ts && echo ====AI==== && type src\\game\\ai.ts && echo ====HUD==== && type src\\game\\hud.ts';
		const output = [
			'exit 0',
			'cwd: c:\\repo',
			'sandbox: unrestricted',
			'',
			'mesh-2',
			'mesh-3',
			'====AI====',
			'ai-1',
			'ai-2',
			'ai-3',
			'====HUD====',
			'hud-1',
			'hud-2',
		].join('\n');
		const shown = applyDumpTrim(loop, command, output);
		expect(shown).toMatch(/mesh-2/);
		expect(shown).toMatch(/mesh-3/);
		expect(shown).toMatch(/Lines 1-3 of src\/game\/ai.ts are already in this conversation/);
		expect(shown).not.toMatch(/ai-1/);
		expect(shown).toMatch(/Lines 1-2 of src\/game\/hud.ts are already in this conversation/);
		expect(shown).not.toMatch(/hud-1/);
		expect(
			coveredDumpNote(loop, 'type src\\game\\ai.ts && echo ====AI==== && type src\\game\\hud.ts')
		).toMatch(/not sent again/i);
	});

	it('a build command is unchanged', () => {
		const loop = createReadLoop();
		loop.noteRead('package.json', 1, 20, 20);
		const output = 'exit 0\ncwd: c:\\repo\nsandbox: unrestricted\n\nok\n';
		expect(applyDumpTrim(loop, 'npm test', output)).toBe(output);
		expect(coveredDumpNote(loop, 'npm test')).toBe('');
	});
});

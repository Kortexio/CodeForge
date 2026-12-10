/**
 * Exit 0 build/test clips keep the pass summary only — stacks from passing tests stay out.
 */
import { clipBuildOutput, clipToolOutput } from '../../extensions/codeforge/src/agent/clip';

const greenWithStack = [
	'> test',
	'> npm run test --workspaces --if-present',
	'',
	' RUN  v1.6.1',
	' ✓ test/ok.test.ts (1 test)',
	' TypeError: Invalid URL: /assets/runtime/characters//assets/runtime/characters/Witch.gltf',
	'     at new URLImpl (whatwg-url)',
	'     at Object.loadAsync (models.ts:112:40)',
	' Test Files  14 passed (14)',
	'      Tests  193 passed (193)',
].join('\n');

describe('green build/test clip', () => {
	it('does not return TypeError stacks when exit is 0', () => {
		const out = clipBuildOutput(greenWithStack, 2000, { exitCode: 0 });
		expect(out).toContain('193 passed');
		expect(out).toContain('14 passed');
		expect(out).not.toContain('TypeError');
		expect(out).not.toContain('Invalid URL');
		expect(out).toMatch(/passed summary kept/);
	});

	it('reads exit 0 from the tool body when re-clipping', () => {
		const out = clipToolOutput('shell', `exit 0\ncwd: /repo\n\n${greenWithStack}`, 2000);
		expect(out).not.toContain('TypeError');
		expect(out).toContain('193 passed');
	});

	it('keeps FAIL lines when exit is non-zero', () => {
		const red = [
			' FAIL  test/models.test.ts > getKitModelFile',
			"AssertionError: expected 'Soldier.gltf' to be '/assets/…'",
			' Test Files  1 failed | 13 passed (14)',
		].join('\n');
		const out = clipToolOutput('shell', `exit 1\n${red}`, 2000);
		expect(out).toContain('FAIL  test/models.test.ts');
		expect(out).toContain('AssertionError');
	});
});

import {
	applyRangeReplacement,
	buildSelectionEditPrompt,
	stripCodeFences,
} from '../../extensions/codeforge/src/editor/inlineEdit';

describe('inline edit (Ctrl+Shift+K)', () => {
	it('applyRangeReplacement only rewrites the selected range', () => {
		const original = 'aaa\nTARGET\nzzz';
		const start = original.indexOf('TARGET');
		const end = start + 'TARGET'.length;
		const next = applyRangeReplacement(original, start, end, 'REPLACED');
		expect(next).toBe('aaa\nREPLACED\nzzz');
		expect(next.startsWith('aaa\n')).toBe(true);
		expect(next.endsWith('\nzzz')).toBe(true);
	});

	it('applyRangeReplacement rejects empty selection', () => {
		expect(() => applyRangeReplacement('hello', 2, 2, 'x')).toThrow(/Empty selection/);
	});

	it('applyRangeReplacement rejects out-of-bounds range', () => {
		expect(() => applyRangeReplacement('hi', -1, 1, 'x')).toThrow(/Invalid/);
		expect(() => applyRangeReplacement('hi', 0, 99, 'x')).toThrow(/Invalid/);
	});

	it('buildSelectionEditPrompt includes instruction and selection only as content', () => {
		const { system, user } = buildSelectionEditPrompt({
			filePath: 'src/a.ts',
			language: 'typescript',
			original: 'const x = 1;\nconst y = 2;\n',
			selected: 'const y = 2;',
			startOffset: 13,
			endOffset: 25,
			instruction: 'rename y to count',
		});
		expect(system).toMatch(/ONLY the replacement/i);
		expect(user).toContain('rename y to count');
		expect(user).toContain('const y = 2;');
		expect(user).not.toContain('const x = 1');
	});

	it('stripCodeFences removes markdown wrappers', () => {
		expect(stripCodeFences('```ts\nfoo()\n```')).toBe('foo()');
		expect(stripCodeFences('bare')).toBe('bare');
	});
});

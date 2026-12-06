/**
 * Similar-window edit tier. Context lines keep the file's bytes.
 */
import * as fs from 'fs';
import * as path from 'path';
import { applyEdit, mergeContextLines, similarEditNote } from '../../extensions/codeforge/src/agent/editTool';

type MissFixture = {
	file: string;
	old_string: string;
	new_string: string;
	fileLineKept: string;
	changedLine: string;
};

const fixture = JSON.parse(
	fs.readFileSync(path.join(__dirname, 'fixtures/edit-misses/reconstructed-neighbor.json'), 'utf8')
) as MissFixture;

describe('similar edit window', () => {
	it('applies a reconstructed neighbor and keeps the file context line', () => {
		const r = applyEdit(fixture.file, fixture.old_string, fixture.new_string);
		expect(r.ok).toBe(true);
		if (!r.ok) return;
		expect(r.strategy).toBe('similar');
		expect(r.score).toBeGreaterThan(0.85);
		expect(r.text).toContain(fixture.fileLineKept);
		expect(r.text).not.toContain('greet(n: string)');
		expect(r.text).toContain(fixture.changedLine);
		expect(r.lastLine).toBeGreaterThanOrEqual(r.firstLine);
		expect(similarEditNote(r)).toContain(`file lines ${r.firstLine}-${r.lastLine}`);
		expect(similarEditNote(r)).toContain('not exactly');
	});

	it('keeps the file line when that line is context and the model rewrote it', () => {
		const merged = mergeContextLines(
			['export function greet(name: string) {', '    if (!f.isAlive) return;'],
			['export function greet(n: string) {', '    if (!f.alive) return;'],
			['export function greet(n: string) {', '    if (f.isAlive) return;']
		);
		expect(merged.split('\n')[0]).toBe('export function greet(name: string) {');
		expect(merged.split('\n')[1]).toBe('    if (f.isAlive) return;');
	});

	it('reindents a changed line onto the file indent', () => {
		const file = 'function f() {\n\tif (!ready) return;\n}\n';
		const oldString = 'function f() {\n    if (!redy) return;\n}\n';
		const newString = 'function f() {\n    if (ready) return;\n}\n';
		const r = applyEdit(file, oldString, newString);
		expect(r.ok).toBe(true);
		if (!r.ok) return;
		expect(r.strategy).toBe('similar');
		expect(r.text).toContain('\tif (ready) return;');
		expect(r.text).not.toContain('    if (ready) return;');
	});

	it('refuses two similar blocks, a low score, a short line, and replace_all', () => {
		const block = 'export function greet(name: string) {\n    return 1;\n}\n';
		const file = `${block}${block}`;
		const oldString = 'export function greet(n: string) {\n    return 1;\n}\n';
		const ambiguous = applyEdit(file, oldString, 'export function greet(n: string) {\n    return 2;\n}\n');
		expect(ambiguous.ok).toBe(false);

		const low = applyEdit(
			'const alpha = 1;\nconst beta = 2;\n',
			'completely different text here\nanother unrelated line\n',
			'const alpha = 3;\nconst beta = 4;\n'
		);
		expect(low.ok).toBe(false);

		const short = applyEdit('const zzz = 1;\n', 'yyy', 'const zzz = 2;\n');
		expect(short.ok).toBe(false);

		const all = applyEdit(fixture.file, fixture.old_string, fixture.new_string, true);
		expect(all.ok).toBe(false);
	});

	it('leaves an exact match on the exact strategy', () => {
		const r = applyEdit('const a = 1;\n', 'const a = 1;', 'const a = 2;');
		expect(r.ok).toBe(true);
		if (!r.ok) return;
		expect(r.strategy).toBe('exact');
		expect(r.score).toBeUndefined();
		expect(similarEditNote(r)).toBe('');
	});

	it('stays a miss when similarEditMatch is off', () => {
		const r = applyEdit(fixture.file, fixture.old_string, fixture.new_string, false, { similar: false });
		expect(r.ok).toBe(false);
	});

	it('strips an N| prefix from most lines and then applies', () => {
		const file = 'class A\n{\n    int X = 1;\n    int Y = 2;\n}\n';
		const oldString = '   3|    int X = 1;\n    int Y = 2;\n   5|}';
		const r = applyEdit(file, oldString, '   3|    int X = 9;\n    int Y = 2;\n   5|}');
		expect(r.ok).toBe(true);
		if (r.ok) expect(r.text).toContain('int X = 9;');
	});
});

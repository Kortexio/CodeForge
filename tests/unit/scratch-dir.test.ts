/**
 * Harness-owned scratch directory for boundary probes: scoped exemption, cleanup, and the notes
 * that point the model at it.
 */
jest.mock('vscode', () => require('../support/vscodeFsMock'));

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
	createScratchDir,
	isInsideScratch,
	liveScratchDirsForTests,
	removeScratchDir,
	scratchRoot,
} from '../../extensions/codeforge/src/bridge/scratchDir';
import { pathsOutsideWorkspace } from '../../extensions/codeforge/src/bridge/workspaceWriteGate';
import { specCheckMutationRefusal } from '../../extensions/codeforge/src/agent/mutationGuard';
import { runtimeVerifyNote, specSelfCheckNote } from '../../extensions/codeforge/src/agent/nudges';

describe('scratch directory', () => {
	const made: string[] = [];
	afterEach(() => {
		for (const d of made.splice(0)) removeScratchDir(d);
	});

	it('is created under the OS temp dir, outside any workspace, and registered', () => {
		const dir = createScratchDir();
		made.push(dir);
		expect(fs.statSync(dir).isDirectory()).toBe(true);
		expect(path.relative(scratchRoot(), dir).startsWith('..')).toBe(false);
		expect(path.resolve(dir).startsWith(path.resolve(os.tmpdir()))).toBe(true);
		expect(liveScratchDirsForTests()).toContain(dir);
	});

	it('exempts only the directory itself and what is inside it', () => {
		const dir = createScratchDir();
		made.push(dir);
		expect(isInsideScratch(dir)).toBe(true);
		expect(isInsideScratch(path.join(dir, 'probe', 'Program.cs'))).toBe(true);
		expect(isInsideScratch(path.dirname(dir))).toBe(false);
		expect(isInsideScratch(path.join(dir, '..', 'other', 'x.js'))).toBe(false);
		expect(isInsideScratch(path.join(os.tmpdir(), 'unrelated', 'x.js'))).toBe(false);
		expect(isInsideScratch('')).toBe(false);
	});

	it('is removed with its files when the run ends, and then stops being exempt', () => {
		const dir = createScratchDir();
		fs.mkdirSync(path.join(dir, 'probe'), { recursive: true });
		fs.writeFileSync(path.join(dir, 'probe', 'a.txt'), 'x');
		removeScratchDir(dir);
		expect(fs.existsSync(dir)).toBe(false);
		expect(isInsideScratch(path.join(dir, 'probe', 'a.txt'))).toBe(false);
		expect(liveScratchDirsForTests()).not.toContain(dir);
	});

	it('never deletes a directory it did not create', () => {
		const foreign = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-foreign-'));
		try {
			removeScratchDir(foreign);
			expect(fs.existsSync(foreign)).toBe(true);
			const lookalike = path.join(scratchRoot(), 'not-created-here');
			fs.mkdirSync(lookalike, { recursive: true });
			removeScratchDir(lookalike);
			expect(fs.existsSync(lookalike)).toBe(true);
			fs.rmSync(lookalike, { recursive: true, force: true });
		} finally {
			fs.rmSync(foreign, { recursive: true, force: true });
		}
	});

	it('removeScratchDir(undefined) is a no-op', () => {
		expect(() => removeScratchDir(undefined)).not.toThrow();
	});
});

describe('outside-workspace gate and spec-check guard', () => {
	const ws = path.join(os.tmpdir(), 'cf-scratch-ws');

	it('does not flag a path inside a live scratch directory, but flags any other outside path', () => {
		const dir = createScratchDir();
		try {
			const probe = path.join(dir, 'Program.cs');
			expect(pathsOutsideWorkspace(ws, [probe])).toEqual([]);
			const other = path.join(os.tmpdir(), 'cf-other-dir', 'Program.cs');
			expect(pathsOutsideWorkspace(ws, [probe, other])).toEqual([other]);
		} finally {
			removeScratchDir(dir);
		}
		expect(pathsOutsideWorkspace(ws, [path.join(dir, 'Program.cs')])).toHaveLength(1);
	});

	it('lets a probe be written during the spec check only inside the scratch directory', () => {
		const base = { active: true, tool: 'write', isTestPath: false, fileExists: false } as const;
		expect(specCheckMutationRefusal({ ...base })).toMatch(/do not add files inside the workspace/);
		expect(specCheckMutationRefusal({ ...base, inScratch: true })).toBeUndefined();
		expect(specCheckMutationRefusal({ ...base, isTestPath: true })).toMatch(/test directory/);
	});
});

describe('notes that point at the scratch directory', () => {
	const dir = path.join(os.tmpdir(), 'codeforge-scratch', 'abc123');
	const input = { sourcePaths: ['src/a.js'], specPaths: ['docs/spec.md'], testPaths: [] };

	it('spec check names the directory and asks for one probe covering every boundary', () => {
		const note = specSelfCheckNote({ ...input, scratchDir: dir });
		expect(note).toContain(dir);
		expect(note).toMatch(/ONE probe/);
		expect(note).toMatch(/run it once/);
		expect(note).toMatch(/nothing to clean up/);
		// The requirement is unchanged: execute the exact boundary and compare with the spec.
		expect(note).toMatch(/Reading the code is not proof/);
		expect(note).toMatch(/execute the code at the exact boundary value/);
		expect(note).not.toMatch(/delete it before finishing/);
	});

	it('spec check without a scratch directory keeps the OS-temp wording', () => {
		const note = specSelfCheckNote(input);
		expect(note).toMatch(/outside the workspace \(OS temp dir\) and delete it before finishing/);
		expect(note).not.toMatch(/scratch directory/);
	});

	it('runtime verify names the directory and still requires running the changed code', () => {
		const note = runtimeVerifyNote({ sourcePaths: ['src/a.js'], scratchDir: dir });
		expect(note).toContain(dir);
		expect(note).toMatch(/Run the changed code once and observe the result/);
		expect(note).not.toMatch(/delete them afterwards/);
		expect(runtimeVerifyNote({ sourcePaths: ['src/a.js'] })).toMatch(/delete them afterwards/);
	});
});

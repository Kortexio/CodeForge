/**
 * Two runs in one journal: each run records under its own session and turn, the panel reads the
 * session it shows, and a path written by one run is leased against the other.
 */
import * as path from 'path';
import { EditJournal, createSubRunJournal } from '../../extensions/codeforge/src/agent/editJournal';
import {
    claimPath,
    leasedRecorder,
    pathLeaseOwner,
    releasePathLeases,
    resetPathLeasesForTests,
    setLeaseOwnerTitle,
} from '../../extensions/codeforge/src/agent/pathLease';

const disk = new Map<string, string>();
const readRaw = (p: string) => Promise.resolve(disk.get(p));
const abs = (rel: string) => path.resolve(process.cwd(), rel);

beforeEach(() => {
    disk.clear();
    resetPathLeasesForTests();
});

describe('EditJournal with several runs', () => {
    it('each run records under its own session and turn while the panel shows another', async () => {
        const j = new EditJournal();
        j.setContext('B', 2);
        disk.set('a.ts', 'a before');
        disk.set('b.ts', 'b before');
        await j.recorder('A', 1).recordBeforeWrite('a.ts', readRaw);
        await j.recorder('B', 2).recordBeforeWrite('b.ts', readRaw);

        expect(j.listPending().map(e => [e.path, e.sessionId, e.turn])).toEqual([['b.ts', 'B', 2]]);
        j.setContext('A', 1);
        expect(j.listPending().map(e => [e.path, e.sessionId, e.turn])).toEqual([['a.ts', 'A', 1]]);
    });

    it('accepting a turn in one session does not hide the same turn number of another', async () => {
        const j = new EditJournal();
        await j.recorder('A', 1).recordBeforeWrite('x.ts', readRaw);
        await j.recorder('B', 1).recordBeforeWrite('y.ts', readRaw);

        j.setContext('A', 1);
        j.accept();
        expect(j.listPending()).toEqual([]);

        j.setContext('B', 1);
        expect(j.listPending().map(e => e.path)).toEqual(['y.ts']);
    });

    it('absorb labels a sub-run with the parent session it is given, not the panel session', async () => {
        const j = new EditJournal();
        j.setContext('B', 1);
        const child = createSubRunJournal('sub-run-test', 1);
        await child.recordBeforeWrite('c.ts', readRaw);

        j.absorb(child, 'A');

        expect(child.recordedPaths()).toEqual([]);
        j.setContext('A', 1);
        expect(j.listPending().map(e => [e.path, e.sessionId])).toEqual([['c.ts', 'A']]);
        j.setContext('B', 1);
        expect(j.listPending()).toEqual([]);
    });

    it('clearSession with an id drops only that session', async () => {
        const j = new EditJournal();
        await j.recorder('A', 1).recordBeforeWrite('x.ts', readRaw);
        await j.recorder('B', 1).recordBeforeWrite('y.ts', readRaw);

        j.clearSession('A');

        expect(j.recordedPaths()).toEqual(['y.ts']);
    });
});

describe('path leases across runs', () => {
    it('a second owner is refused with the session title, and the first owner keeps the path', () => {
        setLeaseOwnerTitle('A', 'Refactor auth');
        claimPath(abs('src/a.ts'), 'A');
        expect(() => claimPath(abs('src/a.ts'), 'B')).toThrow('path is being edited by session Refactor auth');
        expect(() => claimPath(abs('src/a.ts'), 'A')).not.toThrow();
        expect(pathLeaseOwner(abs('src/a.ts'))).toBe('A');
    });

    it('releasing the owner frees its paths for the next run', () => {
        claimPath(abs('src/a.ts'), 'A');
        claimPath(abs('src/b.ts'), 'A');
        expect(releasePathLeases('A')).toBe(2);
        expect(() => claimPath(abs('src/a.ts'), 'B')).not.toThrow();
    });

    it('a leased recorder refuses the second run before anything is captured or written', async () => {
        const j = new EditJournal();
        const runA = leasedRecorder(j.recorder('A', 1), 'A');
        const runB = leasedRecorder(j.recorder('B', 1), 'B');
        disk.set(abs('z.ts'), 'original');

        await runA.recordBeforeWrite(abs('z.ts'), readRaw);
        await expect(runB.recordBeforeWrite(abs('z.ts'), readRaw)).rejects.toThrow('path is being edited by session');

        j.setContext('B', 1);
        expect(j.listPending()).toEqual([]);
        j.setContext('A', 1);
        expect(j.listPending()).toHaveLength(1);
    });
});

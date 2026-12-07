/**
 * Process-wide state that two runs share: the browser page, the build/verify lock and the computer
 * grant.
 */
// eslint-disable-next-line @typescript-eslint/no-var-requires, @typescript-eslint/no-unsafe-return -- same vscode mock as the other suites
jest.mock('vscode', () => require('../support/vscodeFsMock'));

import { BROWSER_BUSY_RESULT, browserOwner, withBrowserOwner } from '../../extensions/codeforge/src/browser/owner';
import { withWorkspaceBuildLock } from '../../extensions/codeforge/src/agent/workspaceBuildLock';
import {
    clearComputerGrant,
    computerTurnGranted,
    grantComputerTurn,
} from '../../extensions/codeforge/src/computer/guard';

function gate() {
    let open!: () => void;
    const promise = new Promise<void>(resolve => {
        open = resolve;
    });
    return { promise, open };
}

const tick = () => new Promise(resolve => setTimeout(resolve, 5));

describe('browser owner lock', () => {
    it('a second run gets the busy result while the first run has a call in flight', async () => {
        const hold = gate();
        const first = withBrowserOwner('run-A', () => hold.promise.then(() => 'A done'));
        await tick();
        expect(browserOwner()).toBe('run-A');

        const second = await withBrowserOwner('run-B', () => Promise.resolve('B ran'));
        expect(second).toBe(BROWSER_BUSY_RESULT);

        hold.open();
        await expect(first).resolves.toBe('A done');
        expect(browserOwner()).toBeUndefined();
        await expect(withBrowserOwner('run-B', () => Promise.resolve('B ran'))).resolves.toBe('B ran');
    });

    it('the same run may make overlapping calls (sub-runs share the session id)', async () => {
        const hold = gate();
        const outer = withBrowserOwner('run-A', () => hold.promise.then(() => 'outer'));
        const inner = await withBrowserOwner('run-A', () => Promise.resolve('inner'));
        expect(inner).toBe('inner');
        hold.open();
        await expect(outer).resolves.toBe('outer');
    });

    it('a call without a session id takes no lock', async () => {
        const hold = gate();
        const held = withBrowserOwner('run-A', () => hold.promise.then(() => 'A'));
        await expect(withBrowserOwner(undefined, () => Promise.resolve('headless'))).resolves.toBe('headless');
        hold.open();
        await held;
    });

    it('a failing call releases the lock', async () => {
        await expect(withBrowserOwner('run-A', () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
        expect(browserOwner()).toBeUndefined();
    });
});

describe('workspace build lock', () => {
    it('two verification runs in one workspace never overlap', async () => {
        let inFlight = 0;
        let peak = 0;
        const run = async () => {
            inFlight += 1;
            peak = Math.max(peak, inFlight);
            await tick();
            inFlight -= 1;
        };
        await Promise.all([withWorkspaceBuildLock('C:\\proj', run), withWorkspaceBuildLock('c:/PROJ', run)]);
        expect(peak).toBe(1);
    });

    it('two workspaces do not wait for each other', async () => {
        const hold = gate();
        const a = withWorkspaceBuildLock('C:\\one', () => hold.promise);
        let ranOther = false;
        await withWorkspaceBuildLock('C:\\two', () => {
            ranOther = true;
            return Promise.resolve();
        });
        expect(ranOther).toBe(true);
        hold.open();
        await a;
    });

    it('a failing verification does not block the next one', async () => {
        const failing = withWorkspaceBuildLock('C:\\fail', () => Promise.reject(new Error('build broke')));
        const next = withWorkspaceBuildLock('C:\\fail', () => Promise.resolve('next'));
        await expect(failing).rejects.toThrow('build broke');
        await expect(next).resolves.toBe('next');
    });
});

describe('computer grant per run', () => {
    afterEach(() => {
        clearComputerGrant();
    });

    it('granting one run does not grant another, and starting a run does not clear the first grant', () => {
        grantComputerTurn('sess:1:100');
        clearComputerGrant('sess:2:200');
        expect(computerTurnGranted('sess:1:100')).toBe(true);
        expect(computerTurnGranted('sess:2:200')).toBe(false);
    });

    it('clearing one run leaves the other granted', () => {
        grantComputerTurn('sess:1:100');
        grantComputerTurn('sess:2:200');
        clearComputerGrant('sess:1:100');
        expect(computerTurnGranted('sess:1:100')).toBe(false);
        expect(computerTurnGranted('sess:2:200')).toBe(true);
    });
});

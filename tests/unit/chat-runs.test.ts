import { admitChatRun, parallelRunLimit, tabSwitchAllowed } from '../../extensions/codeforge/src/agent/chatRuns';

describe('chat run slots', () => {
    it('uses the probed llama parallel count, then the setting, then 1', () => {
        expect(parallelRunLimit(2, 1)).toBe(2);
        expect(parallelRunLimit(undefined, 3)).toBe(3);
        expect(parallelRunLimit(undefined, undefined)).toBe(1);
        expect(parallelRunLimit(0, 0)).toBe(1);
    });

    it('queues a run once every slot is busy and starts one when a slot is free', () => {
        expect(admitChatRun(1, 1)).toBe('queue');
        expect(admitChatRun(0, 1)).toBe('start');
        expect(admitChatRun(1, 2)).toBe('start');
        expect(admitChatRun(2, 2)).toBe('queue');
    });

    it('locks tab switching only while a run is active on a one-slot server', () => {
        expect(tabSwitchAllowed(1, true)).toBe(false);
        expect(tabSwitchAllowed(1, false)).toBe(true);
        expect(tabSwitchAllowed(2, true)).toBe(true);
    });
});

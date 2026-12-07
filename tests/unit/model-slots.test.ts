import {
    modelSlotsInUse,
    resetModelSlotsForTests,
    withModelSlot,
} from '../../extensions/codeforge/src/agent/modelSlots';

function gate() {
    let open!: () => void;
    const promise = new Promise<void>(resolve => {
        open = resolve;
    });
    return { promise, open };
}

const tick = () => new Promise(resolve => setTimeout(resolve, 5));

describe('withModelSlot', () => {
    beforeEach(() => resetModelSlotsForTests());

    it('limit 1: calls for the same key never overlap', async () => {
        let inFlight = 0;
        let peak = 0;
        const run = async () => {
            inFlight += 1;
            peak = Math.max(peak, inFlight);
            await tick();
            inFlight -= 1;
        };
        await Promise.all([
            withModelSlot('srv|m', 1, run),
            withModelSlot('srv|m', 1, run),
            withModelSlot('srv|m', 1, run),
        ]);
        expect(peak).toBe(1);
        expect(modelSlotsInUse('srv|m')).toBe(0);
    });

    it('limit 2: two calls overlap, the third waits for a slot', async () => {
        const first = gate();
        const second = gate();
        let started = 0;
        const a = withModelSlot('srv|m', 2, () => {
            started += 1;
            return first.promise;
        });
        const b = withModelSlot('srv|m', 2, () => {
            started += 1;
            return second.promise;
        });
        const c = withModelSlot('srv|m', 2, () => {
            started += 1;
            return Promise.resolve();
        });
        await tick();
        expect(started).toBe(2);
        first.open();
        await a;
        await c;
        second.open();
        await b;
        expect(started).toBe(3);
    });

    it('different keys do not share slots', async () => {
        const hold = gate();
        const a = withModelSlot('srv-a|m', 1, () => hold.promise);
        let ranOther = false;
        await withModelSlot('srv-b|m', 1, () => {
            ranOther = true;
            return Promise.resolve();
        });
        expect(ranOther).toBe(true);
        hold.open();
        await a;
    });

    it('a failing call releases its slot for the next waiter', async () => {
        const failing = withModelSlot('srv|m', 1, () => Promise.reject(new Error('boom')));
        const next = withModelSlot('srv|m', 1, () => Promise.resolve('ok'));
        await expect(failing).rejects.toThrow('boom');
        await expect(next).resolves.toBe('ok');
        expect(modelSlotsInUse('srv|m')).toBe(0);
    });

    it('abort while waiting rejects that waiter and leaves the slot to the others', async () => {
        const hold = gate();
        const holder = withModelSlot('srv|m', 1, () => hold.promise);
        const controller = new AbortController();
        let waitingRan = false;
        const waiting = withModelSlot(
            'srv|m',
            1,
            () => {
                waitingRan = true;
                return Promise.resolve();
            },
            controller.signal
        );
        const after = withModelSlot('srv|m', 1, () => Promise.resolve('after'));
        controller.abort();
        await expect(waiting).rejects.toMatchObject({ name: 'AbortError' });
        hold.open();
        await holder;
        await expect(after).resolves.toBe('after');
        expect(waitingRan).toBe(false);
        expect(modelSlotsInUse('srv|m')).toBe(0);
    });

    it('an already aborted signal rejects without taking a slot', async () => {
        const controller = new AbortController();
        controller.abort();
        await expect(withModelSlot('srv|m', 1, () => Promise.resolve(1), controller.signal)).rejects.toMatchObject({
            name: 'AbortError',
        });
        expect(modelSlotsInUse('srv|m')).toBe(0);
    });

    it('a limit below 1 counts as 1', async () => {
        const hold = gate();
        const a = withModelSlot('srv|m', 0, () => hold.promise);
        let ranSecond = false;
        const b = withModelSlot('srv|m', -3, () => {
            ranSecond = true;
            return Promise.resolve();
        });
        await tick();
        expect(ranSecond).toBe(false);
        hold.open();
        await a;
        await b;
        expect(ranSecond).toBe(true);
    });
});

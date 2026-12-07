/**
 * Concurrency limit per server and model. A llama.cpp server started with --parallel N serves N
 * sequences at once; a round beyond that queues inside the server or fails. Every model round
 * takes a slot here first: the main loop, sub-runs, orchestrator items, planning and compaction.
 */

interface Waiter {
    size: number;
    resolve: () => void;
    reject: (err: Error) => void;
    signal?: AbortSignal;
    onAbort?: () => void;
}

interface SlotState {
    active: number;
    waiters: Waiter[];
}

const slots = new Map<string, SlotState>();

function stateFor(key: string): SlotState {
    let state = slots.get(key);
    if (!state) {
        state = { active: 0, waiters: [] };
        slots.set(key, state);
    }
    return state;
}

function cancelledError(): Error {
    const err = new Error('Model slot wait cancelled');
    err.name = 'AbortError';
    return err;
}

/** Hands the slot to the next waiter that fits under its limit. */
function drain(state: SlotState): void {
    for (;;) {
        const next = state.waiters[0];
        if (!next || state.active >= next.size) return;
        state.waiters.shift();
        if (next.signal && next.onAbort) next.signal.removeEventListener('abort', next.onAbort);
        state.active += 1;
        next.resolve();
    }
}

function acquire(state: SlotState, size: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.reject(cancelledError());
    if (state.active < size && state.waiters.length === 0) {
        state.active += 1;
        return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
        const waiter: Waiter = { size, resolve, reject, signal };
        if (signal) {
            waiter.onAbort = () => {
                const at = state.waiters.indexOf(waiter);
                if (at >= 0) state.waiters.splice(at, 1);
                reject(cancelledError());
            };
            signal.addEventListener('abort', waiter.onAbort, { once: true });
        }
        state.waiters.push(waiter);
    });
}

/**
 * Runs `run` once a slot for `key` is free. `limit` is the number of sequences the server takes
 * at once (values below 1 count as 1). The slot is released on success, on error and on abort.
 */
export async function withModelSlot<T>(
    key: string,
    limit: number,
    run: () => Promise<T>,
    signal?: AbortSignal
): Promise<T> {
    const size = Number.isFinite(limit) && limit >= 1 ? Math.floor(limit) : 1;
    const state = stateFor(key);
    await acquire(state, size, signal);
    try {
        return await run();
    } finally {
        state.active -= 1;
        drain(state);
    }
}

/** Slots in use for a key (tests and diagnostics). */
export function modelSlotsInUse(key: string): number {
    return slots.get(key)?.active ?? 0;
}

/** Drops all state (tests only). */
export function resetModelSlotsForTests(): void {
    slots.clear();
}

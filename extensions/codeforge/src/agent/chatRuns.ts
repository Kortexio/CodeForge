/**
 * Admission for one chat run against the server slot limit.
 * The limit is llama.cpp `parallel` once probed, otherwise `codeforge.ai.maxParallelRuns`.
 */

export function parallelRunLimit(probed: number | undefined, configured: number | undefined): number {
    if (typeof probed === 'number' && Number.isFinite(probed) && probed >= 1) {
        return Math.floor(probed);
    }
    if (typeof configured === 'number' && Number.isFinite(configured) && configured >= 1) {
        return Math.min(16, Math.floor(configured));
    }
    return 1;
}

/** `running` is how many chat runs are already inside a turn. */
export function admitChatRun(running: number, limit: number): 'start' | 'queue' {
    const cap = parallelRunLimit(limit, undefined);
    return running >= cap ? 'queue' : 'start';
}

/** With one slot, a running agent keeps the tab bar locked. With more, switching is free. */
export function tabSwitchAllowed(limit: number, anyRunning: boolean): boolean {
    return parallelRunLimit(limit, undefined) >= 2 || !anyRunning;
}

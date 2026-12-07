/**
 * Verification runs (the oracle's build and test commands) take one lock per workspace, in order.
 * Two runs in the same project would otherwise build over each other's files; two projects do not wait.
 */

const tails = new Map<string, Promise<unknown>>();

function keyFor(workspaceRoot: string | undefined): string {
    return (workspaceRoot ?? '').replace(/\\/g, '/').toLowerCase();
}

export function withWorkspaceBuildLock<T>(workspaceRoot: string | undefined, run: () => Promise<T>): Promise<T> {
    const key = keyFor(workspaceRoot);
    const previous = tails.get(key) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(run);
    tails.set(
        key,
        next.catch(() => undefined)
    );
    return next;
}

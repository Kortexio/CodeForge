/**
 * One writer per absolute path across runs. The first run that writes a path holds it until the
 * run ends; another run that writes it gets a tool error instead of overwriting the other run's
 * work. Sub-runs carry their parent's owner, so they never conflict with the parent.
 */

import * as path from 'path';
import type { EditRecorder } from './editJournal';

interface Lease {
    owner: string;
}

const leases = new Map<string, Lease>();
const titles = new Map<string, string>();

function keyFor(absPath: string): string {
    const resolved = path.resolve(absPath);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** Name shown in the conflict error (the session title); the owner id is used when unset. */
export function setLeaseOwnerTitle(owner: string, title: string): void {
    titles.set(owner, title);
}

/** A child owner is `${parent}/sub-${n}`. The child may write a path the parent already holds. */
export function leaseParentOwner(owner: string): string | undefined {
    const cut = owner.lastIndexOf('/sub-');
    if (cut <= 0) return undefined;
    return owner.slice(0, cut);
}

function leaseAllows(held: string, requester: string): boolean {
    if (held === requester) return true;
    return leaseParentOwner(requester) === held;
}

/** Takes the path for `owner`. Throws when another owner holds it; the owner keeps it otherwise. */
export function claimPath(absPath: string, owner: string): void {
    const key = keyFor(absPath);
    const held = leases.get(key);
    if (held && !leaseAllows(held.owner, owner)) {
        throw new Error(`path is being edited by session ${titles.get(held.owner) ?? held.owner}`);
    }
    leases.set(key, { owner });
}

/** Drops every path `owner` holds. Call when the run ends. Returns how many were released. */
export function releasePathLeases(owner: string): number {
    let released = 0;
    for (const [key, lease] of leases) {
        if (lease.owner !== owner) continue;
        leases.delete(key);
        released += 1;
    }
    return released;
}

export function pathLeaseOwner(absPath: string): string | undefined {
    return leases.get(keyFor(absPath))?.owner;
}

/**
 * A recorder that claims each written path for `owner` before the journal captures it. A refused
 * claim throws before anything is captured or written, so the tool call fails cleanly.
 */
export function leasedRecorder(base: EditRecorder, owner: string): EditRecorder {
    return {
        recordBeforeWrite: async (filePath, readRaw, opts) => {
            claimPath(filePath, owner);
            await base.recordBeforeWrite(filePath, readRaw, opts);
        },
        rememberWritten: (filePath, content) => base.rememberWritten(filePath, content),
    };
}

/** Drops all leases and titles (tests only). */
export function resetPathLeasesForTests(): void {
    leases.clear();
    titles.clear();
}

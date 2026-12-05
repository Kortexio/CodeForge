/**
 * web_download: fetch an http(s) URL into a workspace file.
 * The target must stay inside the workspace; the body is size-capped and hashed.
 */

import { createHash } from 'crypto';
import * as fs from 'fs/promises';
import * as path from 'path';
import { webFetchBlockedReason } from '../agent/webTools';

export const DEFAULT_DOWNLOAD_MAX_MB = 200;
export const HARD_DOWNLOAD_MAX_MB = 2048;

export function resolveDownloadTarget(
    workspaceRoot: string | null | undefined,
    rel: string
): string | { error: string } {
    if (!workspaceRoot) return { error: 'Not run: web_download needs an open workspace folder.' };
    const target = String(rel ?? '').trim();
    if (!target) return { error: 'Error: path is required (workspace-relative file path)' };
    const root = path.resolve(workspaceRoot);
    const full = path.resolve(root, target);
    const relToRoot = path.relative(root, full);
    if (!relToRoot || relToRoot.startsWith('..') || path.isAbsolute(relToRoot)) {
        return { error: 'Error: path must be a file inside the workspace' };
    }
    return full;
}

export interface DownloadOptions {
    workspaceRoot?: string | null;
    maxMb?: number;
    overwrite?: boolean;
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
}

export async function webDownload(url: string, rel: string, opts: DownloadOptions = {}): Promise<string> {
    const blocked = webFetchBlockedReason(url);
    if (blocked) return blocked;
    const target = resolveDownloadTarget(opts.workspaceRoot, rel);
    if (typeof target !== 'string') return target.error;
    const maxMb = Math.max(1, Math.min(HARD_DOWNLOAD_MAX_MB, Number(opts.maxMb) || DEFAULT_DOWNLOAD_MAX_MB));
    const maxBytes = maxMb * 1024 * 1024;
    if (!opts.overwrite) {
        const exists = await fs.stat(target).then(
            () => true,
            () => false
        );
        if (exists) return `Error: ${rel} already exists. Pass overwrite: true to replace it.`;
    }
    const res = await (opts.fetchImpl ?? fetch)(url, { redirect: 'follow', signal: opts.signal });
    const finalBlocked = res.url ? webFetchBlockedReason(res.url) : null;
    if (finalBlocked) return `${finalBlocked} (after redirect to ${res.url})`;
    if (!res.ok) return `Error: HTTP ${res.status} ${res.statusText} for ${url}`;
    const declared = Number(res.headers.get('content-length') ?? '');
    if (Number.isFinite(declared) && declared > maxBytes) {
        return `Error: ${url} is ${Math.round(declared / 1024 / 1024)} MB, above max_mb ${maxMb}.`;
    }
    if (!res.body) return `Error: empty response body for ${url}`;
    await fs.mkdir(path.dirname(target), { recursive: true });
    const temp = `${target}.cf-download-${Date.now()}`;
    const hash = createHash('sha256');
    let bytes = 0;
    const handle = await fs.open(temp, 'w');
    try {
        const reader = res.body.getReader();
        for (;;) {
            const chunk = (await reader.read()) as { done: boolean; value?: Uint8Array };
            if (chunk.done || !chunk.value) break;
            const value = chunk.value;
            bytes += value.byteLength;
            if (bytes > maxBytes) {
                await reader.cancel().catch(() => undefined);
                throw new Error(`download exceeded max_mb ${maxMb}`);
            }
            hash.update(value);
            await handle.write(value);
        }
    } catch (err) {
        await handle.close().catch(() => undefined);
        await fs.unlink(temp).catch(() => undefined);
        return `Error: ${err instanceof Error ? err.message : String(err)}`;
    }
    await handle.close();
    const encoding = (res.headers.get('content-encoding') ?? 'identity').toLowerCase();
    if (encoding === 'identity' && Number.isFinite(declared) && declared > 0 && bytes !== declared) {
        await fs.unlink(temp).catch(() => undefined);
        return `Error: received ${bytes} bytes but the server declared ${declared}`;
    }
    await fs.rename(temp, target);
    const relOut = path.relative(path.resolve(opts.workspaceRoot as string), target).replace(/\\/g, '/');
    return [
        `Downloaded ${url} to ${relOut}`,
        `bytes=${bytes} | sha256=${hash.digest('hex')} | contentType=${res.headers.get('content-type') ?? 'unknown'}`,
    ].join('\n');
}

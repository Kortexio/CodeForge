/**
 * Windows PowerShell 5.1 runner shared by computer use and system tools.
 * Scripts go through a temp .ps1 file so quoting never depends on the command line.
 */

import { execFile } from 'child_process';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';

export interface PowerShellResult {
    stdout: string;
    stderr: string;
    exitCode: number;
    timedOut: boolean;
}

export interface PowerShellOptions {
    timeoutMs?: number;
    signal?: AbortSignal;
}

/** Single-quoted PowerShell literal. Safe for any string value. */
export function psQuote(value: string): string {
    return `'${String(value).replace(/'/g, "''")}'`;
}

/** `@('a','b')` array literal. */
export function psArray(values: readonly string[]): string {
    return `@(${values.map(psQuote).join(',')})`;
}

export function windowsOnlyReason(feature: string): string | null {
    if (process.platform === 'win32') return null;
    return `Not run: ${feature} is implemented on Windows only.`;
}

export async function runPowerShellScript(script: string, opts: PowerShellOptions = {}): Promise<PowerShellResult> {
    const file = path.join(os.tmpdir(), `cf-ps-${Date.now()}-${Math.random().toString(16).slice(2)}.ps1`);
    // BOM so Windows PowerShell 5.1 reads non-ASCII literals as UTF-8.
    const prelude = '$ErrorActionPreference = "Stop"\n[Console]::OutputEncoding = [System.Text.Encoding]::UTF8\n';
    await fs.writeFile(file, `\ufeff${prelude}${script}`, 'utf8');
    try {
        return await new Promise<PowerShellResult>(resolve => {
            execFile(
                'powershell.exe',
                ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file],
                {
                    timeout: opts.timeoutMs ?? 30_000,
                    windowsHide: true,
                    maxBuffer: 8_000_000,
                    signal: opts.signal,
                    encoding: 'utf8',
                },
                (err, stdout, stderr) => {
                    const e = err as (NodeJS.ErrnoException & { code?: number | string; killed?: boolean }) | null;
                    const timedOut = !!e?.killed;
                    const exitCode = e ? (typeof e.code === 'number' ? e.code : 1) : 0;
                    resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), exitCode, timedOut });
                }
            );
        });
    } finally {
        await fs.unlink(file).catch(() => undefined);
    }
}

/** Strips the CLIXML/progress noise PowerShell writes to stderr. */
export function cleanPowerShellError(stderr: string): string {
    const text = stderr
        .replace(/#< CLIXML[\s\S]*?(?=<Objs|$)/g, '')
        .replace(/<Objs[\s\S]*?<\/Objs>/g, m => {
            const errs = [...m.matchAll(/<S S="Error">([\s\S]*?)<\/S>/g)].map(x => x[1]);
            return errs.join('');
        })
        .replace(/_x000D__x000A_/g, '\n')
        .replace(/\r/g, '')
        .split('\n')
        .map(l => l.trimEnd())
        .filter(
            l =>
                l &&
                !/^\s*\+/.test(l) &&
                !/^\s*~+\s*$/.test(l) &&
                !/^At .*\.ps1:\d+ char:\d+$/.test(l) &&
                !/^\s+\w+Exception$/.test(l)
        )
        .join('\n')
        .trim();
    return text.length > 1500 ? `${text.slice(0, 1500)}…` : text;
}

/** Runs a script and returns stdout, or an `Error: …` line with the PowerShell message. */
export async function runPowerShellText(script: string, opts: PowerShellOptions = {}): Promise<string> {
    const r = await runPowerShellScript(script, opts);
    if (r.timedOut) return `Error: timed out after ${Math.round((opts.timeoutMs ?? 30_000) / 1000)}s`;
    if (r.exitCode !== 0) {
        const msg = cleanPowerShellError(r.stderr) || r.stdout.trim() || `exit code ${r.exitCode}`;
        return `Error: ${msg}`;
    }
    return r.stdout.trim();
}

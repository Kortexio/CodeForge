/**
 * Executes the system / interaction / windows_admin tools.
 * Every mutating action reads the machine state back and fails when it does not match.
 */

import { execFile } from 'child_process';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import {
    accessDeniedHint,
    buildAccountScript,
    buildElevatedFiles,
    buildElevatedScript,
    buildMonitorScript,
    buildProcessScript,
    buildRegistryScript,
    buildScheduledTaskScript,
    buildPackageCall,
    buildServiceScript,
    chocoListHasId,
    cleanWingetOutput,
    resolveMsiPath,
    wingetListHasId,
    type Built,
    type PackageExec,
} from './actions';
import { psQuote, runPowerShellScript, runPowerShellText, windowsOnlyReason, cleanPowerShellError } from './powershell';

export interface SystemToolContext {
    workspaceRoot?: string | null;
    signal?: AbortSignal;
}

export function interactiveUnavailableReason(): string | null {
    if (process.env.CODEFORGE_HEADLESS === '1' || process.env.CODEFORGE_BENCH === '1' || process.env.CI === 'true') {
        return 'Not run: no interactive user in headless/bench runs.';
    }
    return null;
}

function parseJson(text: string): unknown {
    const start = text.search(/[[{]/);
    if (start < 0) return undefined;
    try {
        return JSON.parse(text.slice(start));
    } catch {
        return undefined;
    }
}

function asArray(v: unknown): unknown[] {
    if (v === undefined || v === null) return [];
    return Array.isArray(v) ? v : [v];
}

function formatRow(row: unknown): string {
    if (!row || typeof row !== 'object') return String(row);
    return Object.entries(row as Record<string, unknown>)
        .filter(([, v]) => v !== null && v !== undefined && v !== '')
        .map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
        .join(' | ');
}

/** `{ total, rows }` becomes a line per row; other objects stay JSON. */
export function formatSystemResult(data: unknown): string {
    if (Array.isArray(data)) {
        return data.length ? data.map(formatRow).join('\n') : '(none)';
    }
    if (data && typeof data === 'object') {
        const obj = data as Record<string, unknown>;
        if ('rows' in obj) {
            const rows = asArray(obj.rows);
            const head = typeof obj.total === 'number' ? `${rows.length} of ${obj.total} shown` : `${rows.length} rows`;
            return rows.length ? `${head}\n${rows.map(formatRow).join('\n')}` : `${head}\n(none)`;
        }
        if ('events' in obj) {
            const events = asArray(obj.events);
            return events.length ? events.map(formatRow).join('\n') : 'No events matched the filter.';
        }
        return JSON.stringify(obj, null, 1);
    }
    return String(data ?? '');
}

/**
 * Business check on what the machine reports after a mutating action.
 * Returns an error line when the change did not take effect.
 */
export function outcomeError(tool: string, args: Record<string, unknown>, data: unknown): string | null {
    const obj = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    const action = String(args.action ?? '');
    switch (tool) {
        case 'process':
            if (action === 'kill' && asArray(obj.stillRunning).length) {
                return `Error: still running after kill: ${asArray(obj.stillRunning).join(', ')}`;
            }
            if (
                action === 'set_priority' &&
                String(obj.priority ?? '').toLowerCase() !== String(args.priority ?? '').toLowerCase()
            ) {
                return `Error: priority is ${String(obj.priority)} after the change`;
            }
            return null;
        case 'registry':
            if ((action === 'delete_value' || action === 'delete_key') && obj.deleted !== true) {
                return 'Error: the registry entry still exists after delete';
            }
            if (action === 'create_key' && obj.exists !== true) return 'Error: the key does not exist after create_key';
            if (action === 'write') {
                const type = String(obj.kind ?? '');
                const want = String(args.type ?? 'String');
                if (type.toLowerCase() !== want.toLowerCase()) return `Error: value kind is ${type}, expected ${want}`;
            }
            return null;
        case 'service': {
            const status = String(obj.status ?? '');
            if ((action === 'start' || action === 'restart') && status !== 'Running')
                return `Error: service is ${status}`;
            if (action === 'stop' && status !== 'Stopped') return `Error: service is ${status}`;
            return null;
        }
        case 'scheduled_task':
            if (action === 'delete' && obj.deleted !== true) return 'Error: the task still exists after delete';
            return null;
        case 'package':
            if ((action === 'install' || action === 'upgrade') && 'installed' in obj && obj.installed !== true) {
                return `Error: not installed afterwards (msiexec exit ${String(obj.exitCode)})`;
            }
            if (action === 'uninstall' && 'installed' in obj && obj.installed !== false) {
                return `Error: still installed afterwards (msiexec exit ${String(obj.exitCode)})`;
            }
            return null;
        case 'windows_account':
            if (action === 'add_to_group' && obj.member !== true)
                return 'Error: the user is not in the group after add';
            if (action === 'remove_from_group' && obj.member !== false) return 'Error: the user is still in the group';
            if (action === 'delete_user' && obj.deleted !== true) return 'Error: the user still exists';
            if (action === 'enable_user' && obj.enabled !== true) return 'Error: the user is still disabled';
            if (action === 'disable_user' && obj.enabled !== false) return 'Error: the user is still enabled';
            return null;
        default:
            return null;
    }
}

async function runBuilt(
    tool: string,
    args: Record<string, unknown>,
    built: Built,
    ctx: SystemToolContext
): Promise<string> {
    if ('error' in built) return built.error;
    const r = await runPowerShellScript(built.script, { timeoutMs: built.timeoutMs, signal: ctx.signal });
    if (r.timedOut) return `Error: timed out after ${Math.round((built.timeoutMs ?? 30_000) / 1000)}s`;
    if (r.exitCode !== 0) {
        const msg = cleanPowerShellError(r.stderr) || r.stdout.trim() || `exit code ${r.exitCode}`;
        return `Error: ${msg}${accessDeniedHint(msg)}`;
    }
    const data = parseJson(r.stdout);
    if (data === undefined) {
        return r.stdout.trim() ? `Error: unexpected output: ${r.stdout.trim().slice(0, 500)}` : 'Error: no output';
    }
    const failed = outcomeError(tool, args, data);
    const text = formatSystemResult(data);
    return failed ? `${failed}\n${text}` : text;
}

function runFile(
    exe: string,
    argv: string[],
    timeoutMs: number,
    signal?: AbortSignal
): Promise<{ code: number; out: string; timedOut: boolean; missing: boolean }> {
    return new Promise(resolve => {
        execFile(
            exe,
            argv,
            { timeout: timeoutMs, windowsHide: true, maxBuffer: 8_000_000, signal, encoding: 'utf8' },
            (err, stdout, stderr) => {
                const e = err as (NodeJS.ErrnoException & { killed?: boolean }) | null;
                resolve({
                    code: e ? (typeof e.code === 'number' ? e.code : 1) : 0,
                    out: `${stdout ?? ''}${stderr ? `\n${stderr}` : ''}`,
                    timedOut: !!e?.killed,
                    missing: e?.code === 'ENOENT',
                });
            }
        );
    });
}

function clipToolText(text: string): string {
    return text.length > 6000 ? `${text.slice(0, 6000)}\n…[clipped: ${text.length} chars]` : text;
}

async function runPackage(call: PackageExec, ctx: SystemToolContext): Promise<string> {
    const r = await runFile(call.exe, call.argv, call.timeoutMs, ctx.signal);
    if (r.missing) return call.missing;
    if (r.timedOut) return `Error: ${call.exe} timed out after ${Math.round(call.timeoutMs / 60_000)} min`;
    const out = call.exe === 'winget' ? cleanWingetOutput(r.out) : r.out.trim();
    const clipped = clipToolText(out);
    if (!call.verify) {
        return r.code === 0 ? clipped || '(no output)' : `Error: ${call.exe} exit code ${r.code}\n${clipped}`;
    }
    const check = await runFile(call.verify.exe, call.verify.argv, call.verify.timeoutMs, ctx.signal);
    const installed =
        call.verify.detect === 'choco'
            ? chocoListHasId(check.out, call.verify.id)
            : wingetListHasId(check.out, call.verify.id);
    if (installed !== call.verify.expectInstalled) {
        return `Error: ${call.exe} exit code ${r.code}; ${call.verify.id} is ${installed ? 'still installed' : 'not installed'} afterwards.${accessDeniedHint(out)}\n${clipped}`;
    }
    return `Verified: ${call.verify.id} is ${installed ? 'installed' : 'not installed'} (${call.exe} exit code ${r.code}).\n${clipped}`;
}

async function runElevated(args: Record<string, unknown>, ctx: SystemToolContext): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cf-elev-'));
    const paths = {
        inner: path.join(dir, 'inner.cmd'),
        wrapper: path.join(dir, 'run.cmd'),
        out: path.join(dir, 'out.txt'),
    };
    const cwd = String(args.cwd ?? '').trim() || ctx.workspaceRoot || '';
    const files = buildElevatedFiles(String(args.command ?? ''), cwd, paths);
    if ('error' in files) return files.error;
    const timeoutMs = Math.max(10_000, Math.min(30 * 60_000, Number(args.timeout_ms) || 5 * 60_000));
    try {
        await fs.writeFile(paths.inner, files.inner, 'utf8');
        await fs.writeFile(paths.wrapper, files.wrapper, 'utf8');
        const r = await runPowerShellScript(buildElevatedScript(paths.wrapper), { timeoutMs, signal: ctx.signal });
        const output = await fs.readFile(paths.out, 'utf8').catch(() => '');
        const clipped = output.length > 8000 ? `${output.slice(0, 8000)}\n…[clipped: ${output.length} chars]` : output;
        if (r.timedOut) {
            return `Error: still running after ${Math.round(timeoutMs / 1000)}s (the elevated process was not stopped).\n${clipped}`;
        }
        if (r.exitCode !== 0) return `Error: ${cleanPowerShellError(r.stderr) || r.stdout.trim()}`;
        const data = parseJson(r.stdout) as { denied?: boolean; exitCode?: number; alreadyAdmin?: boolean } | undefined;
        if (!data) return `Error: unexpected output: ${r.stdout.trim().slice(0, 300)}`;
        if (data.denied) return 'Not run: denied by user at the UAC prompt.';
        const head = `Exit code ${data.exitCode ?? '?'}${data.alreadyAdmin ? ' (already elevated)' : ' (elevated via UAC)'}`;
        return data.exitCode === 0 ? `${head}\n${clipped}` : `Error: ${head}\n${clipped}`;
    } finally {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
}

async function clipboardTool(args: Record<string, unknown>): Promise<string> {
    const action = String(args.action ?? '');
    if (action === 'read') {
        const text = await vscode.env.clipboard.readText();
        if (!text) return 'The clipboard has no text.';
        return text.length > 20_000 ? `${text.slice(0, 20_000)}\n…[clipped: ${text.length} chars]` : text;
    }
    if (action === 'write') {
        if (typeof args.text !== 'string') return 'Error: write needs text';
        await vscode.env.clipboard.writeText(args.text);
        const back = await vscode.env.clipboard.readText();
        if (back !== args.text) return 'Error: the clipboard does not hold the written text (another app may own it).';
        return `Clipboard set (${args.text.length} chars).`;
    }
    return 'Error: unknown clipboard action. Use one of: read, write.';
}

async function trayBalloon(title: string, message: string, level: string, signal?: AbortSignal): Promise<string> {
    const icon = level === 'error' ? 'Error' : level === 'warning' ? 'Warning' : 'Info';
    const sysIcon = level === 'error' ? 'Error' : level === 'warning' ? 'Warning' : 'Information';
    return await runPowerShellText(
        `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$n = New-Object System.Windows.Forms.NotifyIcon
$n.Icon = [System.Drawing.SystemIcons]::${sysIcon}
$n.Text = 'CodeForge'
$n.BalloonTipTitle = ${psQuote(title.slice(0, 63))}
$n.BalloonTipText = ${psQuote(message.slice(0, 255))}
$n.BalloonTipIcon = '${icon}'
$n.Visible = $true
$n.ShowBalloonTip(8000)
'shown'
Start-Sleep -Seconds 6
$n.Dispose()
`,
        { timeoutMs: 20_000, signal }
    );
}

async function notifyUser(args: Record<string, unknown>, ctx: SystemToolContext): Promise<string> {
    const blocked = interactiveUnavailableReason();
    if (blocked) return blocked;
    const message = String(args.message ?? '').trim();
    if (!message) return 'Error: message is required';
    const title = String(args.title ?? 'CodeForge').trim() || 'CodeForge';
    const level = String(args.level ?? 'info').toLowerCase();
    const text = `${title}: ${message}`;
    if (level === 'error') void vscode.window.showErrorMessage(text);
    else if (level === 'warning') void vscode.window.showWarningMessage(text);
    else void vscode.window.showInformationMessage(text);
    const focused = vscode.window.state?.focused !== false;
    const wantTray = typeof args.tray === 'boolean' ? args.tray : !focused;
    if (!wantTray) return 'Notification shown in CodeForge.';
    const winOnly = windowsOnlyReason('the tray notification');
    if (winOnly) return `Notification shown in CodeForge. Tray: ${winOnly}`;
    const tray = await trayBalloon(title, message, level, ctx.signal);
    return tray.startsWith('Error:')
        ? `Notification shown in CodeForge. Tray balloon failed: ${tray}`
        : 'Notification shown in CodeForge and in the Windows tray.';
}

const OTHER_OPTION = 'Other…';

async function askUser(args: Record<string, unknown>, ctx: SystemToolContext): Promise<string> {
    const blocked = interactiveUnavailableReason();
    if (blocked) return blocked;
    const question = String(args.question ?? '').trim();
    if (!question) return 'Error: question is required';
    const options = Array.isArray(args.options) ? args.options.map(o => String(o).trim()).filter(Boolean) : [];
    const multi = args.multiple === true;
    const freeText = args.allow_free_text !== false;
    const cts = new vscode.CancellationTokenSource();
    const onAbort = () => cts.cancel();
    ctx.signal?.addEventListener('abort', onAbort);
    try {
        if (options.length) {
            const items = freeText && !multi ? [...options, OTHER_OPTION] : options;
            const picked = multi
                ? await vscode.window.showQuickPick(
                      items,
                      { title: 'CodeForge agent asks', placeHolder: question, ignoreFocusOut: true, canPickMany: true },
                      cts.token
                  )
                : await vscode.window.showQuickPick(
                      items,
                      { title: 'CodeForge agent asks', placeHolder: question, ignoreFocusOut: true },
                      cts.token
                  );
            if (picked === undefined || (Array.isArray(picked) && !picked.length)) {
                return 'The user dismissed the question without answering.';
            }
            if (Array.isArray(picked)) return `User selected: ${picked.join('; ')}`;
            if (picked !== OTHER_OPTION) return `User selected: ${picked}`;
        }
        const typed = await vscode.window.showInputBox(
            { title: 'CodeForge agent asks', prompt: question, ignoreFocusOut: true },
            cts.token
        );
        if (typed === undefined) return 'The user dismissed the question without answering.';
        return `User answered: ${typed}`;
    } finally {
        ctx.signal?.removeEventListener('abort', onAbort);
        cts.dispose();
    }
}

/** Host process ids that `process kill` must never stop. */
function hostPids(): number[] {
    return [process.pid, process.ppid];
}

export async function runSystemTool(
    name: string,
    args: Record<string, unknown>,
    ctx: SystemToolContext = {}
): Promise<string> {
    switch (name) {
        case 'clipboard':
            return await clipboardTool(args);
        case 'notify_user':
            return await notifyUser(args, ctx);
        case 'ask_user':
            return await askUser(args, ctx);
    }
    const winOnly = windowsOnlyReason(name);
    if (winOnly) return winOnly;
    switch (name) {
        case 'process':
            return await runBuilt(name, args, buildProcessScript(args, hostPids()), ctx);
        case 'system_monitor':
            return await runBuilt(name, args, buildMonitorScript(args), ctx);
        case 'registry':
            return await runBuilt(name, args, buildRegistryScript(args), ctx);
        case 'service':
            return await runBuilt(name, args, buildServiceScript(args), ctx);
        case 'scheduled_task':
            return await runBuilt(name, args, buildScheduledTaskScript(args), ctx);
        case 'windows_account':
            return await runBuilt(name, args, buildAccountScript(args), ctx);
        case 'package': {
            let next = args;
            if (String(args.manager ?? '').toLowerCase() === 'msi' && args.path !== undefined) {
                const full = resolveMsiPath(String(args.path), ctx.workspaceRoot);
                if (typeof full !== 'string') return full.error;
                next = { ...args, path: full };
            }
            const call = buildPackageCall(next);
            if ('error' in call) return call.error;
            if (call.kind === 'script') {
                return await runBuilt(name, next, { script: call.script, timeoutMs: call.timeoutMs }, ctx);
            }
            return await runPackage(call, ctx);
        }
        case 'run_elevated':
            return await runElevated(args, ctx);
        default:
            return `Error: unknown system tool "${name}"`;
    }
}

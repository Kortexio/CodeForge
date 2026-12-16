/**
 * System tool contract: action lists, argument validation, approval class, and the
 * PowerShell scripts / winget argv each action runs. Pure — no vscode, no child processes.
 */

import * as path from 'path';
import { psArray, psQuote } from './powershell';

export const SYSTEM_TOOLS = ['process', 'system_monitor', 'clipboard'] as const;
export const INTERACTION_TOOLS = ['notify_user', 'ask_user'] as const;
export const WINDOWS_ADMIN_TOOLS = [
    'registry',
    'service',
    'scheduled_task',
    'package',
    'windows_account',
    'run_elevated',
] as const;

export type SystemToolName =
    (typeof SYSTEM_TOOLS)[number] | (typeof INTERACTION_TOOLS)[number] | (typeof WINDOWS_ADMIN_TOOLS)[number];

const ALL_SYSTEM_TOOLS = new Set<string>([...SYSTEM_TOOLS, ...INTERACTION_TOOLS, ...WINDOWS_ADMIN_TOOLS]);
const ADMIN_TOOLS = new Set<string>(WINDOWS_ADMIN_TOOLS);

export function isSystemTool(name: string): name is SystemToolName {
    return ALL_SYSTEM_TOOLS.has(name);
}

export function isWindowsAdminTool(name: string): boolean {
    return ADMIN_TOOLS.has(name);
}

export const PROCESS_ACTIONS = ['list', 'kill', 'set_priority'] as const;
export const MONITOR_ACTIONS = ['snapshot', 'event_log'] as const;
export const CLIPBOARD_ACTIONS = ['read', 'write'] as const;
export const REGISTRY_ACTIONS = ['read', 'list', 'write', 'create_key', 'delete_value', 'delete_key'] as const;
export const SERVICE_ACTIONS = ['list', 'status', 'start', 'stop', 'restart', 'set_startup'] as const;
export const TASK_ACTIONS = ['list', 'get', 'create', 'delete', 'run', 'enable', 'disable'] as const;
export const PACKAGE_ACTIONS = ['search', 'list', 'show', 'list_upgrades', 'install', 'uninstall', 'upgrade'] as const;
export const ACCOUNT_ACTIONS = [
    'list_users',
    'list_groups',
    'group_members',
    'create_user',
    'delete_user',
    'enable_user',
    'disable_user',
    'add_to_group',
    'remove_from_group',
] as const;

export const ACTIONS_BY_TOOL: Record<string, readonly string[]> = {
    process: PROCESS_ACTIONS,
    system_monitor: MONITOR_ACTIONS,
    clipboard: CLIPBOARD_ACTIONS,
    registry: REGISTRY_ACTIONS,
    service: SERVICE_ACTIONS,
    scheduled_task: TASK_ACTIONS,
    package: PACKAGE_ACTIONS,
    windows_account: ACCOUNT_ACTIONS,
};

/** Actions that only observe the machine. They run without an approval dialog. */
const READ_ACTIONS: Record<string, ReadonlySet<string>> = {
    process: new Set(['list']),
    system_monitor: new Set(['snapshot', 'event_log']),
    registry: new Set(['read', 'list']),
    service: new Set(['list', 'status']),
    scheduled_task: new Set(['list', 'get']),
    package: new Set(['search', 'list', 'show', 'list_upgrades']),
    windows_account: new Set(['list_users', 'list_groups', 'group_members']),
};

export interface SystemApproval {
    /** Show the approval dialog before running. */
    needed: boolean;
    /** Assisted mode may skip the dialog. Allow all skips every system dialog in the agent loop. */
    autoApprovable: boolean;
    risk: 'medium' | 'high' | 'critical';
}

export function systemToolApproval(name: string, args: Record<string, unknown>): SystemApproval {
    if (name === 'notify_user' || name === 'ask_user') {
        return { needed: false, autoApprovable: true, risk: 'medium' };
    }
    if (name === 'run_elevated') {
        return { needed: true, autoApprovable: false, risk: 'critical' };
    }
    const action = String(args.action ?? '');
    if (READ_ACTIONS[name]?.has(action)) {
        return { needed: false, autoApprovable: true, risk: 'medium' };
    }
    if (ADMIN_TOOLS.has(name)) {
        return { needed: true, autoApprovable: false, risk: 'high' };
    }
    // process kill/priority and clipboard read/write (the clipboard can hold secrets).
    return { needed: true, autoApprovable: true, risk: name === 'process' ? 'high' : 'medium' };
}

export function describeSystemCall(name: string, args: Record<string, unknown>): string {
    const action = str(args.action);
    switch (name) {
        case 'process':
            return action === 'kill'
                ? `Kill process ${str(args.pid) || str(args.name)}`
                : `Set priority of ${str(args.pid)} to ${str(args.priority)}`;
        case 'clipboard':
            return action === 'write' ? 'Replace the clipboard text' : 'Read the clipboard text';
        case 'registry':
            return `Registry ${action} ${str(args.path)}${args.name !== undefined ? ` [${str(args.name)}]` : ''}`;
        case 'service':
            return `Service ${action} ${str(args.name)}`;
        case 'scheduled_task':
            return `Scheduled task ${action} ${str(args.path) || '\\'}${str(args.name)}`;
        case 'package':
            return `winget ${action} ${str(args.id)}`;
        case 'windows_account':
            return `Account ${action} ${str(args.user)}${args.group ? ` (group ${str(args.group)})` : ''}`;
        case 'run_elevated':
            return `Run as Administrator (UAC): ${str(args.command)}`;
        default:
            return `Execute ${name}`;
    }
}

export type Built = { script: string; timeoutMs?: number } | { error: string };

function str(v: unknown): string {
    if (v === undefined || v === null) return '';
    if (typeof v === 'object') return JSON.stringify(v);
    return String(v as string | number | boolean).trim();
}

function intArg(v: unknown): number | undefined {
    if (v === undefined || v === null || v === '') return undefined;
    const n = Number(v);
    return Number.isInteger(n) ? n : undefined;
}

function clampInt(v: unknown, def: number, min: number, max: number): number {
    const n = intArg(v);
    if (n === undefined) return def;
    return Math.max(min, Math.min(max, n));
}

function badAction(tool: string, action: string): { error: string } {
    return {
        error: `Error: unknown ${tool} action "${action}". Use one of: ${(ACTIONS_BY_TOOL[tool] ?? []).join(', ')}.`,
    };
}

/** Wildcard text for PowerShell -like; escapes the wildcard metacharacters. */
function likeText(v: string): string {
    return v.replace(/[[\]`*?]/g, ch => `\`${ch}`);
}

// ---------------------------------------------------------------- process

/** Killing these takes down the session or the OS. */
export const PROTECTED_PROCESS_NAMES = [
    'system',
    'idle',
    'registry',
    'smss',
    'csrss',
    'wininit',
    'winlogon',
    'services',
    'lsass',
    'lsaiso',
    'svchost',
    'dwm',
    'fontdrvhost',
    'memory compression',
    'secure system',
    'sihost',
] as const;

export const PROCESS_PRIORITIES = ['Idle', 'BelowNormal', 'Normal', 'AboveNormal', 'High'] as const;

const PROCESS_NAME_RE = /^[\w.\- ]{1,128}$/;

export function buildProcessScript(args: Record<string, unknown>, hostPids: number[]): Built {
    const action = str(args.action);
    const protectedList = psArray([...PROTECTED_PROCESS_NAMES]);
    const hosts = `@(${hostPids.filter(p => Number.isInteger(p) && p > 0).join(',')})`;
    const guard = `
$protected = ${protectedList}
$hostPids = ${hosts}
function Assert-CfKillable($p) {
  if ($protected -contains $p.ProcessName.ToLowerInvariant()) { throw ("Refused: " + $p.ProcessName + " (" + $p.Id + ") is a protected system process.") }
  if ($hostPids -contains $p.Id) { throw ("Refused: " + $p.ProcessName + " (" + $p.Id + ") is the CodeForge host.") }
}
`;
    switch (action) {
        case 'list': {
            const name = str(args.name).replace(/\.exe$/i, '');
            if (name && !PROCESS_NAME_RE.test(name)) return { error: 'Error: name has unsupported characters' };
            const limit = clampInt(args.limit, 40, 1, 200);
            const sortProp = str(args.sort) === 'cpu' ? 'CPU' : 'WorkingSet64';
            const filter = name ? `| Where-Object { $_.ProcessName -like ${psQuote(`*${likeText(name)}*`)} }` : '';
            return {
                script: `
$all = @(Get-Process ${filter})
$rows = $all | Sort-Object -Property ${sortProp} -Descending | Select-Object -First ${limit} | ForEach-Object {
  $prio = $null; try { $prio = [string]$_.PriorityClass } catch {}
  $cpu = $null; try { $cpu = [math]::Round([double]$_.CPU, 1) } catch {}
  [pscustomobject]@{ pid = $_.Id; name = $_.ProcessName; cpuSeconds = $cpu; memoryMB = [math]::Round($_.WorkingSet64 / 1MB, 1); priority = $prio; window = $_.MainWindowTitle }
}
[pscustomobject]@{ total = $all.Count; rows = @($rows) } | ConvertTo-Json -Compress -Depth 4
`,
            };
        }
        case 'kill': {
            const pid = intArg(args.pid);
            const name = str(args.name).replace(/\.exe$/i, '');
            if (pid === undefined && !name) return { error: 'Error: kill needs pid or name' };
            if (name && !PROCESS_NAME_RE.test(name)) return { error: 'Error: name has unsupported characters' };
            if (pid !== undefined && pid <= 4) return { error: `Error: Refused: pid ${pid} is a system process.` };
            const all = args.all === true;
            const select =
                pid !== undefined
                    ? `$targets = @(Get-Process -Id ${pid} -ErrorAction SilentlyContinue)`
                    : `$targets = @(Get-Process -Name ${psQuote(name)} -ErrorAction SilentlyContinue)`;
            return {
                script: `${guard}
${select}
if ($targets.Count -eq 0) { throw ${psQuote(`No running process matches ${pid ?? name}.`)} }
if ($targets.Count -gt 1 -and -not ${all ? '$true' : '$false'}) {
  throw ("Refused: " + $targets.Count + " processes match (" + (($targets | ForEach-Object { $_.Id }) -join ', ') + "). Pass a pid, or all: true to stop every match.")
}
foreach ($t in $targets) { Assert-CfKillable $t }
$targets | Stop-Process -Force
Start-Sleep -Milliseconds 600
$alive = @($targets | Where-Object { Get-Process -Id $_.Id -ErrorAction SilentlyContinue })
$aliveIds = @($alive | ForEach-Object { $_.Id })
[pscustomobject]@{
  stopped = @($targets | Where-Object { $aliveIds -notcontains $_.Id } | ForEach-Object { $_.ProcessName + " (" + $_.Id + ")" })
  stillRunning = @($alive | ForEach-Object { $_.ProcessName + " (" + $_.Id + ")" })
} | ConvertTo-Json -Compress
`,
            };
        }
        case 'set_priority': {
            const pid = intArg(args.pid);
            if (pid === undefined) return { error: 'Error: set_priority needs pid' };
            const want = PROCESS_PRIORITIES.find(p => p.toLowerCase() === str(args.priority).toLowerCase());
            if (!want) {
                return {
                    error: `Error: priority must be one of ${PROCESS_PRIORITIES.join(', ')} (RealTime is not allowed).`,
                };
            }
            return {
                script: `${guard}
$p = Get-Process -Id ${pid}
Assert-CfKillable $p
$p.PriorityClass = ${psQuote(want)}
$p.Refresh()
[pscustomobject]@{ pid = $p.Id; name = $p.ProcessName; priority = [string]$p.PriorityClass } | ConvertTo-Json -Compress
`,
            };
        }
        default:
            return badAction('process', action);
    }
}

// ---------------------------------------------------------------- system_monitor

export const EVENT_LEVELS: Record<string, number> = {
    critical: 1,
    error: 2,
    warning: 3,
    information: 4,
};

const LOG_NAME_RE = /^[\w\- /.]{1,200}$/;

export function buildMonitorScript(args: Record<string, unknown>): Built {
    const action = str(args.action) || 'snapshot';
    if (action === 'snapshot') {
        const samples = clampInt(args.samples, 1, 1, 10);
        const interval = clampInt(args.interval_ms, 1000, 250, 10_000);
        return {
            timeoutMs: 30_000 + samples * interval,
            script: `
$series = @()
for ($i = 0; $i -lt ${samples}; $i++) {
  if ($i -gt 0) { Start-Sleep -Milliseconds ${interval} }
  $cpu = (Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average
  $os = Get-CimInstance Win32_OperatingSystem
  $series += [pscustomobject]@{ time = (Get-Date).ToString('HH:mm:ss'); cpuPercent = [math]::Round([double]$cpu, 1); memFreeMB = [math]::Round($os.FreePhysicalMemory / 1KB, 0) }
}
$os = Get-CimInstance Win32_OperatingSystem
$disks = @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | ForEach-Object {
  [pscustomobject]@{ drive = $_.DeviceID; sizeGB = [math]::Round($_.Size / 1GB, 1); freeGB = [math]::Round($_.FreeSpace / 1GB, 1) }
})
[pscustomobject]@{
  os = $os.Caption
  cores = [Environment]::ProcessorCount
  memTotalMB = [math]::Round($os.TotalVisibleMemorySize / 1KB, 0)
  uptimeHours = [math]::Round(((Get-Date) - $os.LastBootUpTime).TotalHours, 1)
  samples = @($series)
  disks = $disks
} | ConvertTo-Json -Compress -Depth 4
`,
        };
    }
    if (action === 'event_log') {
        const log = str(args.log) || 'System';
        if (!LOG_NAME_RE.test(log)) return { error: 'Error: log has unsupported characters' };
        const levelNames = Array.isArray(args.level)
            ? args.level.map(l => str(l).toLowerCase())
            : str(args.level)
              ? str(args.level)
                    .toLowerCase()
                    .split(/[,\s]+/)
              : [];
        const levels: number[] = [];
        for (const l of levelNames) {
            if (!l) continue;
            const n = EVENT_LEVELS[l];
            if (!n) return { error: `Error: level must be one of ${Object.keys(EVENT_LEVELS).join(', ')}` };
            levels.push(n);
        }
        const max = clampInt(args.max, 20, 1, 200);
        const since = intArg(args.since_minutes);
        const provider = str(args.provider);
        if (provider && !LOG_NAME_RE.test(provider)) return { error: 'Error: provider has unsupported characters' };
        const lines = [`$filter = @{ LogName = ${psQuote(log)} }`];
        if (levels.length) lines.push(`$filter.Level = @(${levels.join(',')})`);
        if (since !== undefined && since > 0) lines.push(`$filter.StartTime = (Get-Date).AddMinutes(-${since})`);
        if (provider) lines.push(`$filter.ProviderName = ${psQuote(provider)}`);
        return {
            timeoutMs: 60_000,
            script: `
${lines.join('\n')}
try { $ev = @(Get-WinEvent -FilterHashtable $filter -MaxEvents ${max}) }
catch { if ($_.FullyQualifiedErrorId -like 'NoMatchingEventsFound*') { '{"events":[]}'; return }; throw }
$rows = $ev | ForEach-Object {
  $m = [string]$_.Message
  if ($m.Length -gt 500) { $m = $m.Substring(0, 500) + '...' }
  [pscustomobject]@{ time = $_.TimeCreated.ToString('s'); id = $_.Id; level = $_.LevelDisplayName; provider = $_.ProviderName; message = ($m -replace '\\s+', ' ') }
}
[pscustomobject]@{ events = @($rows) } | ConvertTo-Json -Compress -Depth 4
`,
        };
    }
    return badAction('system_monitor', action);
}

// ---------------------------------------------------------------- registry

const HIVES: Record<string, string> = {
    HKLM: 'HKEY_LOCAL_MACHINE',
    HKEY_LOCAL_MACHINE: 'HKEY_LOCAL_MACHINE',
    HKCU: 'HKEY_CURRENT_USER',
    HKEY_CURRENT_USER: 'HKEY_CURRENT_USER',
    HKCR: 'HKEY_CLASSES_ROOT',
    HKEY_CLASSES_ROOT: 'HKEY_CLASSES_ROOT',
    HKU: 'HKEY_USERS',
    HKEY_USERS: 'HKEY_USERS',
    HKCC: 'HKEY_CURRENT_CONFIG',
    HKEY_CURRENT_CONFIG: 'HKEY_CURRENT_CONFIG',
};

const HIVE_SHORT: Record<string, string> = {
    HKEY_LOCAL_MACHINE: 'HKLM',
    HKEY_CURRENT_USER: 'HKCU',
    HKEY_CLASSES_ROOT: 'HKCR',
    HKEY_USERS: 'HKU',
    HKEY_CURRENT_CONFIG: 'HKCC',
};

const HIVE_DOTNET: Record<string, string> = {
    HKEY_LOCAL_MACHINE: 'LocalMachine',
    HKEY_CURRENT_USER: 'CurrentUser',
    HKEY_CLASSES_ROOT: 'ClassesRoot',
    HKEY_USERS: 'Users',
    HKEY_CURRENT_CONFIG: 'CurrentConfig',
};

export interface RegistryPath {
    hive: string;
    subkey: string;
    display: string;
}

export function normalizeRegistryPath(raw: string): RegistryPath | { error: string } {
    let p = str(raw)
        .replace(/\//g, '\\')
        .replace(/^Registry::/i, '');
    p = p.replace(/\\{2,}/g, '\\').replace(/\\+$/, '');
    const m = /^([A-Za-z_]+):?(?:\\(.*))?$/.exec(p);
    const hive = m ? HIVES[m[1].toUpperCase()] : undefined;
    if (!m || !hive) {
        return { error: 'Error: path must start with HKLM, HKCU, HKCR, HKU or HKCC (e.g. HKCU\\Software\\MyApp)' };
    }
    const subkey = (m[2] ?? '').trim();
    if (/[\p{Cc}]/u.test(subkey)) return { error: 'Error: path has control characters' };
    return { hive, subkey, display: subkey ? `${HIVE_SHORT[hive]}\\${subkey}` : HIVE_SHORT[hive] };
}

/** delete_key refuses these keys and every ancestor of them. */
const PROTECTED_KEYS = [
    'HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft',
    'HKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432Node\\Microsoft',
    'HKEY_LOCAL_MACHINE\\SOFTWARE\\Classes',
    'HKEY_LOCAL_MACHINE\\SOFTWARE\\Policies',
    'HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet',
    'HKEY_LOCAL_MACHINE\\SYSTEM\\ControlSet001',
    'HKEY_LOCAL_MACHINE\\SYSTEM\\Setup',
    'HKEY_CURRENT_USER\\Software\\Microsoft',
    'HKEY_CURRENT_USER\\Software\\Classes',
    'HKEY_CURRENT_USER\\Software\\Policies',
];

export function registryDeleteKeyRefusal(p: RegistryPath): string | null {
    const segments = p.subkey ? p.subkey.split('\\').filter(Boolean) : [];
    if (segments.length < 2) {
        return `Refused: ${p.display} is a hive root or top-level key.`;
    }
    const full = `${p.hive}\\${p.subkey}`.toLowerCase();
    for (const k of PROTECTED_KEYS) {
        const lk = k.toLowerCase();
        if (lk === full || lk.startsWith(`${full}\\`)) {
            return `Refused: ${p.display} is a protected system key.`;
        }
    }
    return null;
}

export const REGISTRY_TYPES = ['String', 'ExpandString', 'DWord', 'QWord', 'MultiString', 'Binary'] as const;

/** PowerShell expression for a registry value of the given kind. */
export function registryValueLiteral(type: string, value: unknown): string | { error: string } {
    switch (type) {
        case 'String':
        case 'ExpandString':
            if (value === undefined || value === null) return { error: 'Error: value is required' };
            return psQuote(String(value));
        case 'DWord': {
            const n = Number(value);
            if (!Number.isInteger(n) || n < -2147483648 || n > 4294967295) {
                return { error: 'Error: DWord value must be an integer in 0..4294967295' };
            }
            return `([int]${n > 2147483647 ? n - 4294967296 : n})`;
        }
        case 'QWord': {
            const s = String(value ?? '').trim();
            if (!/^-?\d{1,20}$/.test(s)) return { error: 'Error: QWord value must be an integer' };
            return `([long]${psQuote(s)})`;
        }
        case 'MultiString': {
            const items = Array.isArray(value) ? value.map(v => String(v)) : String(value ?? '').split(/\r?\n/);
            return `([string[]]${psArray(items)})`;
        }
        case 'Binary': {
            const bytes = Array.isArray(value)
                ? value.map(v => Number(v))
                : (
                      String(value ?? '')
                          .replace(/0x/gi, '')
                          .match(/[0-9a-f]{2}/gi) ?? []
                  ).map(h => parseInt(h, 16));
            if (!bytes.length || bytes.some(b => !Number.isInteger(b) || b < 0 || b > 255)) {
                return { error: 'Error: Binary value must be hex ("01 ab ff") or an array of bytes' };
            }
            return `([byte[]](${bytes.join(',')}))`;
        }
        default:
            return { error: `Error: type must be one of ${REGISTRY_TYPES.join(', ')}` };
    }
}

const REGISTRY_HELPERS = `
function Get-CfBase([string]$name) { return [Microsoft.Win32.Registry]::$name }
function ConvertTo-CfValue($v) {
  if ($v -is [byte[]]) { return (($v | ForEach-Object { $_.ToString('x2') }) -join ' ') }
  if ($v -is [string] -and $v.Length -gt 2000) { return $v.Substring(0, 2000) + '...' }
  return $v
}
`;

export function buildRegistryScript(args: Record<string, unknown>): Built {
    const action = str(args.action);
    if (!(REGISTRY_ACTIONS as readonly string[]).includes(action)) return badAction('registry', action);
    const parsed = normalizeRegistryPath(str(args.path));
    if ('error' in parsed) return parsed;
    const base = `$base = Get-CfBase ${psQuote(HIVE_DOTNET[parsed.hive])}`;
    const sub = psQuote(parsed.subkey);
    const display = psQuote(parsed.display);
    const rawName = args.name === undefined || args.name === null ? undefined : String(args.name);
    const valueName = rawName === '(default)' ? '' : rawName;
    const openRead = `$k = if (${sub}) { $base.OpenSubKey(${sub}, $false) } else { $base }
if ($null -eq $k) { throw ("Key not found: " + ${display}) }`;
    switch (action) {
        case 'read': {
            if (valueName === undefined) return { error: 'Error: read needs name (use list to see all values)' };
            return {
                script: `${REGISTRY_HELPERS}${base}
${openRead}
if ($k.GetValueNames() -notcontains ${psQuote(valueName)}) { throw ("Value not found: " + ${psQuote(rawName ?? '')} + " in " + ${display}) }
[pscustomobject]@{ key = ${display}; name = ${psQuote(rawName ?? '')}; kind = [string]$k.GetValueKind(${psQuote(valueName)}); value = (ConvertTo-CfValue $k.GetValue(${psQuote(valueName)}, $null, 'DoNotExpandEnvironmentNames')) } | ConvertTo-Json -Compress -Depth 3
`,
            };
        }
        case 'list':
            return {
                script: `${REGISTRY_HELPERS}${base}
${openRead}
$subkeys = @($k.GetSubKeyNames() | Select-Object -First 200)
$values = @($k.GetValueNames() | Select-Object -First 200 | ForEach-Object {
  [pscustomobject]@{ name = $(if ($_ -eq '') { '(default)' } else { $_ }); kind = [string]$k.GetValueKind($_); value = (ConvertTo-CfValue $k.GetValue($_, $null, 'DoNotExpandEnvironmentNames')) }
})
[pscustomobject]@{ key = ${display}; subkeyCount = $k.SubKeyCount; subkeys = $subkeys; values = $values } | ConvertTo-Json -Compress -Depth 4
`,
            };
        case 'write': {
            if (valueName === undefined)
                return { error: 'Error: write needs name ("(default)" for the default value)' };
            if (!parsed.subkey) return { error: 'Error: write needs a key below the hive root' };
            const type = REGISTRY_TYPES.find(t => t.toLowerCase() === str(args.type || 'String').toLowerCase());
            if (!type) return { error: `Error: type must be one of ${REGISTRY_TYPES.join(', ')}` };
            const literal = registryValueLiteral(type, args.value);
            if (typeof literal !== 'string') return literal;
            return {
                script: `${REGISTRY_HELPERS}${base}
$k = $base.CreateSubKey(${sub})
if ($null -eq $k) { throw ("Cannot open or create " + ${display}) }
$k.SetValue(${psQuote(valueName)}, ${literal}, [Microsoft.Win32.RegistryValueKind]::${type})
$k.Flush()
$chk = $base.OpenSubKey(${sub}, $false)
[pscustomobject]@{ key = ${display}; name = ${psQuote(rawName ?? '')}; kind = [string]$chk.GetValueKind(${psQuote(valueName)}); value = (ConvertTo-CfValue $chk.GetValue(${psQuote(valueName)}, $null, 'DoNotExpandEnvironmentNames')) } | ConvertTo-Json -Compress -Depth 3
`,
            };
        }
        case 'create_key':
            if (!parsed.subkey) return { error: 'Error: create_key needs a key below the hive root' };
            return {
                script: `${REGISTRY_HELPERS}${base}
$existed = $null -ne $base.OpenSubKey(${sub}, $false)
$k = $base.CreateSubKey(${sub})
if ($null -eq $k) { throw ("Cannot create " + ${display}) }
[pscustomobject]@{ key = ${display}; existed = $existed; exists = ($null -ne $base.OpenSubKey(${sub}, $false)) } | ConvertTo-Json -Compress
`,
            };
        case 'delete_value': {
            if (valueName === undefined) return { error: 'Error: delete_value needs name' };
            return {
                script: `${REGISTRY_HELPERS}${base}
$k = $base.OpenSubKey(${sub}, $true)
if ($null -eq $k) { throw ("Key not found: " + ${display}) }
if ($k.GetValueNames() -notcontains ${psQuote(valueName)}) { throw ("Value not found: " + ${psQuote(rawName ?? '')}) }
$k.DeleteValue(${psQuote(valueName)}, $true)
$gone = ($base.OpenSubKey(${sub}, $false).GetValueNames() -notcontains ${psQuote(valueName)})
[pscustomobject]@{ key = ${display}; name = ${psQuote(rawName ?? '')}; deleted = $gone } | ConvertTo-Json -Compress
`,
            };
        }
        case 'delete_key': {
            const refusal = registryDeleteKeyRefusal(parsed);
            if (refusal) return { error: `Error: ${refusal}` };
            return {
                script: `${REGISTRY_HELPERS}${base}
if ($null -eq $base.OpenSubKey(${sub}, $false)) { throw ("Key not found: " + ${display}) }
$base.DeleteSubKeyTree(${sub}, $true)
[pscustomobject]@{ key = ${display}; deleted = ($null -eq $base.OpenSubKey(${sub}, $false)) } | ConvertTo-Json -Compress
`,
            };
        }
        default:
            return badAction('registry', action);
    }
}

// ---------------------------------------------------------------- service

const SERVICE_NAME_RE = /^[\w.\-$@ ]{1,256}$/;

/** Stopping or disabling these breaks the session. */
export const PROTECTED_SERVICES = [
    'rpcss',
    'rpceptmapper',
    'dcomlaunch',
    'lsm',
    'samss',
    'brokerinfrastructure',
    'power',
    'plugplay',
    'coremessagingregistrar',
    'systemeventsbroker',
    'gpsvc',
    'profsvc',
    'winmgmt',
    'eventlog',
] as const;

export const STARTUP_TYPES = ['Automatic', 'Manual', 'Disabled'] as const;

export function buildServiceScript(args: Record<string, unknown>): Built {
    const action = str(args.action);
    const name = str(args.name);
    const needsName = action !== 'list';
    if (needsName && !(SERVICE_ACTIONS as readonly string[]).includes(action)) return badAction('service', action);
    if (needsName && !name) return { error: `Error: ${action} needs name` };
    if (name && !SERVICE_NAME_RE.test(name)) return { error: 'Error: service name has unsupported characters' };
    const q = psQuote(name);
    const destructive =
        action === 'stop' ||
        action === 'restart' ||
        (action === 'set_startup' && /^disabled$/i.test(str(args.startup_type)));
    if (destructive && (PROTECTED_SERVICES as readonly string[]).includes(name.toLowerCase())) {
        return { error: `Error: Refused: ${name} is a core Windows service.` };
    }
    const report = `$s.Refresh()
[pscustomobject]@{ name = $s.Name; display = $s.DisplayName; status = [string]$s.Status; startType = [string]$s.StartType } | ConvertTo-Json -Compress`;
    const force = args.force === true ? ' -Force' : '';
    switch (action) {
        case 'list': {
            const filter = str(args.filter);
            const limit = clampInt(args.limit, 80, 1, 400);
            const where = filter
                ? `| Where-Object { $_.Name -like ${psQuote(`*${likeText(filter)}*`)} -or $_.DisplayName -like ${psQuote(`*${likeText(filter)}*`)} }`
                : '';
            const status = str(args.status).toLowerCase();
            const statusWhere =
                status === 'running' || status === 'stopped'
                    ? `| Where-Object { [string]$_.Status -eq ${psQuote(status === 'running' ? 'Running' : 'Stopped')} }`
                    : '';
            return {
                script: `
$all = @(Get-Service ${where} ${statusWhere})
$rows = $all | Sort-Object Name | Select-Object -First ${limit} | ForEach-Object { [pscustomobject]@{ name = $_.Name; display = $_.DisplayName; status = [string]$_.Status; startType = [string]$_.StartType } }
[pscustomobject]@{ total = $all.Count; rows = @($rows) } | ConvertTo-Json -Compress -Depth 4
`,
            };
        }
        case 'status':
            return {
                script: `
$s = Get-Service -Name ${q}
$w = Get-CimInstance Win32_Service -Filter ${psQuote(`Name='${name}'`)}
[pscustomobject]@{
  name = $s.Name; display = $s.DisplayName; status = [string]$s.Status; startType = [string]$s.StartType
  pid = $w.ProcessId; account = $w.StartName; path = $w.PathName
  dependsOn = @($s.ServicesDependedOn | ForEach-Object { $_.Name })
  dependents = @($s.DependentServices | ForEach-Object { $_.Name })
} | ConvertTo-Json -Compress -Depth 3
`,
            };
        case 'start':
            return {
                timeoutMs: 60_000,
                script: `
$s = Get-Service -Name ${q}
if ([string]$s.Status -ne 'Running') { Start-Service -Name ${q}; $s.WaitForStatus('Running', [TimeSpan]::FromSeconds(30)) }
${report}
`,
            };
        case 'stop':
            return {
                timeoutMs: 60_000,
                script: `
$s = Get-Service -Name ${q}
if ([string]$s.Status -ne 'Stopped') { Stop-Service -Name ${q}${force}; $s.WaitForStatus('Stopped', [TimeSpan]::FromSeconds(30)) }
${report}
`,
            };
        case 'restart':
            return {
                timeoutMs: 90_000,
                script: `
$s = Get-Service -Name ${q}
Restart-Service -Name ${q}${force}
$s.WaitForStatus('Running', [TimeSpan]::FromSeconds(30))
${report}
`,
            };
        case 'set_startup': {
            const type = STARTUP_TYPES.find(t => t.toLowerCase() === str(args.startup_type).toLowerCase());
            if (!type) return { error: `Error: startup_type must be one of ${STARTUP_TYPES.join(', ')}` };
            return {
                script: `
Set-Service -Name ${q} -StartupType ${type}
$s = Get-Service -Name ${q}
if ([string]$s.StartType -ne ${psQuote(type)}) { throw ("Startup type is still " + $s.StartType) }
${report}
`,
            };
        }
        default:
            return badAction('service', action);
    }
}

// ---------------------------------------------------------------- scheduled_task

const TASK_NAME_RE = /^[^\\/:*?"<>|\p{Cc}]{1,200}$/u;
export const TASK_TRIGGERS = ['once', 'daily', 'weekly', 'logon', 'startup'] as const;
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const AT_RE = /^(?:\d{4}-\d{2}-\d{2}[T ])?\d{1,2}:\d{2}(?::\d{2})?$/;

export function normalizeTaskFolder(raw: unknown): string | { error: string } {
    let p = str(raw).replace(/\//g, '\\') || '\\';
    if (!p.startsWith('\\')) p = `\\${p}`;
    if (!p.endsWith('\\')) p = `${p}\\`;
    if (/[:*?"<>|\p{Cc}]/u.test(p) || /\\{2,}/.test(p))
        return { error: 'Error: path must be a task folder like \\MyTasks\\' };
    return p;
}

export function buildScheduledTaskScript(args: Record<string, unknown>): Built {
    const action = str(args.action);
    if (!(TASK_ACTIONS as readonly string[]).includes(action)) return badAction('scheduled_task', action);
    const folder = normalizeTaskFolder(args.path);
    if (typeof folder !== 'string') return folder;
    const name = str(args.name);
    if (action !== 'list') {
        if (!name) return { error: `Error: ${action} needs name` };
        if (!TASK_NAME_RE.test(name)) return { error: 'Error: task name has unsupported characters' };
    }
    const writes = action !== 'list' && action !== 'get';
    if (writes && /^\\microsoft\\/i.test(folder)) {
        return { error: 'Error: Refused: tasks under \\Microsoft\\ belong to Windows.' };
    }
    const n = psQuote(name);
    const f = psQuote(folder);
    const getTask = `$t = Get-ScheduledTask -TaskName ${n} -TaskPath ${f} -ErrorAction SilentlyContinue
if ($null -eq $t) { throw ("Task not found: " + ${psQuote(folder + name)}) }`;
    const describe = `$t = Get-ScheduledTask -TaskName ${n} -TaskPath ${f}
$i = $t | Get-ScheduledTaskInfo
[pscustomobject]@{
  name = $t.TaskName; path = $t.TaskPath; state = [string]$t.State
  lastRun = $(if ($i.LastRunTime) { $i.LastRunTime.ToString('s') } else { $null }); lastResult = $i.LastTaskResult
  nextRun = $(if ($i.NextRunTime) { $i.NextRunTime.ToString('s') } else { $null })
  actions = @($t.Actions | ForEach-Object { ($_.Execute + ' ' + $_.Arguments).Trim() })
  triggers = @($t.Triggers | ForEach-Object { $_.CimClass.CimClassName + $(if ($_.StartBoundary) { ' ' + $_.StartBoundary } else { '' }) })
  runLevel = [string]$t.Principal.RunLevel; user = $t.Principal.UserId
} | ConvertTo-Json -Compress -Depth 3`;
    switch (action) {
        case 'list': {
            const filter = str(args.filter);
            const includeMs = args.include_microsoft === true || /^\\microsoft\\/i.test(folder);
            const limit = clampInt(args.limit, 100, 1, 500);
            return {
                timeoutMs: 60_000,
                script: `
$all = @(Get-ScheduledTask | Where-Object { $_.TaskPath -like ${psQuote(`${likeText(folder)}*`)} ${includeMs ? '' : `-and $_.TaskPath -notlike '\\Microsoft\\*'`} ${filter ? `-and $_.TaskName -like ${psQuote(`*${likeText(filter)}*`)}` : ''} })
$rows = $all | Select-Object -First ${limit} | ForEach-Object { [pscustomobject]@{ name = $_.TaskName; path = $_.TaskPath; state = [string]$_.State } }
[pscustomobject]@{ total = $all.Count; rows = @($rows) } | ConvertTo-Json -Compress -Depth 4
`,
            };
        }
        case 'get':
            return { script: `${getTask}\n${describe}\n` };
        case 'create': {
            const command = str(args.command);
            if (!command) return { error: 'Error: create needs command (the program to run)' };
            const trigger = str(args.trigger).toLowerCase();
            if (!(TASK_TRIGGERS as readonly string[]).includes(trigger)) {
                return { error: `Error: trigger must be one of ${TASK_TRIGGERS.join(', ')}` };
            }
            const at = str(args.at);
            const needsAt = trigger === 'once' || trigger === 'daily' || trigger === 'weekly';
            if (needsAt && !AT_RE.test(at)) {
                return { error: 'Error: at must be "HH:mm" or "YYYY-MM-DDTHH:mm" for once/daily/weekly triggers' };
            }
            const atExpr = `([datetime]::Parse(${psQuote(at.replace(' ', 'T'))}, [Globalization.CultureInfo]::InvariantCulture))`;
            let triggerExpr: string;
            switch (trigger) {
                case 'once':
                    triggerExpr = `New-ScheduledTaskTrigger -Once -At ${atExpr}`;
                    break;
                case 'daily':
                    triggerExpr = `New-ScheduledTaskTrigger -Daily -At ${atExpr}`;
                    break;
                case 'weekly': {
                    const raw = Array.isArray(args.days_of_week)
                        ? args.days_of_week.map(d => str(d))
                        : str(args.days_of_week)
                              .split(/[,\s]+/)
                              .filter(Boolean);
                    const days = raw.map(d =>
                        WEEKDAYS.find(w => w.toLowerCase().startsWith(d.toLowerCase().slice(0, 3)))
                    );
                    if (!days.length || days.some(d => !d)) {
                        return { error: 'Error: weekly needs days_of_week (e.g. ["Monday","Friday"])' };
                    }
                    triggerExpr = `New-ScheduledTaskTrigger -Weekly -DaysOfWeek ${(days as string[]).join(',')} -At ${atExpr}`;
                    break;
                }
                case 'logon':
                    triggerExpr = 'New-ScheduledTaskTrigger -AtLogOn';
                    break;
                default:
                    triggerExpr = 'New-ScheduledTaskTrigger -AtStartup';
            }
            const argParts = [`-Execute ${psQuote(command)}`];
            if (str(args.arguments)) argParts.push(`-Argument ${psQuote(str(args.arguments))}`);
            if (str(args.working_directory)) argParts.push(`-WorkingDirectory ${psQuote(str(args.working_directory))}`);
            const highest = str(args.run_level).toLowerCase() === 'highest';
            const replace = args.replace === true;
            const description = str(args.description);
            return {
                timeoutMs: 60_000,
                script: `
$existing = Get-ScheduledTask -TaskName ${n} -TaskPath ${f} -ErrorAction SilentlyContinue
if ($existing -and -not ${replace ? '$true' : '$false'}) { throw ("Task already exists: " + ${psQuote(folder + name)} + ". Pass replace: true to overwrite it.") }
$action = New-ScheduledTaskAction ${argParts.join(' ')}
$trigger = ${triggerExpr}
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable
Register-ScheduledTask -TaskName ${n} -TaskPath ${f} -Action $action -Trigger $trigger -Settings $settings${highest ? ' -RunLevel Highest' : ''}${description ? ` -Description ${psQuote(description)}` : ''} -Force | Out-Null
${describe}
`,
            };
        }
        case 'delete':
            return {
                script: `${getTask}
Unregister-ScheduledTask -TaskName ${n} -TaskPath ${f} -Confirm:$false
$left = Get-ScheduledTask -TaskName ${n} -TaskPath ${f} -ErrorAction SilentlyContinue
[pscustomobject]@{ task = ${psQuote(folder + name)}; deleted = ($null -eq $left) } | ConvertTo-Json -Compress
`,
            };
        case 'run':
            return {
                script: `${getTask}
Start-ScheduledTask -TaskName ${n} -TaskPath ${f}
Start-Sleep -Seconds 2
${describe}
`,
            };
        case 'enable':
        case 'disable': {
            const cmdlet = action === 'enable' ? 'Enable-ScheduledTask' : 'Disable-ScheduledTask';
            const want = action === 'enable' ? "-ne 'Disabled'" : "-eq 'Disabled'";
            return {
                script: `${getTask}
${cmdlet} -TaskName ${n} -TaskPath ${f} | Out-Null
$t = Get-ScheduledTask -TaskName ${n} -TaskPath ${f}
if (-not ([string]$t.State ${want})) { throw ("Task state is still " + $t.State) }
${describe}
`,
            };
        }
        default:
            return badAction('scheduled_task', action);
    }
}

// ---------------------------------------------------------------- windows_account

const ACCOUNT_NAME_RE = /^[^"/\\[\]:;|=,+*?<>@\p{Cc}]{1,64}$/u;

export function buildAccountScript(args: Record<string, unknown>): Built {
    const action = str(args.action);
    if (!(ACCOUNT_ACTIONS as readonly string[]).includes(action)) return badAction('windows_account', action);
    const user = str(args.user);
    const group = str(args.group);
    const needUser = !['list_users', 'list_groups', 'group_members'].includes(action);
    const needGroup = ['group_members', 'add_to_group', 'remove_from_group'].includes(action);
    if (needUser && !user) return { error: `Error: ${action} needs user` };
    if (needGroup && !group) return { error: `Error: ${action} needs group` };
    if (user && !ACCOUNT_NAME_RE.test(user)) return { error: 'Error: user has unsupported characters' };
    if (group && !ACCOUNT_NAME_RE.test(group)) return { error: 'Error: group has unsupported characters' };
    const u = psQuote(user);
    const g = psQuote(group);
    const userRow = `$x = Get-LocalUser -Name ${u}
[pscustomobject]@{ name = $x.Name; enabled = $x.Enabled; fullName = $x.FullName; description = $x.Description } | ConvertTo-Json -Compress`;
    const notSelf = `if (${u} -ieq $env:USERNAME) { throw "Refused: that is the signed-in user." }`;
    const members = `function Get-CfMembers([string]$grp) {
  try { return @(Get-LocalGroupMember -Group $grp | ForEach-Object { $_.Name }) }
  catch { return @(([ADSI]("WinNT://./" + $grp + ",group")).psbase.Invoke('Members') | ForEach-Object { $_.GetType().InvokeMember('Name', 'GetProperty', $null, $_, $null) }) }
}
function Test-CfMember([string]$grp, [string]$usr) { return @(Get-CfMembers $grp | Where-Object { $_ -ieq $usr -or $_ -like ('*\\' + $usr) }).Count -gt 0 }`;
    switch (action) {
        case 'list_users':
            return {
                script: `@(Get-LocalUser | ForEach-Object { [pscustomobject]@{ name = $_.Name; enabled = $_.Enabled; fullName = $_.FullName; lastLogon = $(if ($_.LastLogon) { $_.LastLogon.ToString('s') } else { $null }) } }) | ConvertTo-Json -Compress -Depth 3\n`,
            };
        case 'list_groups':
            return {
                script: `@(Get-LocalGroup | ForEach-Object { [pscustomobject]@{ name = $_.Name; description = $_.Description } }) | ConvertTo-Json -Compress -Depth 3\n`,
            };
        case 'group_members':
            return {
                script: `${members}\n[pscustomobject]@{ group = ${g}; members = @(Get-CfMembers ${g}) } | ConvertTo-Json -Compress -Depth 3\n`,
            };
        case 'create_user': {
            const parts = [`-Name ${u}`, '-NoPassword'];
            if (str(args.full_name)) parts.push(`-FullName ${psQuote(str(args.full_name))}`);
            if (str(args.description)) parts.push(`-Description ${psQuote(str(args.description))}`);
            return {
                script: `if (Get-LocalUser -Name ${u} -ErrorAction SilentlyContinue) { throw "User already exists." }
New-LocalUser ${parts.join(' ')} | Out-Null
${userRow}
`,
            };
        }
        case 'delete_user':
            return {
                script: `${notSelf}
$x = Get-LocalUser -Name ${u}
if ($x.SID.Value -like '*-500') { throw "Refused: that is the built-in Administrator account." }
Remove-LocalUser -Name ${u}
[pscustomobject]@{ user = ${u}; deleted = ($null -eq (Get-LocalUser -Name ${u} -ErrorAction SilentlyContinue)) } | ConvertTo-Json -Compress
`,
            };
        case 'enable_user':
            return { script: `Enable-LocalUser -Name ${u}\n${userRow}\n` };
        case 'disable_user':
            return { script: `${notSelf}\nDisable-LocalUser -Name ${u}\n${userRow}\n` };
        case 'add_to_group':
            return {
                script: `${members}
if (-not (Test-CfMember ${g} ${u})) { Add-LocalGroupMember -Group ${g} -Member ${u} }
[pscustomobject]@{ user = ${u}; group = ${g}; member = (Test-CfMember ${g} ${u}) } | ConvertTo-Json -Compress
`,
            };
        case 'remove_from_group':
            return {
                script: `${members}
$grp = Get-LocalGroup -Name ${g}
if ($grp.SID.Value -eq 'S-1-5-32-544' -and ${u} -ieq $env:USERNAME) { throw "Refused: removing the signed-in user from Administrators." }
if (Test-CfMember ${g} ${u}) { Remove-LocalGroupMember -Group ${g} -Member ${u} }
[pscustomobject]@{ user = ${u}; group = ${g}; member = (Test-CfMember ${g} ${u}) } | ConvertTo-Json -Compress
`,
            };
        default:
            return badAction('windows_account', action);
    }
}

// ---------------------------------------------------------------- package (winget)

const PACKAGE_ID_RE = /^[\w.\-+]{1,128}$/;
const PACKAGE_VERSION_RE = /^[\w.\-+]{1,64}$/;
const SOURCE_RE = /^[\w-]{1,32}$/;

export interface WingetCall {
    argv: string[];
    timeoutMs: number;
    /** Package id to check with `winget list` after the call. */
    verify?: { id: string; expectInstalled: boolean };
}

export function buildWingetCall(args: Record<string, unknown>): WingetCall | { error: string } {
    const action = str(args.action);
    if (!(PACKAGE_ACTIONS as readonly string[]).includes(action)) return badAction('package', action);
    const id = str(args.id);
    const query = str(args.query);
    if (id && !PACKAGE_ID_RE.test(id)) return { error: 'Error: id must be a winget package id like Git.Git' };
    const source = str(args.source);
    if (source && !SOURCE_RE.test(source)) return { error: 'Error: source has unsupported characters' };
    const common = ['--accept-source-agreements', '--disable-interactivity'];
    const src = source ? ['--source', source] : [];
    switch (action) {
        case 'search':
            if (!query && !id) return { error: 'Error: search needs query' };
            return { argv: ['search', ...(id ? ['--id', id] : [query]), ...src, ...common], timeoutMs: 120_000 };
        case 'list':
            return {
                argv: ['list', ...(id ? ['--id', id, '--exact'] : query ? ['--query', query] : []), ...src, ...common],
                timeoutMs: 120_000,
            };
        case 'show':
            if (!id) return { error: 'Error: show needs id' };
            return { argv: ['show', '--id', id, '--exact', ...src, ...common], timeoutMs: 120_000 };
        case 'list_upgrades':
            return { argv: ['upgrade', ...src, ...common], timeoutMs: 120_000 };
        case 'install':
        case 'upgrade': {
            if (!id) return { error: `Error: ${action} needs id (search first)` };
            const version = str(args.version);
            if (version && !PACKAGE_VERSION_RE.test(version))
                return { error: 'Error: version has unsupported characters' };
            const scope = str(args.scope).toLowerCase();
            if (scope && scope !== 'user' && scope !== 'machine')
                return { error: 'Error: scope must be user or machine' };
            return {
                argv: [
                    action,
                    '--id',
                    id,
                    '--exact',
                    '--silent',
                    '--accept-package-agreements',
                    ...(version ? ['--version', version] : []),
                    ...(scope ? ['--scope', scope] : []),
                    ...src,
                    ...common,
                ],
                timeoutMs: 20 * 60_000,
                verify: { id, expectInstalled: true },
            };
        }
        case 'uninstall':
            if (!id) return { error: 'Error: uninstall needs id' };
            return {
                argv: ['uninstall', '--id', id, '--exact', '--silent', ...src, ...common],
                timeoutMs: 20 * 60_000,
                verify: { id, expectInstalled: false },
            };
        default:
            return badAction('package', action);
    }
}

/** winget draws spinners and progress bars with \r and block characters. */
export function cleanWingetOutput(text: string): string {
    return text
        .split('\n')
        .map(line => {
            const parts = line.replace(/\r+$/, '').split('\r');
            return parts[parts.length - 1] ?? '';
        })
        .map(l =>
            l
                .replace(/[\u2580-\u259f]+/g, '')
                .replace(/^\s*[-\\|/]\s*$/, '')
                .trimEnd()
        )
        .filter(l => l.trim().length > 0)
        .join('\n')
        .trim();
}

export function wingetListHasId(output: string, id: string): boolean {
    const needle = id.toLowerCase();
    return cleanWingetOutput(output)
        .split('\n')
        .some(line => line.toLowerCase().split(/\s+/).includes(needle));
}

export const PACKAGE_MANAGERS = ['winget', 'choco', 'msi'] as const;

/** `name|version` lines from `choco list --limit-output`. */
export function chocoListHasId(output: string, id: string): boolean {
    const needle = id.toLowerCase();
    return output.split(/\r?\n/).some(line => line.split('|')[0]?.trim().toLowerCase() === needle);
}

export interface PackageVerify {
    exe: string;
    argv: string[];
    timeoutMs: number;
    id: string;
    expectInstalled: boolean;
    detect: 'winget' | 'choco';
}

export interface PackageExec {
    kind: 'exec';
    exe: string;
    argv: string[];
    timeoutMs: number;
    missing: string;
    verify?: PackageVerify;
}

export type PackagePlan = { error: string } | PackageExec | { kind: 'script'; script: string; timeoutMs?: number };

const PRODUCT_CODE_RE = /^\{[0-9A-Fa-f]{8}-([0-9A-Fa-f]{4}-){3}[0-9A-Fa-f]{12}\}$/;
const MSI_PROPERTY_RE = /^[A-Za-z][A-Za-z0-9_]{0,31}=[^\r\n"]*$/;

export function resolveMsiPath(raw: string, workspaceRoot?: string | null): string | { error: string } {
    const target = raw.trim();
    if (!target) return { error: 'Error: path is required (a .msi file)' };
    if (/[\r\n\0]/.test(target)) return { error: 'Error: path has unsupported characters' };
    const full = path.isAbsolute(target)
        ? path.resolve(target)
        : workspaceRoot
          ? path.resolve(workspaceRoot, target)
          : '';
    if (!full) return { error: 'Not run: a relative MSI path needs an open workspace.' };
    if (!full.toLowerCase().endsWith('.msi')) return { error: 'Error: path must be a .msi file' };
    const rel = workspaceRoot ? path.relative(path.resolve(workspaceRoot), full) : '';
    if (workspaceRoot && !path.isAbsolute(target) && (!rel || rel.startsWith('..'))) {
        return { error: 'Error: path must be a file inside the workspace' };
    }
    return full;
}

function msiProperties(args: Record<string, unknown>): string[] | { error: string } {
    const raw = args.properties;
    const items = Array.isArray(raw)
        ? raw.map(v => String(v).trim())
        : str(raw)
          ? str(raw).split(/\s+/)
          : [];
    for (const item of items) {
        if (!MSI_PROPERTY_RE.test(item)) return { error: `Error: MSI property must look like NAME=VALUE, got "${item}"` };
    }
    return items;
}

const MSI_HELPERS = `
function Get-CfProductCode([string]$msi) {
  $wi = New-Object -ComObject WindowsInstaller.Installer
  $db = $wi.OpenDatabase($msi, 0)
  $view = $db.OpenView("SELECT Value FROM Property WHERE Property='ProductCode'")
  $view.Execute()
  $rec = $view.Fetch()
  if ($null -eq $rec) { throw "MSI has no ProductCode" }
  return $rec.StringData(1)
}
function Test-CfProduct([string]$code) {
  foreach ($r in @(
    'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
  )) {
    if (Test-Path -LiteralPath (Join-Path $r $code)) { return $true }
  }
  return $false
}
`;

function buildMsiListScript(args: Record<string, unknown>, missingIsError: boolean): { script: string } {
    const filter = str(args.query) || str(args.id);
    const limit = clampInt(args.limit, 80, 1, 400);
    const where = filter
        ? `$rows = @($rows | Where-Object { $_.name -like ${psQuote(`*${likeText(filter)}*`)} -or $_.productCode -like ${psQuote(`*${likeText(filter)}*`)} })`
        : '';
    const empty = missingIsError
        ? `if (@($rows).Count -eq 0) { throw ${psQuote(`No installed product matches ${filter}.`)} }`
        : '';
    return {
        script: `
$rows = @(foreach ($r in @(
  'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
)) {
  if (-not (Test-Path $r)) { continue }
  Get-ChildItem $r | ForEach-Object {
    $n = $_.GetValue('DisplayName')
    if ($n) { [pscustomobject]@{ name = [string]$n; productCode = $_.PSChildName; version = [string]$_.GetValue('DisplayVersion') } }
  }
})
${where}
${empty}
$shown = @($rows | Select-Object -First ${limit})
[pscustomobject]@{ total = @($rows).Count; rows = $shown } | ConvertTo-Json -Compress -Depth 3
`,
    };
}

function buildMsiChangeScript(args: Record<string, unknown>, uninstall: boolean): PackagePlan {
    const props = msiProperties(args);
    if (!Array.isArray(props)) return props;
    const code = str(args.id);
    const file = str(args.path);
    if (uninstall && code) {
        if (!PRODUCT_CODE_RE.test(code)) return { error: 'Error: id must be a product code like {XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX}' };
    } else if (!file) {
        return { error: uninstall ? 'Error: uninstall needs id (product code) or path (the .msi)' : 'Error: install needs path (a .msi file)' };
    }
    const propLine = props.length ? `$arg += @(${props.map(psQuote).join(',')})` : '';
    const verb = uninstall ? '/x' : '/i';
    const resolve = code && uninstall ? `$code = ${psQuote(code)}` : `$code = Get-CfProductCode ${psQuote(file)}`;
    const target = code && uninstall ? '$code' : `${psQuote(file)}`;
    const exists = file ? `if (-not (Test-Path -LiteralPath ${psQuote(file)})) { throw ${psQuote(`MSI not found: ${file}`)} }` : '';
    return {
        kind: 'script',
        timeoutMs: 20 * 60_000,
        script: `${MSI_HELPERS}
${exists}
${resolve}
$log = Join-Path $env:TEMP ('cf-msi-' + [guid]::NewGuid().ToString() + '.log')
$arg = @(${psQuote(verb)}, ${target}, '/qn', '/norestart', '/l*v', $log)
${propLine}
$p = Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\\msiexec.exe') -ArgumentList $arg -Wait -PassThru
$present = Test-CfProduct $code
$tail = ''
if ((${uninstall ? '$present' : '-not $present'}) -and (Test-Path -LiteralPath $log)) {
  $tail = ((Get-Content -LiteralPath $log -Tail 25) -join ' | ')
  if ($tail.Length -gt 1500) { $tail = $tail.Substring(0, 1500) }
}
[pscustomobject]@{ productCode = $code; installed = $present; exitCode = $p.ExitCode; log = $tail } | ConvertTo-Json -Compress
`,
    };
}

function buildChocoCall(args: Record<string, unknown>): PackagePlan {
    const action = str(args.action);
    if (str(args.scope)) return { error: 'Error: scope is a winget option (user or machine)' };
    const id = str(args.id);
    const query = str(args.query);
    if (id && !PACKAGE_ID_RE.test(id)) return { error: 'Error: id must be a Chocolatey package id' };
    const source = str(args.source);
    if (source && !SOURCE_RE.test(source)) return { error: 'Error: source has unsupported characters' };
    const src = source ? ['--source', source] : [];
    const quiet = ['--limit-output', '--no-progress'];
    const yes = ['-y', '--no-progress'];
    let argv: string[];
    let verify: PackageVerify | undefined;
    switch (action) {
        case 'search':
            if (!query && !id) return { error: 'Error: search needs query' };
            argv = ['search', id || query, ...(id ? ['--exact'] : []), ...src, ...quiet];
            break;
        case 'list':
            argv = ['list', ...(id ? [id, '--exact'] : query ? [query] : []), '--local-only', ...src, ...quiet];
            break;
        case 'show':
            if (!id) return { error: 'Error: show needs id' };
            argv = ['info', id, '--local-only', ...src, ...quiet];
            break;
        case 'list_upgrades':
            argv = ['outdated', ...(id ? [id, '--exact'] : []), ...src, ...quiet];
            break;
        case 'install':
        case 'upgrade': {
            if (!id) return { error: `Error: ${action} needs id (search first)` };
            const version = str(args.version);
            if (version && !PACKAGE_VERSION_RE.test(version)) return { error: 'Error: version has unsupported characters' };
            argv = [action, id, ...(version ? [`--version=${version}`] : []), ...src, ...yes];
            verify = {
                exe: 'choco',
                argv: ['list', id, '--exact', '--local-only', '--limit-output'],
                timeoutMs: 120_000,
                id,
                expectInstalled: true,
                detect: 'choco',
            };
            break;
        }
        case 'uninstall':
            if (!id) return { error: 'Error: uninstall needs id' };
            argv = ['uninstall', id, ...yes];
            verify = {
                exe: 'choco',
                argv: ['list', id, '--exact', '--local-only', '--limit-output'],
                timeoutMs: 120_000,
                id,
                expectInstalled: false,
                detect: 'choco',
            };
            break;
        default:
            return badAction('package', action);
    }
    return {
        kind: 'exec',
        exe: 'choco',
        argv,
        timeoutMs: verify ? 20 * 60_000 : 120_000,
        missing: 'Not run: Chocolatey (choco) is not installed.',
        verify,
    };
}

export function buildPackageCall(args: Record<string, unknown>): PackagePlan {
    const manager = str(args.manager || 'winget').toLowerCase();
    const action = str(args.action);
    if (!(PACKAGE_ACTIONS as readonly string[]).includes(action)) return badAction('package', action);
    if (manager === 'winget') {
        const call = buildWingetCall(args);
        if ('error' in call) return call;
        return {
            kind: 'exec',
            exe: 'winget',
            argv: call.argv,
            timeoutMs: call.timeoutMs,
            missing: 'Not run: winget is not installed (App Installer from the Microsoft Store provides it).',
            verify: call.verify
                ? {
                      exe: 'winget',
                      argv: ['list', '--id', call.verify.id, '--exact', '--accept-source-agreements', '--disable-interactivity'],
                      timeoutMs: 120_000,
                      id: call.verify.id,
                      expectInstalled: call.verify.expectInstalled,
                      detect: 'winget',
                  }
                : undefined,
        };
    }
    if (manager === 'choco') return buildChocoCall(args);
    if (manager === 'msi') {
        if (action === 'list_upgrades') {
            return { error: 'Error: msiexec has no upgrade catalog. Use manager winget or choco.' };
        }
        if (action === 'list') return { kind: 'script', script: buildMsiListScript(args, false).script };
        if (action === 'search' || action === 'show') {
            if (action === 'search' && !str(args.query) && !str(args.id)) return { error: 'Error: search needs query' };
            if (action === 'show' && !str(args.id) && !str(args.query)) return { error: 'Error: show needs id or query' };
            return { kind: 'script', script: buildMsiListScript(args, true).script };
        }
        if (action === 'upgrade') return buildMsiChangeScript(args, false);
        if (action === 'install') return buildMsiChangeScript(args, false);
        return buildMsiChangeScript(args, true);
    }
    return { error: 'Error: manager must be winget, choco or msi' };
}

// ---------------------------------------------------------------- run_elevated

export function buildElevatedFiles(
    command: string,
    cwd: string,
    paths: { inner: string; wrapper: string; out: string }
): { inner: string; wrapper: string } | { error: string } {
    const cmd = command.trim();
    if (!cmd) return { error: 'Error: command is required' };
    if (/[\r\n]/.test(cmd)) return { error: 'Error: command must be a single line (chain with &&)' };
    const lines = ['@echo off'];
    if (cwd) lines.push(`cd /d "${cwd}"`);
    lines.push(cmd);
    return {
        inner: `${lines.join('\r\n')}\r\n`,
        wrapper: `@echo off\r\ncall "${paths.inner}" > "${paths.out}" 2>&1\r\nexit /b %errorlevel%\r\n`,
    };
}

export function buildElevatedScript(wrapperPath: string): string {
    return `
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
try {
  if ($isAdmin) { $p = Start-Process -FilePath ${psQuote(wrapperPath)} -WindowStyle Hidden -Wait -PassThru }
  else { $p = Start-Process -FilePath ${psQuote(wrapperPath)} -Verb RunAs -WindowStyle Hidden -Wait -PassThru }
} catch {
  if ($_.Exception.Message -match 'canceled|cancelad|1223') { '{"denied":true}'; return }
  throw
}
[pscustomobject]@{ denied = $false; alreadyAdmin = $isAdmin; exitCode = $p.ExitCode } | ConvertTo-Json -Compress
`;
}

// ---------------------------------------------------------------- results

/** Tool-result hint when Windows refused for lack of rights. */
export function accessDeniedHint(text: string): string {
    if (
        /access is denied|acesso negado|requires elevation|requested operation requires|PermissionDenied|UnauthorizedAccess|0x80070005|cannot open \S+\s+service|not have permission/i.test(
            text
        )
    ) {
        return '\nThis needs an elevated session: use run_elevated with the equivalent command, or ask the user to run it as Administrator.';
    }
    return '';
}

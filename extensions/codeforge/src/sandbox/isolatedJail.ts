/**
 * Per-OS file jail for sandbox level `isolated`.
 * Missing helpers fail closed — never fall back to restricted while reporting isolated.
 */

import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { SandboxOptions, SandboxResult } from './runtime';
import { cmdExeSpawn } from './runtime';

export function commandOnPath(bin: string): boolean {
	const isWin = process.platform === 'win32';
	const r = spawnSync(isWin ? 'where' : 'which', [bin], { encoding: 'utf8', windowsHide: true });
	return r.status === 0 && Boolean((r.stdout || '').trim());
}

export function isolatedHelperAvailable(): boolean {
	if (process.env.CODEFORGE_ISOLATED_DISABLE === '1') return false;
	if (process.platform === 'linux') return commandOnPath('bwrap');
	if (process.platform === 'darwin') return commandOnPath('sandbox-exec');
	if (process.platform === 'win32') return commandOnPath('powershell') || commandOnPath('powershell.exe');
	return false;
}

function refused(reason: string): SandboxResult {
	return {
		exitCode: 126,
		stdout: '',
		stderr: `isolated sandbox refused: ${reason}`,
		level: 'isolated',
	};
}

function listEnvFiles(root: string): string[] {
	const out: string[] = [];
	const walk = (dir: string, depth: number): void => {
		if (depth > 6) return;
		let entries: fs.Dirent[];
		try {
			entries = fs.readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			if (entry.name === 'node_modules' || entry.name === '.git') continue;
			const abs = path.join(dir, entry.name);
			if (entry.isDirectory()) walk(abs, depth + 1);
			else if (entry.isFile() && (entry.name === '.env' || entry.name.startsWith('.env.'))) out.push(abs);
		}
	};
	walk(root, 0);
	return out;
}

function linuxBwrapArgs(cwd: string, command: string): string[] {
	const args = [
		'--die-with-parent',
		'--new-session',
		'--unshare-all',
		'--ro-bind',
		'/usr',
		'/usr',
		'--ro-bind',
		'/bin',
		'/bin',
		'--dev',
		'/dev',
		'--proc',
		'/proc',
		'--tmpfs',
		'/tmp',
		'--bind',
		cwd,
		cwd,
		'--chdir',
		cwd,
	];
	for (const extra of ['/lib', '/lib64', '/etc']) {
		if (fs.existsSync(extra)) args.push('--ro-bind', extra, extra);
	}
	for (const envFile of listEnvFiles(cwd)) {
		args.push('--ro-bind', '/dev/null', envFile);
	}
	args.push('/bin/bash', '-lc', command);
	return args;
}

function macosProfile(cwd: string): string {
	const escaped = cwd.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
	return [
		'(version 1)',
		'(deny default)',
		'(allow process*)',
		'(allow sysctl*)',
		'(allow mach*)',
		'(allow signal)',
		'(allow file-read*)',
		'(deny file-read* (regex #"\\.env"))',
		`(allow file-write* (subpath "${escaped}"))`,
		'(allow file-write* (subpath "/tmp"))',
		'(allow file-write* (subpath "/private/tmp"))',
		'(allow file-write-data (literal "/dev/null"))',
	].join('\n');
}

function windowsJailScript(): string {
	return `
$ErrorActionPreference = 'Stop'
$cwd = $env:CF_JAIL_CWD
$command = $env:CF_JAIL_CMD
if (-not $cwd -or -not $command) { throw 'missing jail env' }
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$denied = @()
Get-ChildItem -LiteralPath $cwd -Force -Recurse -File -ErrorAction SilentlyContinue |
  Where-Object { $_.Name -eq '.env' -or $_.Name -like '.env.*' } |
  ForEach-Object {
    icacls $_.FullName /deny ($user + ':(R)') | Out-Null
    $denied += $_.FullName
  }
$label = icacls $cwd /setintegritylevel '(OI)(CI)L'
if ($LASTEXITCODE -ne 0) { throw "integrity label failed: $label" }
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class CfJail {
  const uint TOKEN_DUPLICATE = 0x0002;
  const uint TOKEN_QUERY = 0x0008;
  const uint TOKEN_ASSIGN_PRIMARY = 0x0001;
  const uint TOKEN_ADJUST_DEFAULT = 0x0080;
  const uint TOKEN_ADJUST_SESSIONID = 0x0100;
  const int TokenIntegrityLevel = 25;
  const int SecurityImpersonation = 2;
  const int TokenPrimary = 1;
  const int SE_GROUP_INTEGRITY = 0x20;
  [StructLayout(LayoutKind.Sequential)]
  public struct SID_AND_ATTRIBUTES { public IntPtr Sid; public int Attributes; }
  [StructLayout(LayoutKind.Sequential)]
  public struct TOKEN_MANDATORY_LABEL { public SID_AND_ATTRIBUTES Label; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct STARTUPINFO {
    public int cb; public string lpReserved; public string lpDesktop; public string lpTitle;
    public int dwX; public int dwY; public int dwXSize; public int dwYSize;
    public int dwXCountChars; public int dwYCountChars; public int dwFillAttribute;
    public int dwFlags; public short wShowWindow; public short cbReserved2;
    public IntPtr lpReserved2; public IntPtr hStdInput; public IntPtr hStdOutput; public IntPtr hStdError;
  }
  [StructLayout(LayoutKind.Sequential)]
  public struct PROCESS_INFORMATION {
    public IntPtr hProcess; public IntPtr hThread; public int dwProcessId; public int dwThreadId;
  }
  [DllImport("advapi32.dll", SetLastError=true)]
  static extern bool OpenProcessToken(IntPtr h, uint access, out IntPtr token);
  [DllImport("advapi32.dll", SetLastError=true)]
  static extern bool DuplicateTokenEx(IntPtr existing, uint access, IntPtr attr, int imp, int type, out IntPtr neu);
  [DllImport("advapi32.dll", SetLastError=true)]
  static extern bool CreateRestrictedToken(IntPtr existing, uint flags, uint disableSidCount, IntPtr disableSids, uint deletePrivCount, IntPtr deletePrivs, uint restrictSidCount, IntPtr restrictSids, out IntPtr restricted);
  [DllImport("advapi32.dll", SetLastError=true)]
  static extern bool SetTokenInformation(IntPtr token, int cls, ref TOKEN_MANDATORY_LABEL info, int len);
  [DllImport("advapi32.dll", SetLastError=true, CharSet=CharSet.Unicode)]
  static extern bool ConvertStringSidToSid(string sid, out IntPtr pSid);
  [DllImport("advapi32.dll", SetLastError=true, CharSet=CharSet.Unicode)]
  static extern bool CreateProcessWithTokenW(IntPtr token, uint logonFlags, string app, StringBuilder cmd, uint flags, IntPtr env, string cwd, ref STARTUPINFO si, out PROCESS_INFORMATION pi);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  [DllImport("kernel32.dll", SetLastError=true)] static extern uint WaitForSingleObject(IntPtr h, uint ms);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetExitCodeProcess(IntPtr h, out uint code);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool CloseHandle(IntPtr h);
  public static int Run(string command, string cwd, string stdoutPath, string stderrPath) {
    IntPtr procToken, dup, restricted, sid;
    if (!OpenProcessToken(GetCurrentProcess(), TOKEN_DUPLICATE | TOKEN_QUERY | TOKEN_ASSIGN_PRIMARY | TOKEN_ADJUST_DEFAULT | TOKEN_ADJUST_SESSIONID, out procToken))
      throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "OpenProcessToken");
    if (!DuplicateTokenEx(procToken, 0x02000000, IntPtr.Zero, SecurityImpersonation, TokenPrimary, out dup))
      throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "DuplicateTokenEx");
    if (!CreateRestrictedToken(dup, 0x1, 0, IntPtr.Zero, 0, IntPtr.Zero, 0, IntPtr.Zero, out restricted))
      throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "CreateRestrictedToken");
    if (!ConvertStringSidToSid("S-1-16-4096", out sid))
      throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "ConvertStringSidToSid");
    var label = new TOKEN_MANDATORY_LABEL();
    label.Label.Sid = sid;
    label.Label.Attributes = SE_GROUP_INTEGRITY;
    if (!SetTokenInformation(restricted, TokenIntegrityLevel, ref label, Marshal.SizeOf(typeof(TOKEN_MANDATORY_LABEL))))
      throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "SetTokenInformation");
    var si = new STARTUPINFO();
    si.cb = Marshal.SizeOf(typeof(STARTUPINFO));
    var cmd = new StringBuilder("cmd.exe /d /s /c \\"" + command.Replace("\\"", "\\\\\\"") + "\\" > \\"" + stdoutPath + "\\" 2> \\"" + stderrPath + "\\"");
    PROCESS_INFORMATION pi;
    if (!CreateProcessWithTokenW(restricted, 0, null, cmd, 0x08000000, IntPtr.Zero, cwd, ref si, out pi))
      throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "CreateProcessWithTokenW");
    WaitForSingleObject(pi.hProcess, 0xFFFFFFFF);
    uint code;
    GetExitCodeProcess(pi.hProcess, out code);
    CloseHandle(pi.hThread);
    CloseHandle(pi.hProcess);
    CloseHandle(restricted);
    CloseHandle(dup);
    CloseHandle(procToken);
    return (int)code;
  }
}
"@
$outFile = Join-Path $cwd ('.cf-jail-out-' + $PID + '.txt')
$errFile = Join-Path $cwd ('.cf-jail-err-' + $PID + '.txt')
$code = 1
try {
  $code = [CfJail]::Run($command, $cwd, $outFile, $errFile)
  if (Test-Path $outFile) { [Console]::Out.Write([IO.File]::ReadAllText($outFile)) }
  if (Test-Path $errFile) { [Console]::Error.Write([IO.File]::ReadAllText($errFile)) }
} finally {
  Remove-Item -LiteralPath $outFile,$errFile -Force -ErrorAction SilentlyContinue
  foreach ($f in $denied) { icacls $f /remove:d $user | Out-Null }
  icacls $cwd /setintegritylevel '(OI)(CI)M' | Out-Null
}
exit $code
`;
}

export async function runIsolatedJail(
	opts: SandboxOptions,
	env: NodeJS.ProcessEnv,
	spawnOnce: (
		shell: string,
		args: string[],
		spawnOpts: { cwd: string; env: NodeJS.ProcessEnv; windowsHide: boolean; windowsVerbatimArguments?: boolean },
		level: 'isolated',
		opts: SandboxOptions
	) => Promise<SandboxResult>
): Promise<SandboxResult> {
	if (!isolatedHelperAvailable()) {
		return refused(
			process.platform === 'linux'
				? 'bwrap is not available'
				: process.platform === 'darwin'
					? 'sandbox-exec is not available'
					: process.platform === 'win32'
						? 'PowerShell jail helper is not available'
						: `no file jail for ${process.platform}`
		);
	}
	const cwd = path.resolve(opts.cwd);
	if (process.platform === 'linux') {
		return spawnOnce('bwrap', linuxBwrapArgs(cwd, opts.command), { cwd, env, windowsHide: true }, 'isolated', opts);
	}
	if (process.platform === 'darwin') {
		const profile = path.join(os.tmpdir(), `cf-sandbox-${process.pid}-${Date.now()}.sb`);
		fs.writeFileSync(profile, macosProfile(cwd), 'utf8');
		try {
			return await spawnOnce(
				'sandbox-exec',
				['-f', profile, '/bin/bash', '-lc', opts.command],
				{ cwd, env, windowsHide: true },
				'isolated',
				opts
			);
		} finally {
			try {
				fs.unlinkSync(profile);
			} catch {
				/* ignore */
			}
		}
	}
	if (process.platform === 'win32') {
		const script = path.join(os.tmpdir(), `cf-jail-${process.pid}-${Date.now()}.ps1`);
		fs.writeFileSync(script, windowsJailScript(), 'utf8');
		try {
			const result = await spawnOnce(
				'powershell.exe',
				['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script],
				{
					cwd,
					env: { ...env, CF_JAIL_CWD: cwd, CF_JAIL_CMD: opts.command },
					windowsHide: true,
				},
				'isolated',
				opts
			);
			if (result.exitCode === 126 && /isolated sandbox refused/i.test(result.stderr)) return result;
			if (/cannot be loaded|is not recognized|AuthorizationManager/i.test(result.stderr) && result.exitCode !== 0) {
				return refused(`Windows jail helper failed: ${result.stderr.slice(0, 240)}`);
			}
			return result;
		} finally {
			try {
				fs.unlinkSync(script);
			} catch {
				/* ignore */
			}
			// Best-effort restore if the script died before cleanup.
			spawnSync('icacls', [cwd, '/setintegritylevel', '(OI)(CI)M'], { windowsHide: true });
		}
	}
	return refused(`no file jail for ${process.platform}`);
}

void cmdExeSpawn;

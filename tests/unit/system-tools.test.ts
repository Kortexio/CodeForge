/**
 * System / interaction / windows_admin tools: argument contract, refusals, approval class,
 * and the business checks that turn a no-op into an Error instead of a pass.
 */
const clipboardStore = { text: '', sticky: false };
jest.mock('vscode', () => {
    const base = require('../support/vscodeFsMock');
    return {
        ...base,
        env: {
            clipboard: {
                readText: async () => clipboardStore.text,
                writeText: async (t: string) => {
                    if (!clipboardStore.sticky) clipboardStore.text = t;
                },
            },
        },
        CancellationTokenSource: class {
            token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) };
            cancel() {}
            dispose() {}
        },
    };
});

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
    buildElevatedFiles,
    buildProcessScript,
    buildRegistryScript,
    buildScheduledTaskScript,
    buildServiceScript,
    buildWingetCall,
    buildAccountScript,
    accessDeniedHint,
    buildPackageCall,
    chocoListHasId,
    cleanWingetOutput,
    normalizeRegistryPath,
    resolveMsiPath,
    registryDeleteKeyRefusal,
    registryValueLiteral,
    systemToolApproval,
    wingetListHasId,
    type RegistryPath,
} from '../../extensions/codeforge/src/system/actions';
import { formatSystemResult, outcomeError, runSystemTool } from '../../extensions/codeforge/src/system/systemTools';
import { resolveDownloadTarget, webDownload } from '../../extensions/codeforge/src/system/download';
import { findOcrLines, formatFindImage, parseHotkey, sendKeysToken } from '../../extensions/codeforge/src/computer/desktop';
import { isComputerInput } from '../../extensions/codeforge/src/computer/guard';
import { isEffectfulTool } from '../../extensions/codeforge/src/agent/finishGate';
import { filterToolsByProfile, TOOL_GROUPS } from '../../extensions/codeforge/src/agent/toolPermissions';

function errorOf(built: unknown): string {
    return (built as { error?: string }).error ?? '';
}

function scriptOf(built: unknown): string {
    const s = (built as { script?: string }).script;
    if (!s) throw new Error(`expected a script, got ${JSON.stringify(built)}`);
    return s;
}

describe('approval class', () => {
    it('read actions run without a dialog; changes ask', () => {
        expect(systemToolApproval('registry', { action: 'read' }).needed).toBe(false);
        expect(systemToolApproval('process', { action: 'list' }).needed).toBe(false);
        expect(systemToolApproval('process', { action: 'kill' }).needed).toBe(true);
        expect(systemToolApproval('clipboard', { action: 'read' }).needed).toBe(true);
        expect(systemToolApproval('ask_user', {}).needed).toBe(false);
    });

    it('machine administration is never auto-approved', () => {
        for (const [tool, action] of [
            ['registry', 'write'],
            ['service', 'stop'],
            ['scheduled_task', 'create'],
            ['package', 'install'],
            ['windows_account', 'create_user'],
            ['run_elevated', undefined],
        ] as const) {
            const a = systemToolApproval(tool, { action });
            expect(a.needed).toBe(true);
            expect(a.autoApprovable).toBe(false);
        }
        expect(systemToolApproval('process', { action: 'kill' }).autoApprovable).toBe(true);
    });

    it('an unknown action is treated as a change', () => {
        expect(systemToolApproval('registry', { action: 'drop_everything' }).needed).toBe(true);
    });

    it('finish gate counts mutating actions only', () => {
        expect(isEffectfulTool('registry', undefined, undefined, { action: 'write' })).toBe(true);
        expect(isEffectfulTool('registry', undefined, undefined, { action: 'read' })).toBe(false);
        expect(isEffectfulTool('ask_user', undefined, undefined, {})).toBe(false);
    });
});

describe('tool groups', () => {
    it('system, interaction and windows_admin are opt-in groups', () => {
        const all = [...TOOL_GROUPS.system, ...TOOL_GROUPS.interaction, ...TOOL_GROUPS.windows_admin, 'read'];
        const core = filterToolsByProfile(all, 'build', {});
        expect(core.has('registry')).toBe(false);
        expect(core.has('ask_user')).toBe(false);
        const on = filterToolsByProfile(all, 'build', { toolGroups: ['system', 'interaction', 'windows_admin'] });
        for (const t of [
            'process',
            'system_monitor',
            'clipboard',
            'notify_user',
            'ask_user',
            'registry',
            'run_elevated',
        ]) {
            expect(on.has(t)).toBe(true);
        }
        expect(filterToolsByProfile(all, 'ask', {}).has('registry')).toBe(false);
    });
});

describe('process', () => {
    it('refuses system pids and RealTime priority', () => {
        expect(errorOf(buildProcessScript({ action: 'kill', pid: 4 }, []))).toMatch(/Refused/);
        expect(errorOf(buildProcessScript({ action: 'kill' }, []))).toMatch(/pid or name/);
        expect(errorOf(buildProcessScript({ action: 'set_priority', pid: 100, priority: 'RealTime' }, []))).toMatch(
            /RealTime is not allowed/
        );
    });

    it('kill script guards the host pids and protected names before stopping anything', () => {
        const s = scriptOf(buildProcessScript({ action: 'kill', name: 'node' }, [1234, 5678]));
        expect(s).toContain('$hostPids = @(1234,5678)');
        expect(s).toContain("'lsass'");
        expect(s.indexOf('Assert-CfKillable $t')).toBeLessThan(s.indexOf('Stop-Process'));
        expect(s).toMatch(/stillRunning/);
    });

    it('a kill that leaves the process alive is an error', () => {
        expect(outcomeError('process', { action: 'kill' }, { stopped: [], stillRunning: ['x (9)'] })).toMatch(
            /still running/
        );
        expect(outcomeError('process', { action: 'kill' }, { stopped: ['x (9)'], stillRunning: [] })).toBeNull();
    });
});

describe('registry', () => {
    it('normalizes hive spellings', () => {
        const a = normalizeRegistryPath('HKCU:\\Software\\X\\') as RegistryPath;
        const b = normalizeRegistryPath('HKEY_CURRENT_USER/Software/X') as RegistryPath;
        expect(a).toEqual(b);
        expect(a.display).toBe('HKCU\\Software\\X');
        expect(errorOf(normalizeRegistryPath('C:\\Windows'))).toMatch(/must start with/);
    });

    it('delete_key refuses roots and core keys but allows app keys', () => {
        const p = (s: string) => normalizeRegistryPath(s) as RegistryPath;
        expect(registryDeleteKeyRefusal(p('HKLM\\SOFTWARE'))).toMatch(/top-level/);
        expect(registryDeleteKeyRefusal(p('HKLM\\SOFTWARE\\Microsoft'))).toMatch(/protected/);
        expect(registryDeleteKeyRefusal(p('HKLM\\SYSTEM\\CurrentControlSet'))).toMatch(/protected/);
        expect(registryDeleteKeyRefusal(p('HKCU\\Software\\MyApp'))).toBeNull();
        expect(errorOf(buildRegistryScript({ action: 'delete_key', path: 'HKLM\\SOFTWARE\\Microsoft' }))).toMatch(
            /Refused/
        );
    });

    it('converts values per kind', () => {
        expect(registryValueLiteral('DWord', 4294967295)).toBe('([int]-1)');
        expect(errorOf(registryValueLiteral('DWord', 'abc'))).toMatch(/DWord/);
        expect(registryValueLiteral('Binary', '01 ab ff')).toBe('([byte[]](1,171,255))');
        expect(registryValueLiteral('MultiString', 'a\nb')).toBe("([string[]]@('a','b'))");
        expect(registryValueLiteral('String', "it's")).toBe("'it''s'");
    });

    it('write reads the value back; a wrong kind is an error', () => {
        const s = scriptOf(
            buildRegistryScript({ action: 'write', path: 'HKCU\\Software\\X', name: 'n', value: '1', type: 'DWord' })
        );
        expect(s).toContain('RegistryValueKind]::DWord');
        expect(s).toContain('$chk = $base.OpenSubKey');
        expect(outcomeError('registry', { action: 'write', type: 'DWord' }, { kind: 'String' })).toMatch(
            /expected DWord/
        );
        expect(outcomeError('registry', { action: 'delete_value' }, { deleted: false })).toMatch(/still exists/);
    });
});

describe('service / scheduled_task / account', () => {
    it('refuses stopping core services', () => {
        expect(errorOf(buildServiceScript({ action: 'stop', name: 'RpcSs' }))).toMatch(/core Windows service/);
        expect(errorOf(buildServiceScript({ action: 'start' }))).toMatch(/needs name/);
        expect(outcomeError('service', { action: 'start' }, { status: 'Stopped' })).toMatch(/Stopped/);
    });

    it('scheduled tasks validate trigger and protect \\Microsoft\\', () => {
        expect(
            errorOf(buildScheduledTaskScript({ action: 'delete', name: 'x', path: '\\Microsoft\\Windows\\' }))
        ).toMatch(/Refused/);
        expect(
            errorOf(buildScheduledTaskScript({ action: 'create', name: 'x', command: 'a.exe', trigger: 'daily' }))
        ).toMatch(/at must be/);
        expect(
            errorOf(
                buildScheduledTaskScript({
                    action: 'create',
                    name: 'x',
                    command: 'a.exe',
                    trigger: 'weekly',
                    at: '08:00',
                })
            )
        ).toMatch(/days_of_week/);
        const s = scriptOf(
            buildScheduledTaskScript({
                action: 'create',
                name: 'x',
                command: 'a.exe',
                trigger: 'weekly',
                at: '08:00',
                days_of_week: ['mon', 'Friday'],
            })
        );
        expect(s).toContain('-DaysOfWeek Monday,Friday');
        expect(s).toContain('Task already exists');
    });

    it('account changes protect the signed-in user', () => {
        expect(scriptOf(buildAccountScript({ action: 'delete_user', user: 'bob' }))).toContain('$env:USERNAME');
        expect(errorOf(buildAccountScript({ action: 'add_to_group', user: 'bob' }))).toMatch(/needs group/);
        expect(outcomeError('windows_account', { action: 'add_to_group' }, { member: false })).toMatch(
            /not in the group/
        );
    });
});

describe('package (winget)', () => {
    it('install is exact, silent, and verified afterwards', () => {
        const call = buildWingetCall({ action: 'install', id: 'Git.Git', scope: 'user' });
        if ('error' in call) throw new Error(call.error);
        expect(call.argv).toEqual(
            expect.arrayContaining(['install', '--id', 'Git.Git', '--exact', '--silent', '--scope', 'user'])
        );
        expect(call.verify).toEqual({ id: 'Git.Git', expectInstalled: true });
        expect(errorOf(buildWingetCall({ action: 'install', id: 'x; rm -rf' }))).toMatch(/winget package id/);
        expect(errorOf(buildWingetCall({ action: 'upgrade' }))).toMatch(/needs id/);
    });

    it('keeps CRLF lines and drops spinner frames', () => {
        const out = '  - \r  \\ \rName  Id       Version\r\n----------------------\r\nGit   Git.Git  2.47.0\r\n';
        expect(cleanWingetOutput(out)).toBe('Name  Id       Version\n----------------------\nGit   Git.Git  2.47.0');
    });

    it('choco install is verified with choco list and refuses a winget scope', () => {
        const call = buildPackageCall({ action: 'install', manager: 'choco', id: 'jq' });
        if ('error' in call || call.kind !== 'exec') throw new Error(JSON.stringify(call));
        expect(call.exe).toBe('choco');
        expect(call.argv).toEqual(expect.arrayContaining(['install', 'jq', '-y']));
        expect(call.verify).toEqual(expect.objectContaining({ detect: 'choco', expectInstalled: true, id: 'jq' }));
        expect(errorOf(buildPackageCall({ action: 'install', manager: 'choco', id: 'jq', scope: 'user' }))).toMatch(
            /scope is a winget option/
        );
        expect(chocoListHasId('jq|1.7.1\n', 'JQ')).toBe(true);
        expect(chocoListHasId('other|1\n', 'jq')).toBe(false);
    });

    it('msi install quotes the file and checks the product code afterwards', () => {
        const call = buildPackageCall({
            action: 'install',
            manager: 'msi',
            path: 'C:\\pkg\\app.msi',
            properties: ['ALLUSERS=1'],
        });
        if ('error' in call || call.kind !== 'script') throw new Error(JSON.stringify(call));
        expect(call.script).toContain("'/i'");
        expect(call.script).toContain("'C:\\pkg\\app.msi'");
        expect(call.script).toContain("'ALLUSERS=1'");
        expect(call.script).toContain('Test-CfProduct');
        expect(call.script).toContain('msiexec.exe');
        expect(errorOf(buildPackageCall({ action: 'install', manager: 'msi', properties: ['x'] }))).toMatch(/NAME=VALUE/);
        expect(errorOf(buildPackageCall({ action: 'list_upgrades', manager: 'msi' }))).toMatch(/no upgrade catalog/);
        expect(errorOf(buildPackageCall({ action: 'uninstall', manager: 'msi', id: 'not-a-guid' }))).toMatch(/product code/);
        expect(resolveMsiPath('../out.msi', 'C:\\work')).toEqual({ error: expect.stringMatching(/inside the workspace/) });
        expect(resolveMsiPath('app.msi', null)).toEqual({ error: expect.stringMatching(/^Not run:/) });
    });

    it('detects the id in winget list output', () => {
        const out = 'Name  Id       Version\r\n----------------------\r\nGit   Git.Git  2.47.0\r\n';
        expect(wingetListHasId(out, 'git.git')).toBe(true);
        expect(wingetListHasId('No installed package found matching input criteria.', 'Git.Git')).toBe(false);
    });
});

describe('run_elevated', () => {
    it('writes a single-line batch and captures its output', () => {
        const files = buildElevatedFiles('net session', 'C:\\work', {
            inner: 'C:\\t\\i.cmd',
            wrapper: 'C:\\t\\w.cmd',
            out: 'C:\\t\\o.txt',
        });
        if ('error' in files) throw new Error(files.error);
        expect(files.inner).toContain('cd /d "C:\\work"\r\nnet session');
        expect(files.wrapper).toContain('call "C:\\t\\i.cmd" > "C:\\t\\o.txt" 2>&1');
        expect(errorOf(buildElevatedFiles('a\r\nb', '', { inner: 'i', wrapper: 'w', out: 'o' }))).toMatch(
            /single line/
        );
    });
});

describe('computer input helpers', () => {
    it('parses chords including the Windows key', () => {
        expect(parseHotkey('win+r')).toEqual([0x5b, 0x52]);
        expect(parseHotkey('ctrl+shift+esc')).toEqual([0x11, 0x10, 0x1b]);
        expect(parseHotkey('f5')).toEqual([0x74]);
        expect(errorOf(parseHotkey('ctrl+banana'))).toMatch(/unknown key/);
    });

    it('passes SendKeys modifier tokens through', () => {
        expect(sendKeysToken('ENTER')).toBe('{ENTER}');
        expect(sendKeysToken('^c')).toBe('^c');
        expect(sendKeysToken('%{F4}')).toBe('%{F4}');
        expect(sendKeysToken('a;b')).toBeNull();
    });

    it('OCR find returns center click points', () => {
        const hits = findOcrLines(
            [
                { text: 'File Edit View', x: 10, y: 0, width: 100, height: 20 },
                { text: 'Save changes?', x: 200, y: 300, width: 120, height: 30 },
            ],
            'save'
        );
        expect(hits).toEqual([expect.objectContaining({ cx: 260, cy: 315 })]);
        expect(isComputerInput('computer_ocr')).toBe(false);
        expect(isComputerInput('computer_find_image')).toBe(false);
        expect(isComputerInput('computer_drag')).toBe(true);
        expect(formatFindImage('0.97|10|20|64|40', 0.9)).toContain('cx=42,cy=40');
        expect(formatFindImage('0.40|10|20|64|40', 0.9)).toMatch(/^No match:/);
    });
});

describe('interaction and clipboard', () => {
    const prev = process.env.CODEFORGE_HEADLESS;
    afterEach(() => {
        if (prev === undefined) delete process.env.CODEFORGE_HEADLESS;
        else process.env.CODEFORGE_HEADLESS = prev;
        clipboardStore.sticky = false;
    });

    it('ask_user and notify_user are Not run without a person', async () => {
        process.env.CODEFORGE_HEADLESS = '1';
        expect(await runSystemTool('ask_user', { question: 'Delete it?' })).toMatch(/^Not run:/);
        expect(await runSystemTool('notify_user', { message: 'done' })).toMatch(/^Not run:/);
    });

    it('clipboard write is checked by reading it back', async () => {
        expect(await runSystemTool('clipboard', { action: 'write', text: 'hello' })).toMatch(/Clipboard set/);
        expect(await runSystemTool('clipboard', { action: 'read' })).toBe('hello');
        clipboardStore.sticky = true;
        expect(await runSystemTool('clipboard', { action: 'write', text: 'other' })).toMatch(/^Error:/);
    });
});

describe('web_download', () => {
    let root: string;
    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-dl-'));
    });
    afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

    function fakeFetch(body: Uint8Array, headers: Record<string, string> = {}): typeof fetch {
        return (async () => new Response(body, { status: 200, headers })) as unknown as typeof fetch;
    }

    it('keeps the target inside the workspace', () => {
        expect(resolveDownloadTarget(root, '../evil.exe')).toEqual({
            error: expect.stringMatching(/inside the workspace/),
        });
        expect(resolveDownloadTarget(null, 'a.bin')).toEqual({ error: expect.stringMatching(/^Not run:/) });
    });

    it('saves the body and reports its sha256', async () => {
        const out = await webDownload('https://example.test/a.bin', 'dl/a.bin', {
            workspaceRoot: root,
            fetchImpl: fakeFetch(new TextEncoder().encode('abc')),
        });
        expect(fs.readFileSync(path.join(root, 'dl', 'a.bin'), 'utf8')).toBe('abc');
        expect(out).toContain('sha256=ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    });

    it('refuses oversized bodies and leaves no file', async () => {
        const out = await webDownload('https://example.test/big', 'big.bin', {
            workspaceRoot: root,
            maxMb: 1,
            fetchImpl: fakeFetch(new Uint8Array(1024 * 1024 + 10)),
        });
        expect(out).toMatch(/^Error: download exceeded max_mb 1/);
        expect(fs.readdirSync(root)).toEqual([]);
    });

    it('blocks metadata hosts', async () => {
        expect(await webDownload('http://169.254.169.254/x', 'x', { workspaceRoot: root })).toMatch(/^Error:/);
    });
});

describe('access denied', () => {
    it('points to run_elevated when Windows refuses', () => {
        expect(
            accessDeniedHint(
                "Service 'Print Spooler (Spooler)' cannot be stopped: Cannot open Spooler service on computer '.'."
            )
        ).toMatch(/run_elevated/);
        expect(accessDeniedHint('Acesso negado.')).toMatch(/run_elevated/);
        expect(accessDeniedHint('Key not found')).toBe('');
    });
});

describe('result formatting', () => {
    it('renders rows and empty event lists', () => {
        expect(formatSystemResult({ total: 3, rows: [{ pid: 1, name: 'a' }] })).toBe('1 of 3 shown\npid=1 | name=a');
        expect(formatSystemResult({ events: [] })).toBe('No events matched the filter.');
    });
});

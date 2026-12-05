/**
 * Runs the system tool scripts against the real machine (Windows, non-CI only).
 * Only touches HKCU\Software\CodeForgeTest, the \CodeForgeTest\ task folder and a child process it starts.
 */
jest.mock('vscode', () => require('../support/vscodeFsMock'));

import { execFile, spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';
import { computerFindImage, matchImageFiles } from '../../extensions/codeforge/src/computer/desktop';
import { wingetListHasId } from '../../extensions/codeforge/src/system/actions';
import { runSystemTool } from '../../extensions/codeforge/src/system/systemTools';

const execFileAsync = promisify(execFile);

const live = process.platform === 'win32' && process.env.CI !== 'true';
const describeLive = live ? describe : describe.skip;

describeLive('system tools on this Windows machine', () => {
    jest.setTimeout(120_000);
    const stamp = `t${Date.now()}`;

    afterAll(async () => {
        await runSystemTool('registry', { action: 'delete_key', path: 'HKCU\\Software\\CodeForgeTest' });
    });

    it('process list reports this node process', async () => {
        const out = await runSystemTool('process', { action: 'list', name: 'node', limit: 200 });
        expect(out).not.toMatch(/^Error:/);
        expect(out).toContain(`pid=${process.pid}`);
    });

    it('system_monitor snapshot has memory and a fixed disk', async () => {
        const out = await runSystemTool('system_monitor', { action: 'snapshot', samples: 2, interval_ms: 300 });
        const data = JSON.parse(out) as {
            memTotalMB: number;
            disks: unknown[];
            samples: Array<{ cpuPercent: number }>;
        };
        expect(data.memTotalMB).toBeGreaterThan(256);
        expect(data.disks.length).toBeGreaterThan(0);
        expect(data.samples).toHaveLength(2);
    });

    it('event_log returns events or says none matched', async () => {
        const out = await runSystemTool('system_monitor', { action: 'event_log', log: 'System', max: 3 });
        expect(out).not.toMatch(/^Error:/);
        expect(out.length).toBeGreaterThan(0);
    });

    it('registry write / read / delete_key round trip under HKCU', async () => {
        const key = `HKCU\\Software\\CodeForgeTest\\${stamp}`;
        const w = await runSystemTool('registry', {
            action: 'write',
            path: key,
            name: 'Count',
            value: '42',
            type: 'DWord',
        });
        expect(w).not.toMatch(/^Error:/);
        expect(w).toMatch(/"kind": "DWord"/);
        const r = await runSystemTool('registry', { action: 'read', path: key, name: 'Count' });
        expect(r).toMatch(/"value": 42/);
        const d = await runSystemTool('registry', { action: 'delete_key', path: key });
        expect(d).toMatch(/"deleted": true/);
        const gone = await runSystemTool('registry', { action: 'list', path: key });
        expect(gone).toMatch(/^Error: Key not found/);
    });

    it('scheduled task create / disable / delete in its own folder', async () => {
        const base = { path: '\\CodeForgeTest\\', name: stamp };
        const c = await runSystemTool('scheduled_task', {
            ...base,
            action: 'create',
            command: 'cmd.exe',
            arguments: '/c exit 0',
            trigger: 'once',
            at: '2099-01-01T08:00',
        });
        expect(c).not.toMatch(/^Error:/);
        expect(c).toContain(stamp);
        const dup = await runSystemTool('scheduled_task', {
            ...base,
            action: 'create',
            command: 'cmd.exe',
            trigger: 'logon',
        });
        expect(dup).toMatch(/already exists/);
        const dis = await runSystemTool('scheduled_task', { ...base, action: 'disable' });
        expect(dis).toMatch(/"state": "Disabled"/);
        const del = await runSystemTool('scheduled_task', { ...base, action: 'delete' });
        expect(del).toMatch(/"deleted": true/);
    });

    it('process kill stops a child and reports it', async () => {
        const child = spawn('ping', ['-n', '60', '127.0.0.1'], { windowsHide: true, stdio: 'ignore' });
        const exited = new Promise<void>(resolve => child.once('exit', () => resolve()));
        await new Promise(r => setTimeout(r, 500));
        const out = await runSystemTool('process', { action: 'kill', pid: child.pid });
        expect(out).not.toMatch(/^Error:/);
        expect(out).toContain(`(${child.pid})`);
        await exited;
    });

    it('process kill refuses the CodeForge host', async () => {
        const out = await runSystemTool('process', { action: 'kill', pid: process.pid });
        expect(out).toMatch(/^Error: Refused: .* is the CodeForge host/);
    });

    it('service status reads a built-in service', async () => {
        const out = await runSystemTool('service', { action: 'status', name: 'EventLog' });
        expect(out).toMatch(/"status": "Running"/);
    });

    it('image match finds a drawn template, and a tray balloon is shown', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-img-'));
        const screen = path.join(dir, 'screen.png');
        const template = path.join(dir, 'template.png');
        const ps1 = path.join(dir, 'make.ps1');
        fs.writeFileSync(
            ps1,
            `
Add-Type -AssemblyName System.Drawing
$bmp = New-Object System.Drawing.Bitmap 240,160
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.Clear([System.Drawing.Color]::White)
$g.FillRectangle([System.Drawing.Brushes]::DarkBlue, 40, 30, 70, 50)
$g.Dispose()
$bmp.Save('${screen.replace(/'/g, "''")}', [System.Drawing.Imaging.ImageFormat]::Png)
$rect = New-Object System.Drawing.Rectangle 40,30,70,50
$crop = $bmp.Clone($rect, $bmp.PixelFormat)
$crop.Save('${template.replace(/'/g, "''")}', [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose(); $crop.Dispose()
`
        );
        try {
            await execFileAsync('powershell.exe', ['-NoProfile', '-File', ps1], { timeout: 30_000, windowsHide: true });
            const found = await matchImageFiles(screen, template);
            expect(found).toMatch(/score=1\.000 at 40,30 70x50/);
            const onDesktop = await computerFindImage(template);
            expect(onDesktop).toMatch(/^(Match score=|No match:)/);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
        const tray = await runSystemTool('notify_user', {
            message: 'CodeForge tray check',
            title: 'CodeForge',
            tray: true,
        });
        expect(tray).toMatch(/Windows tray/);
    }, 90_000);

    it('msi lists installed products and refuses a missing installer', async () => {
        const listed = await runSystemTool('package', { action: 'list', manager: 'msi', limit: 5 });
        expect(listed).not.toMatch(/^Error:/);
        expect(listed).toMatch(/productCode=|none/);
        const missing = await runSystemTool('package', {
            action: 'install',
            manager: 'msi',
            path: 'C:\\Windows\\Temp\\cf-no-such-package.msi',
        });
        expect(missing).toMatch(/MSI not found/);
    });

    it('choco lists packages or reports that Chocolatey is absent', async () => {
        let absent = false;
        try {
            await execFileAsync('choco', ['-v'], { timeout: 20_000, windowsHide: true });
        } catch (err) {
            absent = (err as NodeJS.ErrnoException).code === 'ENOENT';
        }
        const out = await runSystemTool('package', { action: 'list', manager: 'choco' });
        if (absent) expect(out).toMatch(/^Not run: Chocolatey/);
        else expect(out).not.toMatch(/^Error:/);
    });

    it('winget installs and then uninstalls a small package that is not already present', async () => {
        const candidates = ['jqlang.jq', 'sharkdp.bat', 'ajeetdsouza.zoxide'];
        for (const id of candidates) {
            const listed = await runSystemTool('package', { action: 'list', id });
            if (wingetListHasId(listed, id)) continue;
            const installed = await runSystemTool('package', { action: 'install', id, scope: 'user' });
            try {
                expect(installed).toMatch(new RegExp(`Verified: ${id.replace('.', '\\.')} is installed`));
            } finally {
                const removed = await runSystemTool('package', { action: 'uninstall', id });
                expect(removed).toMatch(new RegExp(`Verified: ${id.replace('.', '\\.')} is not installed`));
            }
            return;
        }
        throw new Error(`every candidate is already installed: ${candidates.join(', ')}`);
    }, 600_000);
});

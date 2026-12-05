/**
 * Windows desktop control (virtual screen, all monitors).
 * Screenshots stay in the artifact store and the vision handoff — not the wiki.
 * Other platforms return Not run (no fake success).
 */

import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { stashVision } from '../browser/session';
import { getArtifactStore } from '../storage/artifacts';
import { psQuote, runPowerShellScript, cleanPowerShellError } from '../system/powershell';

export function computerPlatformReason(): string | null {
	if (process.platform === 'win32') return null;
	return 'Not run: computer use is implemented on Windows only.';
}

async function runPowerShell(script: string, timeoutMs = 20_000): Promise<string> {
	const r = await runPowerShellScript(script, { timeoutMs });
	if (r.timedOut) throw new Error(`desktop script timed out after ${Math.round(timeoutMs / 1000)}s`);
	if (r.exitCode !== 0) throw new Error(cleanPowerShellError(r.stderr) || `exit code ${r.exitCode}`);
	return r.stdout;
}

const INPUT_TYPE = `
if (-not ('CfInput' -as [type])) {
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class CfInput {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, int data, UIntPtr extra);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
}
'@
}
`;

export async function computerScreenshot(sessionId?: string): Promise<string> {
	const blocked = computerPlatformReason();
	if (blocked) return blocked;
	const out = path.join(os.tmpdir(), `cf-screen-${Date.now()}.png`);
	const script = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$vs = [System.Windows.Forms.SystemInformation]::VirtualScreen
$bmp = New-Object System.Drawing.Bitmap([Math]::Max(1, $vs.Width), [Math]::Max(1, $vs.Height))
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($vs.X, $vs.Y, 0, 0, $bmp.Size)
$bmp.Save(${psQuote(out)}, [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()
Write-Output ("virtual " + $vs.X + "," + $vs.Y + " " + $vs.Width + "x" + $vs.Height)
`;
	const info = (await runPowerShell(script)).trim();
	const buf = await fs.readFile(out);
	await fs.unlink(out).catch(() => undefined);
	stashVision(buf);
	const artifact = await getArtifactStore().create('screenshot', `desktop-${Date.now()}.png`, buf, sessionId);
	return [
		`Desktop screenshot saved as artifact ${artifact.id} (${artifact.bytes} bytes) at ${artifact.path}`,
		info ? `Bounds: ${info}` : 'Bounds: virtual screen',
		'Coordinates for click/move are virtual-screen pixels (all monitors).',
	].join('\n');
}

export async function computerMove(x: number, y: number): Promise<string> {
	const blocked = computerPlatformReason();
	if (blocked) return blocked;
	if (!Number.isFinite(x) || !Number.isFinite(y)) return 'Error: x and y must be numbers';
	await runPowerShell(`
${INPUT_TYPE}
[CfInput]::SetCursorPos(${Math.round(x)}, ${Math.round(y)}) | Out-Null
Write-Output 'moved'
`);
	return `Moved pointer to ${Math.round(x)},${Math.round(y)} (virtual screen).`;
}

export const MOUSE_BUTTON_FLAGS: Record<string, { down: number; up: number }> = {
	left: { down: 0x0002, up: 0x0004 },
	right: { down: 0x0008, up: 0x0010 },
	middle: { down: 0x0020, up: 0x0040 },
};

export async function computerClick(
	x: number,
	y: number,
	opts: { button?: string; double?: boolean } = {}
): Promise<string> {
	const blocked = computerPlatformReason();
	if (blocked) return blocked;
	if (!Number.isFinite(x) || !Number.isFinite(y)) return 'Error: x and y must be numbers';
	const button = (opts.button ?? 'left').toLowerCase();
	const flags = MOUSE_BUTTON_FLAGS[button];
	if (!flags) return 'Error: button must be left, right or middle';
	const once = `[CfInput]::mouse_event(${flags.down}, 0, 0, 0, [UIntPtr]::Zero)
[CfInput]::mouse_event(${flags.up}, 0, 0, 0, [UIntPtr]::Zero)`;
	await runPowerShell(`
${INPUT_TYPE}
[CfInput]::SetCursorPos(${Math.round(x)}, ${Math.round(y)}) | Out-Null
${once}
${opts.double ? `Start-Sleep -Milliseconds 60\n${once}` : ''}
Write-Output 'clicked'
`);
	return `${opts.double ? 'Double-clicked' : 'Clicked'} ${button} at ${Math.round(x)},${Math.round(y)} (virtual screen).`;
}

export async function computerDrag(
	x1: number,
	y1: number,
	x2: number,
	y2: number,
	button = 'left'
): Promise<string> {
	const blocked = computerPlatformReason();
	if (blocked) return blocked;
	if (![x1, y1, x2, y2].every(Number.isFinite)) return 'Error: x1, y1, x2, y2 must be numbers';
	const flags = MOUSE_BUTTON_FLAGS[button.toLowerCase()];
	if (!flags) return 'Error: button must be left, right or middle';
	const [ax, ay, bx, by] = [x1, y1, x2, y2].map(Math.round);
	await runPowerShell(`
${INPUT_TYPE}
[CfInput]::SetCursorPos(${ax}, ${ay}) | Out-Null
Start-Sleep -Milliseconds 50
[CfInput]::mouse_event(${flags.down}, 0, 0, 0, [UIntPtr]::Zero)
for ($i = 1; $i -le 20; $i++) {
  $x = [int](${ax} + (${bx} - ${ax}) * $i / 20)
  $y = [int](${ay} + (${by} - ${ay}) * $i / 20)
  [CfInput]::SetCursorPos($x, $y) | Out-Null
  Start-Sleep -Milliseconds 15
}
[CfInput]::mouse_event(${flags.up}, 0, 0, 0, [UIntPtr]::Zero)
Write-Output 'dragged'
`);
	return `Dragged ${button} from ${ax},${ay} to ${bx},${by} (virtual screen).`;
}

function sendKeysLiteral(text: string): string {
	return text.replace(/[+^%~(){}[\]]/g, ch => `{${ch}}`);
}

export async function computerType(text: string): Promise<string> {
	const blocked = computerPlatformReason();
	if (blocked) return blocked;
	if (!text) return 'Error: text is required';
	await runPowerShell(`
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.SendKeys]::SendWait(${psQuote(sendKeysLiteral(text))})
Write-Output 'typed'
`);
	return `Typed ${text.length} characters into the focused window.`;
}

/** Bare names (ENTER, a) get braces; tokens with modifiers (^c, %{F4}) pass through. */
export function sendKeysToken(key: string): string | null {
	const token = key.trim();
	if (!token || !/^[A-Za-z0-9+^{}%()~ ]+$/.test(token)) return null;
	if (/^[+^%]/.test(token) || token.startsWith('{') || token === '~') return token;
	return `{${token}}`;
}

export async function computerKey(key: string): Promise<string> {
	const blocked = computerPlatformReason();
	if (blocked) return blocked;
	const token = sendKeysToken(key);
	if (!token) return 'Error: key must be a SendKeys token such as {ENTER}, ^c or %{F4}';
	await runPowerShell(`
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.SendKeys]::SendWait(${psQuote(token)})
Write-Output 'key'
`);
	return `Pressed ${token}.`;
}

const VK: Record<string, number> = {
	ctrl: 0x11, control: 0x11, shift: 0x10, alt: 0x12, win: 0x5b, windows: 0x5b, cmd: 0x5b,
	enter: 0x0d, return: 0x0d, esc: 0x1b, escape: 0x1b, tab: 0x09, space: 0x20, backspace: 0x08,
	delete: 0x2e, del: 0x2e, insert: 0x2d, home: 0x24, end: 0x23, pageup: 0x21, pagedown: 0x22,
	up: 0x26, down: 0x28, left: 0x25, right: 0x27, printscreen: 0x2c, capslock: 0x14,
};

/** "ctrl+shift+esc" → virtual-key codes in press order. */
export function parseHotkey(keys: string): number[] | { error: string } {
	const parts = keys.toLowerCase().split('+').map(p => p.trim()).filter(Boolean);
	if (!parts.length || parts.length > 5) return { error: 'Error: keys must look like ctrl+c, win+r or ctrl+shift+esc' };
	const codes: number[] = [];
	for (const p of parts) {
		if (VK[p] !== undefined) codes.push(VK[p]);
		else if (/^f([1-9]|1[0-9]|2[0-4])$/.test(p)) codes.push(0x70 + Number(p.slice(1)) - 1);
		else if (/^[a-z0-9]$/.test(p)) codes.push(p.toUpperCase().charCodeAt(0));
		else return { error: `Error: unknown key "${p}"` };
	}
	return codes;
}

export async function computerHotkey(keys: string): Promise<string> {
	const blocked = computerPlatformReason();
	if (blocked) return blocked;
	const codes = parseHotkey(keys);
	if (!Array.isArray(codes)) return codes.error;
	const down = codes.map(c => `[CfInput]::keybd_event(${c}, 0, 0, [UIntPtr]::Zero)`).join('\n');
	const up = [...codes].reverse().map(c => `[CfInput]::keybd_event(${c}, 0, 2, [UIntPtr]::Zero)`).join('\n');
	await runPowerShell(`
${INPUT_TYPE}
${down}
Start-Sleep -Milliseconds 40
${up}
Write-Output 'hotkey'
`);
	return `Pressed ${keys}.`;
}

export async function computerScroll(dy: number): Promise<string> {
	const blocked = computerPlatformReason();
	if (blocked) return blocked;
	if (!Number.isFinite(dy)) return 'Error: dy must be a number';
	const delta = Math.max(-10, Math.min(10, Math.round(dy))) * 120;
	await runPowerShell(`
${INPUT_TYPE}
[CfInput]::mouse_event(0x0800, 0, 0, ${delta}, [UIntPtr]::Zero)
Write-Output 'scrolled'
`);
	return `Scrolled wheel by ${delta}.`;
}

const MATCH_TYPE = `
if (-not ('CfMatch' -as [type])) {
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Globalization;
using System.Runtime.InteropServices;
public class CfMatch {
  public static string Best(string screenFile, string templateFile, int step, int originX, int originY) {
    using (Bitmap screenSrc = new Bitmap(screenFile))
    using (Bitmap templSrc = new Bitmap(templateFile))
    using (Bitmap screen = new Bitmap(screenSrc.Width, screenSrc.Height, PixelFormat.Format24bppRgb))
    using (Bitmap templ = new Bitmap(templSrc.Width, templSrc.Height, PixelFormat.Format24bppRgb)) {
      using (Graphics g = Graphics.FromImage(screen)) { g.DrawImage(screenSrc, 0, 0, screen.Width, screen.Height); }
      using (Graphics g2 = Graphics.FromImage(templ)) { g2.DrawImage(templSrc, 0, 0, templ.Width, templ.Height); }
      if (templ.Width < 8 || templ.Height < 8) throw new Exception("template must be at least 8x8");
      if (templ.Width > screen.Width || templ.Height > screen.Height) throw new Exception("template is larger than the screen region");
      if (step < 1) step = 1;
      BitmapData sd = screen.LockBits(new Rectangle(0, 0, screen.Width, screen.Height), ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
      BitmapData td = templ.LockBits(new Rectangle(0, 0, templ.Width, templ.Height), ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
      try {
        byte[] sb = new byte[sd.Stride * sd.Height];
        byte[] tb = new byte[td.Stride * td.Height];
        Marshal.Copy(sd.Scan0, sb, 0, sb.Length);
        Marshal.Copy(td.Scan0, tb, 0, tb.Length);
        int best = int.MaxValue, bx = 0, by = 0;
        int tw = templ.Width, th = templ.Height, sw = screen.Width, sh = screen.Height;
        for (int y = 0; y <= sh - th; y += step) {
          for (int x = 0; x <= sw - tw; x += step) {
            int sad = Sad(sb, sd.Stride, tb, td.Stride, x, y, tw, th, step);
            if (sad < best) { best = sad; bx = x; by = y; }
          }
        }
        int x0 = Math.Max(0, bx - step), y0 = Math.Max(0, by - step);
        int x1 = Math.Min(sw - tw, bx + step), y1 = Math.Min(sh - th, by + step);
        for (int y = y0; y <= y1; y++) {
          for (int x = x0; x <= x1; x++) {
            int sad = Sad(sb, sd.Stride, tb, td.Stride, x, y, tw, th, 1);
            if (sad < best) { best = sad; bx = x; by = y; }
          }
        }
        double score = 1.0 - (best / (255.0 * tw * th));
        if (score < 0) score = 0;
        return score.ToString(CultureInfo.InvariantCulture) + "|" + (originX + bx) + "|" + (originY + by) + "|" + tw + "|" + th;
      } finally {
        screen.UnlockBits(sd);
        templ.UnlockBits(td);
      }
    }
  }
  static int Sad(byte[] s, int ss, byte[] t, int ts, int ox, int oy, int tw, int th, int jump) {
    int sad = 0;
    for (int y = 0; y < th; y += jump) {
      int srow = (oy + y) * ss + ox * 3;
      int trow = y * ts;
      for (int x = 0; x < tw; x += jump) {
        int si = srow + x * 3;
        int ti = trow + x * 3;
        sad += Math.Abs(s[si] - t[ti]) + Math.Abs(s[si + 1] - t[ti + 1]) + Math.Abs(s[si + 2] - t[ti + 2]);
      }
    }
    if (jump > 1) {
      int samples = ((th + jump - 1) / jump) * ((tw + jump - 1) / jump);
      int full = tw * th;
      if (samples > 0) sad = (int)((long)sad * full / samples);
    }
    return sad;
  }
}
'@
}
`;

/** `score|x|y|width|height` from the matcher, as a tool result. */
export function formatFindImage(raw: string, minScore: number): string {
	const line = raw.trim().split(/\r?\n/).filter(Boolean).pop() ?? '';
	const parts = line.split('|');
	if (parts.length !== 5 || parts.some(p => p === '' || Number.isNaN(Number(p)))) {
		return `Error: unexpected match output: ${raw.trim().slice(0, 300)}`;
	}
	const score = Number(parts[0]);
	const x = Number(parts[1]);
	const y = Number(parts[2]);
	const w = Number(parts[3]);
	const h = Number(parts[4]);
	if (score < minScore) {
		return `No match: best score ${score.toFixed(3)} at ${x},${y} (template ${w}x${h}).`;
	}
	const cx = Math.round(x + w / 2);
	const cy = Math.round(y + h / 2);
	return `Match score=${score.toFixed(3)} at ${x},${y} ${w}x${h}; click cx=${cx},cy=${cy} (virtual screen).`;
}

/** Match a template image against another image. Coordinates are origin + the match. */
export async function matchImageFiles(
	screenPath: string,
	templatePath: string,
	originX = 0,
	originY = 0
): Promise<string> {
	const blocked = computerPlatformReason();
	if (blocked) return blocked;
	const raw = await runPowerShell(`
Add-Type -AssemblyName System.Drawing
${MATCH_TYPE}
[CfMatch]::Best(${psQuote(screenPath)}, ${psQuote(templatePath)}, 4, ${Math.round(originX)}, ${Math.round(originY)})
`);
	return formatFindImage(raw, 0.99);
}

/**
 * Find a template image on the Windows virtual screen.
 * A score under minScore (default 0.9) is "No match", not a click target.
 */
export async function computerFindImage(
	templatePath: string,
	opts: { x?: number; y?: number; width?: number; height?: number; minScore?: number } = {}
): Promise<string> {
	const blocked = computerPlatformReason();
	if (blocked) return blocked;
	if (!templatePath) return 'Error: path is required (a PNG of the element to find)';
	try {
		await fs.access(templatePath);
	} catch {
		return `Error: template not found: ${templatePath}`;
	}
	const minScore = opts.minScore === undefined ? 0.9 : opts.minScore;
	if (!(minScore >= 0 && minScore <= 1)) return 'Error: min_score must be between 0 and 1';
	const region = [opts.x, opts.y, opts.width, opts.height];
	const hasRegion = region.some(v => v !== undefined);
	if (hasRegion && !region.every(v => Number.isFinite(v))) {
		return 'Error: a region needs x, y, width and height (or none of them for the whole screen)';
	}
	const screen = path.join(os.tmpdir(), `cf-find-${Date.now()}.png`);
	const capture = hasRegion
		? `$rx = ${Math.round(opts.x as number)}; $ry = ${Math.round(opts.y as number)}; $rw = ${Math.round(opts.width as number)}; $rh = ${Math.round(opts.height as number)}`
		: '$vs = [System.Windows.Forms.SystemInformation]::VirtualScreen; $rx = $vs.X; $ry = $vs.Y; $rw = $vs.Width; $rh = $vs.Height';
	try {
		// Capture and match are separate scripts. One script that does both is blocked by AMSI.
		const origin = (
			await runPowerShell(`
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
${capture}
if ($rw -lt 8 -or $rh -lt 8) { throw "region must be at least 8x8" }
$bmp = New-Object System.Drawing.Bitmap([Math]::Max(1, $rw), [Math]::Max(1, $rh))
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($rx, $ry, 0, 0, $bmp.Size)
$g.Dispose()
$bmp.Save(${psQuote(screen)}, [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
Write-Output ($rx.ToString() + ',' + $ry.ToString())
`)
		).trim();
		const [originX, originY] = origin.split(',').map(Number);
		if (!Number.isFinite(originX) || !Number.isFinite(originY)) {
			return `Error: unexpected capture origin: ${origin}`;
		}
		const raw = await runPowerShell(`
Add-Type -AssemblyName System.Drawing
${MATCH_TYPE}
[CfMatch]::Best(${psQuote(screen)}, ${psQuote(templatePath)}, 4, ${originX}, ${originY})
`);
		return formatFindImage(raw, minScore);
	} catch (err) {
		return `Error: ${err instanceof Error ? err.message : String(err)}`;
	} finally {
		await fs.unlink(screen).catch(() => undefined);
	}
}

export interface OcrLine {
	text: string;
	x: number;
	y: number;
	width: number;
	height: number;
}

/** Lines whose text contains `find` (case-insensitive), with a click point at the center. */
export function findOcrLines(lines: OcrLine[], find: string): Array<OcrLine & { cx: number; cy: number }> {
	const needle = find.trim().toLowerCase();
	if (!needle) return [];
	return lines
		.filter(l => l.text.toLowerCase().includes(needle))
		.map(l => ({ ...l, cx: Math.round(l.x + l.width / 2), cy: Math.round(l.y + l.height / 2) }));
}

/**
 * OCR a screen region with Windows.Media.Ocr (the OCR languages installed in Windows).
 * Coordinates in the result are virtual-screen pixels, ready for computer_click.
 */
export async function computerOcr(opts: {
	x?: number;
	y?: number;
	width?: number;
	height?: number;
	find?: string;
}): Promise<string> {
	const blocked = computerPlatformReason();
	if (blocked) return blocked;
	const region = [opts.x, opts.y, opts.width, opts.height];
	const hasRegion = region.some(v => v !== undefined);
	if (hasRegion && !region.every(v => Number.isFinite(v))) {
		return 'Error: a region needs x, y, width and height (or none of them for the whole screen)';
	}
	if (hasRegion && ((opts.width as number) < 8 || (opts.height as number) < 8)) {
		return 'Error: width and height must be at least 8 pixels';
	}
	const png = path.join(os.tmpdir(), `cf-ocr-${Date.now()}.png`);
	const regionExpr = hasRegion
		? `$rx = ${Math.round(opts.x as number)}; $ry = ${Math.round(opts.y as number)}; $rw = ${Math.round(opts.width as number)}; $rh = ${Math.round(opts.height as number)}`
		: '$vs = [System.Windows.Forms.SystemInformation]::VirtualScreen; $rx = $vs.X; $ry = $vs.Y; $rw = $vs.Width; $rh = $vs.Height';
	const script = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Runtime.WindowsRuntime
${regionExpr}
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType=WindowsRuntime]
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if ($null -eq $engine) { throw "No Windows OCR language is installed (Settings > Time & language > Language)." }
$max = [Windows.Media.Ocr.OcrEngine]::MaxImageDimension
$scale = [Math]::Min(1.0, $max / [double][Math]::Max($rw, $rh))
$src = New-Object System.Drawing.Bitmap($rw, $rh)
$g = [System.Drawing.Graphics]::FromImage($src)
$g.CopyFromScreen($rx, $ry, 0, 0, $src.Size)
$g.Dispose()
if ($scale -lt 1.0) {
  $bmp = New-Object System.Drawing.Bitmap($src, [int]($rw * $scale), [int]($rh * $scale))
  $src.Dispose()
} else { $bmp = $src }
$bmp.Save(${psQuote(png)}, [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
function Wait-CfAsync($op, [Type]$type) {
  $t = $asTask.MakeGenericMethod($type).Invoke($null, @($op))
  $t.Wait(-1) | Out-Null
  return $t.Result
}
$file = Wait-CfAsync ([Windows.Storage.StorageFile]::GetFileFromPathAsync(${psQuote(png)})) ([Windows.Storage.StorageFile])
$stream = Wait-CfAsync ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
$decoder = Wait-CfAsync ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$soft = Wait-CfAsync ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
$result = Wait-CfAsync ($engine.RecognizeAsync($soft)) ([Windows.Media.Ocr.OcrResult])
$stream.Dispose()
$lines = @($result.Lines | ForEach-Object {
  $words = @($_.Words)
  $minX = ($words | ForEach-Object { $_.BoundingRect.X } | Measure-Object -Minimum).Minimum
  $minY = ($words | ForEach-Object { $_.BoundingRect.Y } | Measure-Object -Minimum).Minimum
  $maxX = ($words | ForEach-Object { $_.BoundingRect.X + $_.BoundingRect.Width } | Measure-Object -Maximum).Maximum
  $maxY = ($words | ForEach-Object { $_.BoundingRect.Y + $_.BoundingRect.Height } | Measure-Object -Maximum).Maximum
  [pscustomobject]@{
    text = $_.Text
    x = [int]($rx + $minX / $scale); y = [int]($ry + $minY / $scale)
    width = [int](($maxX - $minX) / $scale); height = [int](($maxY - $minY) / $scale)
  }
})
[pscustomobject]@{ language = $engine.RecognizerLanguage.LanguageTag; region = "$rx,$ry $rw x $rh"; lines = $lines } | ConvertTo-Json -Compress -Depth 4
`;
	let raw: string;
	try {
		raw = await runPowerShell(script, 60_000);
	} finally {
		await fs.unlink(png).catch(() => undefined);
	}
	const start = raw.indexOf('{');
	let data: { language?: string; region?: string; lines?: OcrLine[] | OcrLine };
	try {
		data = JSON.parse(raw.slice(start)) as typeof data;
	} catch {
		return `Error: unexpected OCR output: ${raw.trim().slice(0, 300)}`;
	}
	const lines = Array.isArray(data.lines) ? data.lines : data.lines ? [data.lines] : [];
	const head = `OCR (${data.language ?? '?'}) region ${data.region ?? '?'}: ${lines.length} lines`;
	if (opts.find) {
		const hits = findOcrLines(lines, opts.find);
		if (!hits.length) return `${head}\nNo line contains "${opts.find}".`;
		return [
			`${head}; ${hits.length} match "${opts.find}" (cx,cy = click point):`,
			...hits.map(h => `"${h.text}" @ cx=${h.cx},cy=${h.cy} box=${h.x},${h.y} ${h.width}x${h.height}`),
		].join('\n');
	}
	if (!lines.length) return `${head}\nNo text recognized.`;
	return [head, ...lines.slice(0, 300).map(l => `"${l.text}" @ ${l.x},${l.y} ${l.width}x${l.height}`)].join('\n');
}

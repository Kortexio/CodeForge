/**
 * browser_* uses the Playwright Chromium that ships with the CodeForge extension.
 */
jest.mock('vscode', () => require('../support/vscodeFsMock'));

import * as fs from 'fs';
import * as path from 'path';
import { crc32, deflateSync } from 'zlib';
import { browserKey, browserMouse, browserNavigate, browserScreenshot } from '../../extensions/codeforge/src/browser/agent';
import { describeScreenshotPng } from '../../extensions/codeforge/src/browser/frameStats';
import { consumePendingVision } from '../../extensions/codeforge/src/browser/visionHandoff';
import {
	chromiumInstallSpec,
	extensionPackageDir,
	packageDirFromModuleDir,
	resetBrowserSession,
	setPlaywrightLoaderForTests,
	type PageLike,
} from '../../extensions/codeforge/src/browser/session';
import { isCanvasScreenshotPunt, isUserInputPunt } from '../../extensions/codeforge/src/agent/nudges';

function pngChunk(type: string, data: Buffer): Buffer {
	const len = Buffer.alloc(4);
	len.writeUInt32BE(data.length);
	const name = Buffer.from(type);
	const crc = Buffer.alloc(4);
	crc.writeUInt32BE(crc32(Buffer.concat([name, data])) >>> 0);
	return Buffer.concat([len, name, data, crc]);
}

/** 8-bit RGB PNG, filter None. Used to prove the frame readout is not a canned sentence. */
function rgbPng(
	width: number,
	height: number,
	rgb: (x: number, y: number) => [number, number, number]
): Buffer {
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = 8;
	ihdr[9] = 2;
	const raw = Buffer.alloc(height * (1 + width * 3));
	let o = 0;
	for (let y = 0; y < height; y++) {
		raw[o++] = 0;
		for (let x = 0; x < width; x++) {
			const [r, g, b] = rgb(x, y);
			raw[o++] = r;
			raw[o++] = g;
			raw[o++] = b;
		}
	}
	return Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		pngChunk('IHDR', ihdr),
		pngChunk('IDAT', deflateSync(raw)),
		pngChunk('IEND', Buffer.alloc(0)),
	]);
}

function fakePage(): PageLike & {
	gotoUrl?: string;
	keys: string[];
	clicks: string[];
	focused: boolean;
	canvasClicks: number;
} {
	const page = {
		gotoUrl: '',
		keys: [] as string[],
		clicks: [] as string[],
		focused: false,
		canvasClicks: 0,
		goto: async (url: string) => {
			page.gotoUrl = url;
		},
		title: async () => 'Trap Gunner Clone',
		url: () => page.gotoUrl || 'about:blank',
		content: async () => '<canvas></canvas>',
		innerText: async () => 'canvas',
		click: async () => undefined,
		fill: async () => undefined,
		screenshot: async () =>
			rgbPng(8, 4, (x, _y) => (x < 4 ? [0, 0, 0] : [255, 255, 255])),
		close: async () => undefined,
		on: () => undefined,
		hover: async () => undefined,
		keyboard: {
			press: async (key: string) => {
				page.keys.push(`press:${key}`);
			},
			down: async (key: string) => {
				page.keys.push(`down:${key}`);
			},
			up: async (key: string) => {
				page.keys.push(`up:${key}`);
			},
		},
		mouse: {
			click: async (x: number, y: number) => {
				page.clicks.push(`${x},${y}`);
			},
			move: async () => undefined,
			down: async () => undefined,
			up: async () => undefined,
			wheel: async () => undefined,
		},
		locator: () => ({
			focus: async () => {
				page.focused = true;
			},
			click: async () => {
				page.focused = true;
				page.canvasClicks += 1;
			},
		}),
	};
	return page;
}

describe('CodeForge Playwright browser', () => {
	afterEach(async () => {
		await resetBrowserSession();
		setPlaywrightLoaderForTests(undefined);
		consumePendingVision();
	});

	function installFake() {
		const page = fakePage();
		setPlaywrightLoaderForTests(async () => ({
			chromium: {
				launch: async () => ({
					newPage: async () => page,
					close: async () => undefined,
				}),
			},
		}));
		return page;
	}

	it('rewrites 127.0.0.1 to localhost and does not ask the user to open the URL', async () => {
		const page = installFake();
		const body = await browserNavigate('http://127.0.0.1:5173/');
		expect(page.gotoUrl).toBe('http://localhost:5173/');
		expect(body).toContain('Trap Gunner Clone');
		expect(body).toContain('After (page state');
		expect(body).not.toContain('enableChatTools');
		expect(body).not.toContain('npm i playwright');
	});

	it('screenshot returns canvas pixels and says the text snapshot is not the frame', async () => {
		installFake();
		await browserNavigate('http://localhost:5173/');
		const body = await browserScreenshot('sess-canvas');
		expect(body).toContain('Visual frame 8x4');
		expect(body).toMatch(/50% of sampled pixels differ/);
		expect(body).toContain('Canvas, WebGL and 2D canvas pixels are in the screenshot image');
		expect(body).toContain('Do not ask the user to open the URL');
		expect(body).toContain('Do not reply blocked');
		expect(body).not.toContain('UI UNCHANGED');
		const shot = consumePendingVision();
		expect(shot?.startsWith('data:image/png;base64,')).toBe(true);
		const saved = body.match(/ at (.+)$/m)?.[1];
		expect(saved && fs.existsSync(saved)).toBe(true);
		if (saved) fs.unlinkSync(saved);
	});

	it('installs Chromium from the extension package, not the user workspace', () => {
		const spec = chromiumInstallSpec();
		expect(spec.cwd).toBe(extensionPackageDir());
		expect(spec.cwd.replace(/\\/g, '/')).toMatch(/extensions\/codeforge$/);
		expect(spec.args[0].replace(/\\/g, '/')).toMatch(/node_modules\/playwright\/cli\.js$/);
		expect(spec.args.slice(1)).toEqual(['install', 'chromium']);
		expect(spec.env.ELECTRON_RUN_AS_NODE).toBe('1');
		expect(spec.env.PLAYWRIGHT_BROWSERS_PATH).toBe('0');
		expect(spec.cwd).not.toBe(process.cwd());
		expect(packageDirFromModuleDir(path.join('extensions', 'codeforge', 'dist')).replace(/\\/g, '/')).toMatch(/extensions\/codeforge$/);
		expect(packageDirFromModuleDir(path.join('extensions', 'codeforge', 'out', 'browser')).replace(/\\/g, '/')).toMatch(/extensions\/codeforge$/);
		const pkg = JSON.parse(
			fs.readFileSync(path.join(extensionPackageDir(), 'package.json'), 'utf8')
		) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
		expect(pkg.dependencies?.playwright).toBeTruthy();
		expect(pkg.devDependencies?.playwright).toBeUndefined();
	});

	it('sends Enter and WASD through Playwright and clicks the canvas in pixels', async () => {
		const page = installFake();
		const enter = await browserKey('enter');
		const held = await browserKey('w', { action: 'hold', holdMs: 0 });
		const click = await browserMouse({ action: 'click', x: 320, y: 240 });
		expect(page.focused).toBe(true);
		expect(page.canvasClicks).toBe(2);
		expect(page.keys).toEqual(['down:Enter', 'up:Enter', 'down:w', 'up:w']);
		expect(page.clicks).toEqual(['320,240']);
		for (const body of [enter, held, click]) {
			expect(body).not.toContain('UI UNCHANGED');
			expect(body).toContain('browser_screenshot');
		}
		expect(enter).toContain('Key press Enter');
		expect(held).toContain('Held w for 0 ms');
	});

	it('reads a real PNG grid and rejects the canvas punt that sends the user to the browser', () => {
		const described = describeScreenshotPng(
			rgbPng(8, 4, (x, _y) => (x < 4 ? [0, 0, 0] : [255, 255, 255]))
		);
		expect(described).toContain('Visual frame 8x4');
		expect(described).not.toContain('open the URL in your browser');
		const reason =
			'O browser tool não está capturando o estado visual corretamente porque o jogo usa canvas elements para renderização. Para testar visualmente o jogo, você precisa abrir http://localhost:5175/ no seu navegador e interagir diretamente.';
		expect(isCanvasScreenshotPunt(reason)).toBe(true);
		expect(isCanvasScreenshotPunt('TypeError in main.ts, the build is red')).toBe(false);
		expect(
			isUserInputPunt(
				'O usuário precisa clicar no canvas antes de usar WASD. Isso é um problema de UX, não de código.'
			)
		).toBe(true);
		expect(isUserInputPunt('P1 moved after browser_key held d')).toBe(false);
	});
});

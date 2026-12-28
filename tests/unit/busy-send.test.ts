import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { normalizeBusySend, readBusySend } from '../../extensions/codeforge/src/agent/busySend';
import { resetAiPrefsCache, writeAiPrefs } from '../../extensions/codeforge/src/settings/agentPrefs';
import { getChatViewHtml } from '../../extensions/codeforge/src/views/chatViewHtml';

const html = getChatViewHtml({
	cspSource: 'vscode-resource:',
	cspNonce: 'test',
	markedJs: '',
	hljsJs: '',
	dompurifyJs: '',
	hljsCss: '',
	katexJs: '',
	katexCss: '',
	katexAutoRenderJs: '',
	mermaidJs: '',
});

describe('busy send setting', () => {
	let home = '';
	let prevHome: string | undefined;

	beforeEach(() => {
		prevHome = process.env.CODEFORGE_HOME;
		home = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-busy-'));
		process.env.CODEFORGE_HOME = home;
		resetAiPrefsCache();
	});

	afterEach(() => {
		resetAiPrefsCache();
		if (prevHome === undefined) delete process.env.CODEFORGE_HOME;
		else process.env.CODEFORGE_HOME = prevHome;
		fs.rmSync(home, { recursive: true, force: true });
	});

	it('defaults unknown values to queue', () => {
		expect(normalizeBusySend(undefined)).toBe('queue');
		expect(normalizeBusySend('later')).toBe('queue');
		expect(normalizeBusySend('steer')).toBe('steer');
		expect(normalizeBusySend('interrupt')).toBe('interrupt');
	});

	it('reads steer from prefs', async () => {
		expect(readBusySend()).toBe('queue');
		await writeAiPrefs({ busySend: 'steer' });
		resetAiPrefsCache();
		expect(readBusySend()).toBe('steer');
	});

	it('exposes queue, steer, and interrupt on the Agent settings tab', () => {
		const panel = fs.readFileSync(
			path.resolve(__dirname, '../../extensions/codeforge/src/settings/aiSettingsPanel.ts'),
			'utf8'
		);
		expect(panel).toContain('id="agentBusySend"');
		expect(panel).toContain('value="queue"');
		expect(panel).toContain('value="steer"');
		expect(panel).toContain('value="interrupt"');
		expect(panel).toContain('busySend:');
	});

	it('sends a busy Enter through the host setting and keeps Ctrl+Enter as steer', () => {
		expect(html).toContain("type: kind === 'steer' ? 'steer' : 'busyMessage'");
		expect(html).toContain("else if (busy) steerOrFollow('busy')");
		expect(html).toContain('msg.busySend');
		expect(html).toContain('Enter steers this turn');
		expect(html).toContain('Enter stops the agent and sends');
		const chat = fs.readFileSync(
			path.resolve(__dirname, '../../extensions/codeforge/src/views/chatView.ts'),
			'utf8'
		);
		expect(chat).toContain('readBusySend()');
		expect(chat).toContain("case 'busyMessage'");
		expect(chat).toContain('interruptAfterCancel');
	});
});

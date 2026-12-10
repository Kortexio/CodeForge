/**
 * browser_navigate drives the in-IDE browser tools. It does not launch Chromium.
 */
jest.mock('vscode', () => require('../support/vscodeFsMock'));

import * as fs from 'fs';
import * as path from 'path';
import { browserNavigate } from '../../extensions/codeforge/src/browser/agent';
import { setWorkbenchInvokerForTests } from '../../extensions/codeforge/src/browser/workbenchBridge';

describe('in-IDE browser bridge', () => {
	afterEach(() => {
		setWorkbenchInvokerForTests(undefined);
	});

	it('rewrites 127.0.0.1 to localhost and recovers page id from list_browser_pages', async () => {
		const calls: string[] = [];
		setWorkbenchInvokerForTests(async (name, input) => {
			calls.push(name);
			if (name === 'open_browser_page') {
				expect(input.url).toBe('http://localhost:5173/');
				return 'Opened a tab';
			}
			if (name === 'list_browser_pages') {
				return '- [page-recovered] App (http://localhost:5173/) (active)';
			}
			if (name === 'read_page') {
				expect(input.pageId).toBe('page-recovered');
				return [
					'Page Title: App',
					'URL: http://localhost:5173/',
					'Recent events:',
					'- [t] (pageError) TypeError: Cannot read properties of undefined (reading \'timerA\')',
					'Snapshot:',
					'canvas',
				].join('\n');
			}
			throw new Error(`unexpected tool ${name}`);
		});
		const body = await browserNavigate('http://127.0.0.1:5173/');
		expect(calls).toEqual(['open_browser_page', 'list_browser_pages', 'read_page']);
		expect(body).toContain('Issues (local app)');
		expect(body).toContain('timerA');
	});

	it('browser_navigate calls open_browser_page and read_page, not chromium.launch', async () => {
		const calls: string[] = [];
		setWorkbenchInvokerForTests(async (name, input) => {
			calls.push(name);
			if (name === 'open_browser_page') {
				expect(input.url).toBe('http://localhost:5174/');
				return 'Page ID: page-1\n\nSummary:\nhttp://localhost:5174/';
			}
			if (name === 'read_page') {
				expect(input.pageId).toBe('page-1');
				return 'http://localhost:5174/\nTitle: App\nhello';
			}
			throw new Error(`unexpected tool ${name}`);
		});
		const body = await browserNavigate('http://localhost:5174/');
		expect(calls).toEqual(['open_browser_page', 'read_page']);
		expect(body).toContain('After (page state');
		expect(body).not.toContain('chromium.launch');

		const agentSrc = fs.readFileSync(
			path.join(__dirname, '../../extensions/codeforge/src/browser/agent.ts'),
			'utf8'
		);
		const sessionSrc = fs.readFileSync(
			path.join(__dirname, '../../extensions/codeforge/src/browser/session.ts'),
			'utf8'
		);
		expect(agentSrc).not.toContain('chromium.launch');
		expect(sessionSrc).not.toContain('chromium.launch');
	});

	it('does not treat MCP-only vscode.lm.tools as missing in-IDE browser tools', async () => {
		const bridge = fs.readFileSync(
			path.join(__dirname, '../../extensions/codeforge/src/browser/workbenchBridge.ts'),
			'utf8'
		);
		expect(bridge).not.toMatch(/names\.size > 0 && !names\.has\(name\)/);
		expect(bridge).toContain('when MCP tools fill the list');
	});
});

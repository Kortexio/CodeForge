jest.mock('vscode', () => require('../support/vscodeFsMock'));

import {
	ensurePage,
	resetBrowserSession,
	setPlaywrightLoaderForTests,
	type PageLike,
} from '../../extensions/codeforge/src/browser/session';

function livePage(label: string): PageLike & { closed: boolean } {
	const page = {
		closed: false,
		goto: async () => undefined,
		title: async () => {
			if (page.closed) throw new Error('Target page, context or browser has been closed');
			return label;
		},
		url: () => {
			if (page.closed) throw new Error('Target page, context or browser has been closed');
			return 'about:blank';
		},
		content: async () => '<html></html>',
		innerText: async () => '',
		click: async () => undefined,
		fill: async () => undefined,
		screenshot: async () => Buffer.alloc(0),
		close: async () => {
			page.closed = true;
		},
	};
	return page;
}

describe('browser relaunch', () => {
	afterEach(async () => {
		await resetBrowserSession();
		setPlaywrightLoaderForTests(undefined);
	});

	it('relaunches Chromium when the page is already closed', async () => {
		let launches = 0;
		let current = livePage('first');
		setPlaywrightLoaderForTests(async () => ({
			chromium: {
				launch: async () => {
					launches += 1;
					current = livePage(`launch-${launches}`);
					return {
						newPage: async () => current,
						close: async () => undefined,
						isConnected: () => !current.closed,
					};
				},
			},
		}));

		const first = await ensurePage(true);
		expect(await first.title()).toBe('launch-1');
		current.closed = true;
		const second = await ensurePage(true);
		expect(launches).toBe(2);
		expect(await second.title()).toBe('launch-2');
		expect(second).not.toBe(first);
	});
});

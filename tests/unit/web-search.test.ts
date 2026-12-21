import {
	isSearchChallenge,
	parseDuckDuckGoHtml,
	webSearch,
} from '../../extensions/codeforge/src/agent/webTools';

const CHALLENGE = `
<html><body>
<div class="anomaly-modal">Unfortunately, bots use DuckDuckGo too.</div>
<form class="challenge-form"></form>
</body></html>
`;

const RESULTS = `
<html><body>
<a class="result__a" href="https://example.com/docs">Example docs</a>
<a class="result__snippet">Public documentation for the API.</a>
</body></html>
`;

function htmlResponse(body: string): Response {
	return {
		ok: true,
		status: 200,
		text: async () => body,
		json: async () => ({}),
	} as unknown as Response;
}

describe('web_search', () => {
	it('treats a DuckDuckGo challenge as an error, never No results', async () => {
		expect(isSearchChallenge(CHALLENGE)).toBe(true);
		expect(parseDuckDuckGoHtml(CHALLENGE)).toEqual([]);
		const result = await webSearch('codeforge agent', 5, {
			fetchImpl: (async () => htmlResponse(CHALLENGE)) as typeof fetch,
			browserHtml: async () => CHALLENGE,
		});
		expect(result.startsWith('Error:')).toBe(true);
		expect(result).not.toMatch(/No results/);
	});

	it('parses result HTML and can fall back to the browser page', async () => {
		const parsed = parseDuckDuckGoHtml(RESULTS);
		expect(parsed[0]?.title).toBe('Example docs');
		expect(parsed[0]?.url).toBe('https://example.com/docs');

		const fromFetch = await webSearch('example docs', 5, {
			fetchImpl: (async () => htmlResponse(RESULTS)) as typeof fetch,
			browserHtml: async () => {
				throw new Error('browser should not run when HTML already has results');
			},
		});
		expect(fromFetch).toContain('Example docs');
		expect(fromFetch).toContain('https://example.com/docs');

		const fromBrowser = await webSearch('example docs', 5, {
			fetchImpl: (async () => htmlResponse(CHALLENGE)) as typeof fetch,
			browserHtml: async () => RESULTS,
		});
		expect(fromBrowser).toContain('Example docs');
		expect(fromBrowser).not.toMatch(/No results/);
	});
});

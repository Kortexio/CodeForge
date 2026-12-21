/**
 * Native web_search / web_fetch — no curl required.
 */

const MAX_FETCH_CHARS = 40_000;
const MAX_SEARCH_RESULTS = 8;

export interface WebSearchHit {
	title: string;
	url: string;
	snippet: string;
}

export interface WebSearchDeps {
	fetchImpl?: typeof fetch;
	browserHtml?: (url: string) => Promise<string>;
}

/** Block non-http(s) and link-local metadata. Localhost stays allowed for the app under test. */
export function webFetchBlockedReason(raw: string): string | null {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		return 'Error: invalid URL';
	}
	if (url.protocol !== 'http:' && url.protocol !== 'https:') {
		return 'Error: only http and https URLs are allowed';
	}
	const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
	if (host === 'metadata.google.internal' || host.startsWith('169.254.')) {
		return 'Error: link-local and metadata hosts are blocked';
	}
	return null;
}

function readableHtml(html: string): string {
	const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '';
	const main =
		/<main[^>]*>([\s\S]*?)<\/main>/i.exec(html)?.[1] ??
		/<article[^>]*>([\s\S]*?)<\/article>/i.exec(html)?.[1] ??
		html;
	const body = stripTags(main);
	const heading = stripTags(title);
	return heading ? `${heading}\n\n${body}` : body;
}

function stripTags(html: string): string {
	return html
		.replace(/<script[\s\S]*?<\/script>/gi, ' ')
		.replace(/<style[\s\S]*?<\/style>/gi, ' ')
		.replace(/<[^>]+>/g, ' ')
		.replace(/&nbsp;/g, ' ')
		.replace(/&amp;/g, '&')
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&quot;/g, '"')
		.replace(/&#39;/g, "'")
		.replace(/\s+/g, ' ')
		.trim();
}

function decodeDuckUrl(raw: string): string {
	try {
		const u = new URL(raw, 'https://duckduckgo.com');
		const uddg = u.searchParams.get('uddg');
		if (uddg) return decodeURIComponent(uddg);
		return raw.startsWith('http') ? raw : `https://duckduckgo.com${raw}`;
	} catch {
		return raw;
	}
}

/** DuckDuckGo bot-challenge pages have no result links. */
export function isSearchChallenge(html: string): boolean {
	const text = html.toLowerCase();
	return (
		text.includes('anomaly-modal') ||
		text.includes('bots use duckduckgo') ||
		text.includes('unfortunately, bots') ||
		text.includes('challenge-form') ||
		text.includes('please complete the following challenge') ||
		(text.includes('anomaly') && text.includes('detected'))
	);
}

export function parseDuckDuckGoHtml(html: string, maxResults = MAX_SEARCH_RESULTS): WebSearchHit[] {
	const hits: WebSearchHit[] = [];
	const limit = Math.min(20, Math.max(1, maxResults));
	const re =
		/<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:class="result__snippet"[^>]*>([\s\S]*?)<\/(?:a|td|div)>)?/gi;
	let m: RegExpExecArray | null;
	while ((m = re.exec(html)) && hits.length < limit) {
		const href = decodeDuckUrl(m[1]);
		const title = stripTags(m[2]).slice(0, 200);
		const snippet = stripTags(m[3] ?? '').slice(0, 280);
		if (!title || !href.startsWith('http')) continue;
		hits.push({ title, url: href, snippet });
	}
	if (!hits.length) {
		const loose = /<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
		while ((m = loose.exec(html)) && hits.length < limit) {
			const href = decodeDuckUrl(m[1]);
			const title = stripTags(m[2]).slice(0, 200);
			if (!title || !href.startsWith('http')) continue;
			hits.push({ title, url: href, snippet: '' });
		}
	}
	if (!hits.length) {
		const anchors = /<a[^>]+href="(https?:\/\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
		while ((m = anchors.exec(html)) && hits.length < limit) {
			const href = decodeDuckUrl(m[1]);
			const title = stripTags(m[2]).slice(0, 200);
			if (!title || title.length < 3) continue;
			if (/duckduckgo\.com|javascript:/i.test(href)) continue;
			if (!href.startsWith('http')) continue;
			hits.push({ title, url: href, snippet: '' });
		}
	}
	return hits;
}

function formatHits(query: string, hits: WebSearchHit[]): string {
	return [
		`Web search: ${query}`,
		'',
		...hits.map((h, i) => `${i + 1}. ${h.title}\n   ${h.url}\n   ${h.snippet}`),
	].join('\n');
}

async function defaultBrowserHtml(url: string): Promise<string> {
	const { ensurePage } = await import('../browser/session');
	const { browserHeadless } = await import('../browser/agent');
	const page = await ensurePage(browserHeadless());
	await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 25_000 });
	return page.content();
}

async function instantAnswer(
	query: string,
	fetchImpl: typeof fetch
): Promise<string | undefined> {
	const ia = await fetchImpl(
		`https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`,
		{ signal: AbortSignal.timeout(15_000) }
	);
	if (!ia.ok) return undefined;
	const data = (await ia.json()) as {
		AbstractText?: string;
		AbstractURL?: string;
		RelatedTopics?: Array<{ Text?: string; FirstURL?: string }>;
	};
	const lines: string[] = [`Web search: ${query}`, ''];
	if (data.AbstractText) {
		lines.push(`Summary: ${data.AbstractText}`);
		if (data.AbstractURL) lines.push(`URL: ${data.AbstractURL}`);
		lines.push('');
	}
	for (const t of data.RelatedTopics ?? []) {
		if (t.Text && t.FirstURL) lines.push(`- ${t.Text}\n  ${t.FirstURL}`);
	}
	return lines.length > 2 ? lines.join('\n') : undefined;
}

/** DuckDuckGo HTML results (no API key). Challenge pages are errors, never "No results". */
export async function webSearch(
	query: string,
	maxResults = MAX_SEARCH_RESULTS,
	deps: WebSearchDeps = {}
): Promise<string> {
	const q = String(query ?? '').trim();
	if (!q) return 'Error: query is required';
	const fetchImpl = deps.fetchImpl ?? fetch;
	const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`;
	let html = '';
	try {
		const res = await fetchImpl(url, {
			headers: {
				'User-Agent': 'CodeForgeAgent/0.1 (compatible; +https://github.com/Kortexio/CodeForge)',
				Accept: 'text/html',
			},
			signal: AbortSignal.timeout(20_000),
		});
		if (!res.ok) return `Error: web_search HTTP ${res.status}`;
		html = await res.text();
	} catch (err) {
		return `Error: web_search failed: ${err instanceof Error ? err.message : String(err)}`;
	}

	let hits = isSearchChallenge(html) ? [] : parseDuckDuckGoHtml(html, maxResults);
	let challenge = isSearchChallenge(html);
	if (!hits.length) {
		try {
			const browserHtml = await (deps.browserHtml ?? defaultBrowserHtml)(url);
			if (isSearchChallenge(browserHtml)) {
				return 'Error: web_search blocked by a DuckDuckGo challenge page.';
			}
			hits = parseDuckDuckGoHtml(browserHtml, maxResults);
			challenge = false;
		} catch (err) {
			if (challenge) {
				return `Error: web_search blocked by a DuckDuckGo challenge page (${err instanceof Error ? err.message : String(err)}).`;
			}
		}
	}
	if (hits.length) return formatHits(q, hits);
	if (challenge) return 'Error: web_search blocked by a DuckDuckGo challenge page.';
	try {
		const ia = await instantAnswer(q, fetchImpl);
		if (ia) return ia;
	} catch {
		/* fall through */
	}
	return `No results for: ${q}`;
}

export async function webFetch(urlArg: string, maxChars = MAX_FETCH_CHARS): Promise<string> {
	const url = String(urlArg ?? '').trim();
	const blocked = webFetchBlockedReason(url);
	if (blocked) return blocked;
	const res = await fetch(url, {
		headers: {
			'User-Agent': 'CodeForgeAgent/0.1',
			Accept: 'text/html,application/xhtml+xml,application/xml,application/json;q=0.9,*/*;q=0.8',
		},
		redirect: 'follow',
		signal: AbortSignal.timeout(25_000),
	});
	const ctype = res.headers.get('content-type') ?? '';
	const buf = Buffer.from(await res.arrayBuffer());
	if (!res.ok) {
		return `Error: HTTP ${res.status} ${res.statusText}\n${buf.toString('utf8').slice(0, 2000)}`;
	}
	let text = buf.toString('utf8');
	if (/html/i.test(ctype) || /^\s*</.test(text)) {
		text = readableHtml(text);
	}
	const limit = Math.min(MAX_FETCH_CHARS, Math.max(1000, maxChars));
	if (text.length > limit) {
		text = text.slice(0, limit) + `\n…[clipped ${text.length - limit} chars]`;
	}
	return [`URL: ${url}`, `Status: ${res.status}`, `Content-Type: ${ctype || 'unknown'}`, '', text].join('\n');
}

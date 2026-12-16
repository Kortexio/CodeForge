/**
 * Cursor-style browser observe helpers: action success ≠ expected outcome.
 * Compare page state before/after; the model must see the post-action world.
 */

export type PageState = {
	url: string;
	title: string;
	text: string;
	/** Console errors/warnings, page errors, and failed requests collected since navigation. */
	issues?: string;
};

/** Stable fingerprint for "did the UI change?" (not cryptographic). */
export function pageStateFingerprint(state: PageState): string {
	const body = state.text.replace(/\s+/g, ' ').trim().slice(0, 2500);
	const issues = (state.issues ?? '').replace(/\s+/g, ' ').trim().slice(0, 500);
	return `${state.url}\n${state.title}\n${issues}\n${body}`;
}

export function pageStateChanged(before: PageState, after: PageState): boolean {
	return pageStateFingerprint(before) !== pageStateFingerprint(after);
}

export function isLocalAppUrl(url: string): boolean {
	return /localhost|127\.0\.0\.1|\[::1\]/i.test(url);
}

/**
 * Vite and most Node servers bind `localhost` (dual-stack). Navigating to
 * `127.0.0.1` on the same port often yields ERR_CONNECTION_REFUSED.
 */
export function preferLoopbackHostname(url: string): string {
	try {
		const parsed = new URL(url);
		if (parsed.hostname === '127.0.0.1' || parsed.hostname === '::1') {
			parsed.hostname = 'localhost';
			return parsed.href;
		}
	} catch {
		/* keep original */
	}
	return url;
}

const FAVICON_RE = /favicon\.ico/i;
const DEPRECATION_RE = /deprecat/i;

/** Console/pageerror/requestfailed lines from a Playwright `getSummary` or After-state. */
export function collectIssueLinesFromSummary(summary: string): string {
	const lines: string[] = [];
	const seen = new Set<string>();
	const push = (raw: string) => {
		const t = raw.replace(/^- /, '').trim();
		if (!t || seen.has(t)) return;
		seen.add(t);
		lines.push(t);
	};
	const block = summary.match(/Issues(?: \(local app\))?:\n((?:[ \t]*- .+\n?)+)/i);
	if (block) {
		for (const raw of block[1].split('\n')) {
			if (raw.trim()) push(raw);
		}
	}
	const recent = summary.match(/Recent events:\n((?:[ \t]*- .+\n?)+)/i);
	if (recent) {
		for (const raw of recent[1].split('\n')) {
			if (raw.trim()) push(raw);
		}
	}
	if (/ERR_CONNECTION_REFUSED/i.test(summary)) {
		push('requestfailed: ERR_CONNECTION_REFUSED');
	}
	return lines.join('\n');
}

/**
 * Copilot playwright-cli / Cursor verify-in-browser: console errors, pageerror,
 * and failed requests fail the check. Favicon 404 and deprecation warnings do not.
 */
export function blockingRuntimeIssueLines(issues: string, url = ''): string[] {
	if (!issues.trim()) return [];
	if (url && !isLocalAppUrl(url)) return [];
	const out: string[] = [];
	for (const raw of issues.split('\n')) {
		const t = raw.replace(/^- /, '').trim();
		if (!t) continue;
		if (FAVICON_RE.test(t) || DEPRECATION_RE.test(t)) continue;
		const warningOnly = /\[warning\]|\(console\).*warning|console: warning/i.test(t);
		const isError =
			/pageError|pageerror|TypeError|\[error\]|requestFailed|requestfailed|ERR_CONNECTION_REFUSED|console: error/i.test(
				t
			);
		if (warningOnly && !isError) continue;
		if (isError) out.push(t);
	}
	return out;
}

export function formatPageState(state: PageState, maxChars = 6000): string {
	const text =
		state.text.length > maxChars ? `${state.text.slice(0, maxChars)}\n…[clipped]` : state.text;
	const issues = state.issues?.trim() ?? '';
	const local = isLocalAppUrl(state.url);
	const issueBlock = issues
		? `${local ? 'Issues (local app)' : 'Issues'}:\n${issues}\n\n`
		: '';
	if (local && issues) {
		return `${issueBlock}URL: ${state.url}\nTitle: ${state.title}\n\n${text}`;
	}
	return `${issueBlock}URL: ${state.url}\nTitle: ${state.title}\n\n${text}`;
}

/**
 * Tool result after click/type/navigate: short verdict + after-state (source of truth).
 */
export function formatActionWithObservation(opts: {
	actionLine: string;
	before: PageState;
	after: PageState;
	/** When false, skip unchanged warning (e.g. navigate always shows after-state). */
	warnIfUnchanged?: boolean;
}): string {
	const changed = pageStateChanged(opts.before, opts.after);
	const warn = opts.warnIfUnchanged !== false;
	const lines = [opts.actionLine];
	if (changed) {
		lines.push('UI changed after action.');
	} else if (warn) {
		lines.push(
			'UI UNCHANGED after action — repeating the same selector will not help. Inspect page state / app code, or try a different action.'
		);
	} else {
		lines.push('Post-action page state:');
	}
	lines.push('', '### After (page state — source of truth)', formatPageState(opts.after));
	return lines.join('\n');
}

/** Appended to browser_screenshot. The a11y tree does not contain canvas pixels. */
export const CANVAS_FRAME_NOTE = [
	'Canvas, WebGL and 2D canvas pixels are in the screenshot image, not in the accessibility snapshot.',
	'A snapshot that only names a canvas element is normal and stays the same when the frame changes. It does not mean the capture failed.',
	'Do not ask the user to open the URL. Do not reply blocked for that reason.',
].join(' ');

/**
 * Cursor-style browser observe helpers.
 */
import {
	blockingRuntimeIssueLines,
	collectIssueLinesFromSummary,
	formatActionWithObservation,
	formatPageState,
	pageStateChanged,
	pageStateFingerprint,
	preferLoopbackHostname,
} from './observe';

function assert(cond: boolean, msg: string): void {
	if (!cond) throw new Error(msg);
}

const menu = {
	url: 'http://localhost:3000/',
	title: 'Game',
	text: 'INICIAR JOGO WASD mover',
};
const playing = {
	url: 'http://localhost:3000/',
	title: 'Game',
	text: 'Inimigos: 3 HP 100',
};

assert(pageStateChanged(menu, playing), 'menu → playing changes');
assert(!pageStateChanged(menu, { ...menu, text: '  INICIAR JOGO   WASD mover  ' }), 'whitespace-normalized same');
assert(pageStateFingerprint(menu).includes('INICIAR'), 'fingerprint carries text');

const unchanged = formatActionWithObservation({
	actionLine: 'Clicked button#start-btn.',
	before: menu,
	after: menu,
	warnIfUnchanged: true,
});
assert(/UI UNCHANGED/i.test(unchanged), 'unchanged warning');
assert(/### After/i.test(unchanged), 'after block');
assert(!/UI changed after action/i.test(unchanged), 'no false changed');

const changed = formatActionWithObservation({
	actionLine: 'Clicked button#start-btn.',
	before: menu,
	after: playing,
	warnIfUnchanged: true,
});
assert(/UI changed after action/i.test(changed), 'changed verdict');
assert(changed.includes('Inimigos'), 'after state in result');

assert(formatPageState(menu, 20).includes('…[clipped]') || formatPageState(menu, 20).length <= 80, 'clip');

assert(
	preferLoopbackHostname('http://127.0.0.1:5173/') === 'http://localhost:5173/',
	'127.0.0.1 → localhost'
);
assert(preferLoopbackHostname('http://localhost:5173/') === 'http://localhost:5173/', 'localhost stays');

const summaryWithError = [
	'Page Title: Game',
	'URL: http://localhost:5173/',
	'Recent events:',
	'- [2026-12-10T13:07:00.000Z] (pageError) TypeError: Cannot read properties of undefined (reading \'timerA\')',
	'- [2026-12-10T13:07:00.000Z] (console) [warning] Deprecation warning: something',
	'Snapshot:',
	'canvas',
].join('\n');
const collected = collectIssueLinesFromSummary(summaryWithError);
assert(collected.includes('timerA'), 'pageError collected');
const blocking = blockingRuntimeIssueLines(collected, 'http://localhost:5173/');
assert(blocking.some(l => /timerA/.test(l)), 'pageError blocks finish');
assert(!blocking.some(l => /Deprecation/.test(l)), 'deprecation warning does not block');
assert(
	blockingRuntimeIssueLines('- console: error: Failed to load resource: favicon.ico', 'http://localhost:5173/')
		.length === 0,
	'favicon does not block'
);
assert(
	blockingRuntimeIssueLines('- (pageError) TypeError: x', 'https://example.com/').length === 0,
	'remote URL does not gate'
);
assert(
	blockingRuntimeIssueLines(
		collectIssueLinesFromSummary('FAILED: Error: ERR_CONNECTION_REFUSED (-102) loading http://127.0.0.1:5173/'),
		'http://localhost/'
	).some(l => /CONNECTION_REFUSED/.test(l)),
	'refused navigate blocks finish'
);

console.log('observe.selftest: ok');

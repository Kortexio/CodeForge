/**
 * Prefix and prompt-cache totals for a headless bench run.
 *
 * The loop reports one record per model call. A pair counts only inside the same
 * `prefixRun` (one isolated loop). A new card, delegate child, or coach pass starts
 * a new run, so that boundary is not a prefix break.
 *
 * Cache tokens stay absent when the server did not report them. A missing field is
 * never treated as zero hits.
 */

const isNum = v => typeof v === 'number' && Number.isFinite(v);

/**
 * @param {Array<Record<string, unknown>>} modelCalls
 * @returns {Record<string, unknown>}
 */
export function summarizePrefixCache(modelCalls) {
	const calls = Array.isArray(modelCalls) ? modelCalls : [];
	let prefixPairs = 0;
	let prefixStablePairs = 0;
	let prefixBreaks = 0;
	let cacheKnownCalls = 0;
	let cacheUnknownCalls = 0;

	for (let i = 0; i < calls.length; i++) {
		const call = calls[i] || {};
		if (call.cacheKnown === true) cacheKnownCalls += 1;
		else if (call.cacheKnown === false) cacheUnknownCalls += 1;
		if (i === 0) continue;
		const prev = calls[i - 1] || {};
		if (!isNum(call.prefixRun) || !isNum(prev.prefixRun)) continue;
		if (call.prefixRun !== prev.prefixRun) continue;
		if (typeof call.prefixEqualsPrevious !== 'boolean') continue;
		prefixPairs += 1;
		if (call.prefixEqualsPrevious) prefixStablePairs += 1;
		else prefixBreaks += 1;
	}

	const out = {
		prefixPairs,
		prefixStablePairs,
		prefixBreaks,
		cacheKnownCalls,
		cacheUnknownCalls,
		prefixCacheCalls: calls.map(call => slimCall(call || {})),
	};

	const firstRun = calls.find(call => isNum(call?.prefixRun))?.prefixRun;
	const runCalls = isNum(firstRun) ? calls.filter(call => call?.prefixRun === firstRun) : calls;
	const call2 = runCalls[1];
	if (call2 && isNum(call2.promptTokens)) out.promptTokensCall2 = call2.promptTokens;
	if (call2 && call2.cacheKnown === true && isNum(call2.cachedTokens)) {
		out.cachedTokensCall2 = call2.cachedTokens;
	}
	if (call2 && call2.cacheKnown === false) out.cacheCall2Known = false;
	return out;
}

function slimCall(call) {
	const row = {};
	if (isNum(call.index)) row.index = call.index;
	if (isNum(call.prefixRun)) row.prefixRun = call.prefixRun;
	if (typeof call.prefixDigest === 'string') row.prefixDigest = call.prefixDigest;
	if (isNum(call.prefixMessageCount)) row.prefixMessageCount = call.prefixMessageCount;
	if (typeof call.prefixEqualsPrevious === 'boolean') row.prefixEqualsPrevious = call.prefixEqualsPrevious;
	if (isNum(call.promptTokens)) row.promptTokens = call.promptTokens;
	if (typeof call.cacheKnown === 'boolean') row.cacheKnown = call.cacheKnown;
	if (isNum(call.cachedTokens)) row.cachedTokens = call.cachedTokens;
	if (isNum(call.cacheWriteTokens)) row.cacheWriteTokens = call.cacheWriteTokens;
	return row;
}

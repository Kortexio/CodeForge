/**
 * Hard compact fires when the prompt would leave too little room for the
 * completion, or at 90% of num_ctx, whichever comes first.
 */

export function completionCapForBudget(budget: number): number {
	if (budget <= 16384) return 4096;
	if (budget <= 24576) return 6144;
	return 8192;
}

export function compactTokenThreshold(budget: number, completionCap?: number): number {
	const window = Math.max(2048, Math.floor(budget));
	const cap = completionCap ?? completionCapForBudget(window);
	const byWindow = Math.floor(window * 0.9);
	const byReserve = Math.max(2048, window - Math.max(1, cap));
	return Math.min(byWindow, byReserve);
}

/** Kept for overflow diagnostics; the happy path no longer uses these rungs. */
export function midCompactTokenThreshold(budget: number): number {
	return Math.floor(budget * 0.84);
}

export function softCompactTokenThreshold(budget: number): number {
	return Math.floor(budget * 0.78);
}

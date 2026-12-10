/**
 * Compact rungs as a fraction of num_ctx (the server context window).
 * Hard compact is 90% of that window — not 90% of the prompt budget after
 * subtracting a completion reserve (that fired near half of an 80k slot).
 */

export function compactTokenThreshold(budget: number): number {
	return Math.floor(budget * 0.9);
}

export function midCompactTokenThreshold(budget: number): number {
	return Math.floor(budget * 0.84);
}

export function softCompactTokenThreshold(budget: number): number {
	return Math.floor(budget * 0.78);
}

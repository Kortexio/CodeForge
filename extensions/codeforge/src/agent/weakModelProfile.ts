/**
 * Legacy weakModelMode setting helpers + migration to per-model contractClass.
 * Prefer ModelProfile.contractClass + resolveContractClass for new code.
 */

import type { ContractClassChoice } from './modelProfile';
import { resolveContractClassChoice } from './modelProfile';

export type WeakModelMode = 'off' | 'on';

export interface WeakModelHints {
	modelId?: string | null;
	baseUrl?: string | null;
	numCtx?: number | null;
}

/**
 * Whether the weak-model harness is active for this run.
 * Hints are ignored; only `mode` matters (kept for call-site compatibility).
 * @deprecated Prefer resolveContractClass on the model profile.
 */
export function isWeakModel(_hints: WeakModelHints = {}, mode: WeakModelMode = 'off'): boolean {
	return mode === 'on';
}

/**
 * Normalize legacy setting / values.
 * - `on` and legacy `force` → on
 * - everything else (including legacy `auto`) → off
 * @deprecated Prefer resolveContractClassChoice / ModelProfile.contractClass.
 */
export function resolveWeakModelMode(raw: unknown): WeakModelMode {
	const v = String(raw ?? 'off').toLowerCase();
	if (v === 'on' || v === 'force') return 'on';
	return 'off';
}

/**
 * Map a legacy weakModelMode value onto a per-model contractClass choice.
 * on/force → weak; off/auto/other → auto.
 */
export function legacyWeakModeToContractClass(raw: unknown): ContractClassChoice {
	return resolveContractClassChoice(raw === 'on' || raw === 'force' ? 'weak' : 'auto');
}

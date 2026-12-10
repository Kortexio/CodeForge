import { effectiveContextBudget } from '../../extensions/codeforge/src/agent/llamaSlots';

describe('context budget is the live server window', () => {
	const slot = { parallel: 1, slotContext: 80_000, kvUnified: false };

	it('uses the slot even when a smaller setting is stored', () => {
		expect(effectiveContextBudget(32_768, slot)).toBe(80_000);
		expect(effectiveContextBudget(8_192, slot)).toBe(80_000);
	});

	it('uses the slot even when a larger setting is stored', () => {
		expect(effectiveContextBudget(131_072, slot)).toBe(80_000);
	});

	it('falls back to the stored value only when the server has not reported a window', () => {
		expect(effectiveContextBudget(32_768, undefined)).toBe(32_768);
		expect(effectiveContextBudget(undefined, undefined)).toBeUndefined();
	});
});

import { compactTokenThreshold } from '../../extensions/codeforge/src/agent/compactThresholds';

describe('compact thresholds', () => {
	it('hard-compacts at the earlier of 90% of num_ctx and the completion reserve', () => {
		expect(compactTokenThreshold(80_000, 8192)).toBe(71_808);
		expect(compactTokenThreshold(32_000, 8192)).toBe(23_808);
		expect(compactTokenThreshold(80_000)).toBe(71_808);
		expect(compactTokenThreshold(2048)).toBe(1843);
	});
});

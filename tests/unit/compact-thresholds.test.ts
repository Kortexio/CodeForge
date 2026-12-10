import {
	compactTokenThreshold,
	midCompactTokenThreshold,
	softCompactTokenThreshold,
} from '../../extensions/codeforge/src/agent/compactThresholds';

describe('compact thresholds', () => {
	it('hard-compacts at 90% of num_ctx, with soft and mid below that', () => {
		expect(compactTokenThreshold(80_000)).toBe(72_000);
		expect(compactTokenThreshold(2048)).toBe(1843);
		expect(midCompactTokenThreshold(80_000)).toBe(67_200);
		expect(softCompactTokenThreshold(80_000)).toBe(62_400);
		expect(softCompactTokenThreshold(80_000)).toBeLessThan(midCompactTokenThreshold(80_000));
		expect(midCompactTokenThreshold(80_000)).toBeLessThan(compactTokenThreshold(80_000));
	});
});

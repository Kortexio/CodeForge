// eslint-disable-next-line @typescript-eslint/no-var-requires, @typescript-eslint/no-unsafe-return -- shared vscode mock
jest.mock('vscode', () => require('../support/vscodeFsMock'));

import { TraceService } from '../../extensions/codeforge/src/storage/traceService';

function channel(): { lines: string[]; appendLine: (l: string) => void; show: () => void } {
	const lines: string[] = [];
	return { lines, appendLine: l => lines.push(l), show: () => undefined };
}

describe('trace output lines', () => {
	it('an error line carries the status and the error text at the basic level', () => {
		const out = channel();
		const trace = new TraceService(out as unknown as import('vscode').OutputChannel);
		trace.error('LLM error', `400: ${'x'.repeat(20)} context length exceeded`);
		expect(out.lines[0]).toMatch(/^\[error\] LLM error \| 400: x+ context length exceeded$/);
	});

	it('an LLM step without a declared price has no dollar cost', () => {
		const out = channel();
		const trace = new TraceService(out as unknown as import('vscode').OutputChannel);
		trace.llm({ label: 'step 1', durationMs: 900, tokensIn: 12000, tokensOut: 300 });
		expect(out.lines[0]).toBe('[llm] step 1 900ms in=12000 out=300');
		trace.showSummary();
		expect(out.lines.join('\n')).not.toContain('$');
	});

	it('a declared cost is shown', () => {
		const out = channel();
		const trace = new TraceService(out as unknown as import('vscode').OutputChannel);
		trace.llm({ label: 'step 1', durationMs: 10, tokensIn: 1, tokensOut: 1, costEstimate: 0.0123 });
		expect(out.lines[0]).toContain('$0.0123');
	});
});

import { formatCancelledTurn } from '../../extensions/codeforge/src/sessions/cancelTrace';
import type { ToolTraceEntry } from '../../extensions/codeforge/src/sessions/sessionStore';

function trace(partial: Partial<ToolTraceEntry> & Pick<ToolTraceEntry, 'name' | 'success'>): ToolTraceEntry {
	return {
		id: partial.id ?? partial.name,
		name: partial.name,
		arguments: {},
		output: '',
		success: partial.success,
		durationMs: 1,
		timestamp: '2026-12-21T00:00:00.000Z',
		turn: partial.turn,
	};
}

describe('cancel trace', () => {
	it('records the tools already executed on the cancelled turn', () => {
		const message = formatCancelledTurn(
			[
				trace({ name: 'read', success: true, turn: 2 }),
				trace({ name: 'shell', success: false, turn: 2 }),
				trace({ name: 'write', success: true, turn: 1 }),
			],
			2
		);
		expect(message).toContain('Cancelled.');
		expect(message).toContain('- read: ran');
		expect(message).toContain('- shell: failed');
		expect(message).not.toContain('write');
	});
});

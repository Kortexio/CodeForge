import {
	applyMentionChoice,
	filterMentionItems,
	mentionIsInstructionOnly,
	parseMentionQuery,
} from '../../extensions/codeforge/src/views/mentions';

describe('composer @-mentions', () => {
	it('parses @query at the cursor', () => {
		const text = 'look at @ora';
		const q = parseMentionQuery(text, text.length);
		expect(q).toEqual({ query: 'ora', atIndex: 8, endIndex: text.length });
		expect(parseMentionQuery('no mention', 5)).toBeNull();
	});

	it('file choice yields attachment hint; codebase does not', () => {
		const text = 'see @';
		const q = parseMentionQuery(text, text.length)!;
		const file = applyMentionChoice(text, q, {
			kind: 'file',
			label: 'oracle.ts',
			insert: 'extensions/codeforge/src/agent/oracle.ts',
			path: 'extensions/codeforge/src/agent/oracle.ts',
		});
		expect(file.attachmentHint?.kind).toBe('file');
		expect(file.attachmentHint?.path).toContain('oracle.ts');
		expect(file.instruction).toBeUndefined();
		expect(mentionIsInstructionOnly('file')).toBe(false);

		const codebase = applyMentionChoice(text, q, {
			kind: 'codebase',
			label: 'Codebase',
			insert: 'codebase',
		});
		expect(codebase.attachmentHint).toBeUndefined();
		expect(codebase.instruction).toMatch(/retrieve/i);
		expect(mentionIsInstructionOnly('codebase')).toBe(true);
		expect(mentionIsInstructionOnly('web')).toBe(true);
	});

	it('filters open paths by query', () => {
		const items = filterMentionItems('oracle', [
			'extensions/codeforge/src/agent/oracle.ts',
			'README.md',
		]);
		expect(items.some(i => i.path?.includes('oracle.ts'))).toBe(true);
		expect(items.every(i => !i.path || i.path.includes('oracle') || i.kind !== 'file')).toBe(
			true
		);
	});
});

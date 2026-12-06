/**
 * Gate helpers: compaction window, path-separator notes, patch read paths, prompt parts.
 */
import { pathsRequiringRead, parsePatch } from '../../extensions/codeforge/src/agent/applyPatch';
import { promptPartBreakdown } from '../../extensions/codeforge/src/agent/promptParts';
import { recentToolsForCompaction } from '../../extensions/codeforge/src/agent/toolHistory';
import { normalizeToolCall } from '../../extensions/codeforge/src/agent/toolCallNormalizer';

describe('recentToolsForCompaction', () => {
	it('keeps the latest edit_not_found window and clips the others', () => {
		const miss = `old_string was not found\n${'x'.repeat(3000)}\nkind: edit_not_found`;
		const text = recentToolsForCompaction(
			[
				{ role: 'tool', name: 'read', content: 'r'.repeat(2000) },
				{ role: 'tool', name: 'edit', content: miss },
			],
			{ recent: 6, defaultChars: 900, missChars: 4000 }
		);
		expect(text).toContain('kind: edit_not_found');
		expect(text.length).toBeGreaterThan(900);
		const readOnly = recentToolsForCompaction(
			[{ role: 'tool', name: 'read', content: 'r'.repeat(2000) }],
			{ recent: 6, defaultChars: 900, missChars: 4000 }
		);
		expect(readOnly.length).toBeLessThan(1200);
	});
});

describe('path notes', () => {
	it('stays silent when only separators change', () => {
		const r = normalizeToolCall({
			name: 'read',
			args: { path: 'src\\A.ts' },
			activeToolNames: ['read'],
			workspaceRoot: 'C:/work',
		});
		expect(r.notes.some(n => n.includes('path normalized'))).toBe(false);
		expect(r.args.path).toBe('src/A.ts');
	});

	it('notes a path that lost a workspace prefix', () => {
		const r = normalizeToolCall({
			name: 'read',
			args: { path: 'C:/work/src/A.ts' },
			activeToolNames: ['read'],
			workspaceRoot: 'C:/work',
		});
		expect(r.notes.some(n => n.includes('path path normalized'))).toBe(true);
		expect(r.args.path).toBe('src/A.ts');
	});
});

describe('apply_patch read paths', () => {
	it('requires a read for update and delete, not for add', () => {
		const parsed = parsePatch(
			[
				'*** Begin Patch',
				'*** Add File: src/New.ts',
				'+export const n = 1;',
				'*** Update File: src/Old.ts',
				'@@',
				'-export const o = 1;',
				'+export const o = 2;',
				'*** Delete File: src/Gone.ts',
				'*** End Patch',
			].join('\n')
		);
		expect(parsed.ok).toBe(true);
		if (!parsed.ok) return;
		expect(pathsRequiringRead(parsed.hunks)).toEqual(['src/Old.ts', 'src/Gone.ts']);
	});
});

describe('prompt parts', () => {
	it('sums the step-1 parts', () => {
		const parts = promptPartBreakdown({
			system: 4700,
			tools: 10700,
			task: 80,
			priorTranscript: 4500,
			sessionHistory: 1200,
		});
		expect(parts.total).toBe(4700 + 10700 + 80 + 4500 + 1200);
		expect(parts.other).toBe(0);
	});
});

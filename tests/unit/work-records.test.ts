import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
	clearPlanRecord,
	formatWorkRecordsForPrompt,
	LATEST_RECORD,
	PLAN_RECORD,
	recordDigest,
	recordsDir,
	savePlanRecord,
	saveWorkRecord,
} from '../../extensions/codeforge/src/agent/workRecords';
import {
	isHarnessPrivatePath,
	isUnderCodeForgeDir,
	shouldIndexFileEvent,
} from '../../extensions/codeforge/src/agent/harnessPaths';
import { fitMemoryBlocks, memoryBlocksCharBudget } from '../../extensions/codeforge/src/agent/memoryBudget';

const CHECKPOINT = [
	'## Objective',
	'- Fix the remaining TypeScript errors in Trap Gunner.',
	'## Work State',
	'### Active',
	'- Identifying the tsc errors.',
	'## Next Move',
	'1. Run npm run build.',
].join('\n');

const NEXT = CHECKPOINT.replace('Identifying the tsc errors.', 'Applying the first tsc fix.');

describe('work records', () => {
	it('keeps each checkpoint as markdown and feeds the latest one back', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-records-'));
		expect(await saveWorkRecord(root, { body: 'just prose', task: 'nope' })).toBeUndefined();
		expect(fs.existsSync(path.join(recordsDir(root), LATEST_RECORD))).toBe(false);

		const first = await saveWorkRecord(root, { body: CHECKPOINT, task: 'Fix Trap Gunner' });
		expect(first).toBeTruthy();
		expect(fs.readFileSync(first!, 'utf8')).toContain('## Next Move');
		const again = await saveWorkRecord(root, { body: CHECKPOINT, task: 'Fix Trap Gunner' });
		expect(again).toBe(first);
		const unscoped = await formatWorkRecordsForPrompt(root, { sessionId: 'chat-1' });
		expect(unscoped).toBe('');

		const second = await saveWorkRecord(root, {
			body: NEXT,
			task: 'Fix Trap Gunner',
			sessionId: 'chat-1',
		});
		expect(second).not.toBe(first);
		expect(fs.existsSync(first!)).toBe(true);
		const latest = fs.readFileSync(path.join(recordsDir(root), LATEST_RECORD), 'utf8');
		expect(latest).toContain('Applying the first tsc fix.');
		expect(latest).toContain('source:');

		expect(fs.existsSync(path.join(recordsDir(root), '.gitignore'))).toBe(true);
		expect(latest).toContain('session: chat-1');
		const prompt = await formatWorkRecordsForPrompt(root, { sessionId: 'chat-1' });
		expect(prompt).toContain('## Work records');
		expect(prompt).toContain('Checkpoint for this session');
		expect(prompt).toContain('Applying the first tsc fix.');
		expect(prompt).toContain(`.CodeForge/memory/records/${LATEST_RECORD}`);
		expect(prompt).not.toContain('in the middle of');
		expect(prompt).not.toContain('Use it before surveying');
		expect(prompt).not.toContain(path.basename(first!));

		const other = await formatWorkRecordsForPrompt(root, { sessionId: 'chat-2' });
		expect(other).toBe('');
		fs.rmSync(root, { recursive: true, force: true });
	});

	it('writes the current plan as markdown and drops it when the plan is cleared', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-records-'));
		await savePlanRecord(root, {
			id: 'abc',
			task: 'Build the arena',
			updatedAt: '2026-12-06T12:00:00.000Z',
			items: [
				{ id: '1', title: 'configs', status: 'done', paths: ['package.json'] },
				{ id: '2', title: 'core', status: 'pending', paths: ['src/main.ts'] },
			],
		});
		const plan = fs.readFileSync(path.join(recordsDir(root), PLAN_RECORD), 'utf8');
		expect(plan).toContain('# Plan');
		expect(plan).toContain('[x] 1. configs');
		expect(plan).toContain('[ ] 2. core — src/main.ts');
		expect(fs.existsSync(path.join(recordsDir(root), 'plan-abc.md'))).toBe(true);

		let prompt = await formatWorkRecordsForPrompt(root, { sessionId: 'chat-1' });
		expect(prompt).toBe('');

		await clearPlanRecord(root);
		prompt = await formatWorkRecordsForPrompt(root);
		expect(prompt).toBe('');
		expect(fs.existsSync(path.join(recordsDir(root), 'plan-abc.md'))).toBe(true);
		fs.rmSync(root, { recursive: true, force: true });
	});

	it('drops a checkpoint that repeats the rolling summary and stays inside the shared budget', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-records-'));
		await saveWorkRecord(root, { body: CHECKPOINT, task: 'Fix Trap Gunner', sessionId: 'chat-1' });
		const skipped = await formatWorkRecordsForPrompt(root, {
			skipCheckpointDigest: recordDigest(CHECKPOINT),
			sessionId: 'chat-1',
		});
		expect(skipped).toContain('Same text as the rolling summary');
		expect(skipped).not.toContain('Identifying the tsc errors.');
		const foreign = await formatWorkRecordsForPrompt(root, { sessionId: 'chat-2' });
		expect(foreign).toBe('');
		const capped = await formatWorkRecordsForPrompt(root, { maxChars: 180, sessionId: 'chat-1' });
		expect(capped.length).toBeLessThanOrEqual(180);
		expect(capped.endsWith('…')).toBe(true);
		expect(memoryBlocksCharBudget(8192)).toBeLessThan(memoryBlocksCharBudget(32768));
		expect(fitMemoryBlocks(['aaaa', 'bbbb'], 6)).toEqual([]);
		expect(fitMemoryBlocks(['a'.repeat(20), 'bbbb'], 210)).toEqual(['a'.repeat(20)]);
		expect(isHarnessPrivatePath('C:/repo/.CodeForge/memory/records/latest.md')).toBe(true);
		expect(isHarnessPrivatePath('C:/repo/.CodeForge/skills/review.md')).toBe(false);
		expect(isUnderCodeForgeDir('C:/repo/.CodeForge/skills/review.md')).toBe(true);
		expect(shouldIndexFileEvent('C:/repo/.CodeForge/plans/x.plan.md')).toBe(false);
		expect(shouldIndexFileEvent('C:/repo/src/main.ts')).toBe(true);
		fs.rmSync(root, { recursive: true, force: true });
	});
});

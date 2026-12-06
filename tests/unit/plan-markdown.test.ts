import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { parsePlanTodos, readCurrentPlan, writeInternalPlan } from '../../extensions/codeforge/src/agent/internalPlans';
import { renderPlanFile } from '../../extensions/codeforge/src/agent/workRecords';
import { closeStateDbForTests, listPlanLinks } from '../../extensions/codeforge/src/storage/stateDb';

describe('plan markdown', () => {
	const prev = process.env.CODEFORGE_HOME;
	let home = '';
	let root = '';

	beforeEach(() => {
		home = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-plan-home-'));
		root = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-plan-ws-'));
		process.env.CODEFORGE_HOME = home;
		closeStateDbForTests();
	});

	afterEach(() => {
		closeStateDbForTests();
		if (prev === undefined) delete process.env.CODEFORGE_HOME;
		else process.env.CODEFORGE_HOME = prev;
		fs.rmSync(home, { recursive: true, force: true });
		fs.rmSync(root, { recursive: true, force: true });
	});

	it('round-trips frontmatter and imports a manual status edit', async () => {
		const plan = {
			version: 1 as const,
			id: 'arena',
			task: 'Build the arena',
			taskHash: 'abc',
			sessionId: 'sess-plan',
			createdAt: '2026-12-06T00:00:00.000Z',
			updatedAt: '2026-12-06T00:00:00.000Z',
			items: [
				{ id: '1', title: 'configs', status: 'pending' as const },
				{ id: '2', title: 'core', status: 'pending' as const },
			],
		};
		const file = renderPlanFile(plan);
		expect(parsePlanTodos(file)?.map(t => t.status)).toEqual(['pending', 'pending']);
		await writeInternalPlan(root, plan);
		const md = path.join(root, '.CodeForge', 'plans', 'arena.plan.md');
		expect(fs.existsSync(md)).toBe(true);
		expect(fs.readFileSync(path.join(root, '.CodeForge', 'memory', 'records', 'plan.md'), 'utf8')).toContain(
			'.CodeForge/plans/arena.plan.md'
		);
		const edited = fs.readFileSync(md, 'utf8').replace('status: pending', 'status: done');
		const later = new Date(Date.now() + 2000);
		fs.writeFileSync(md, edited, 'utf8');
		fs.utimesSync(md, later, later);
		const loaded = await readCurrentPlan(root);
		expect(loaded?.items[0].status).toBe('done');
		expect(loaded?.items[1].status).toBe('pending');
		expect(listPlanLinks('arena').some(link => link.role === 'created' && link.sessionId === 'sess-plan')).toBe(true);
	});
});

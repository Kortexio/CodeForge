/**
 * Saved plans: wiki_write task-plan updates the same plan of the session, the plan stays active
 * across turns whatever the message says, and a turn that worked on it cannot stop with items open.
 */
// eslint-disable-next-line @typescript-eslint/no-var-requires, @typescript-eslint/no-unsafe-return -- same vscode mock as the other agent-loop suites
jest.mock('vscode', () => require('../../support/vscodeFsMock'));
jest.setTimeout(60_000);

import * as fs from 'fs';
import * as path from 'path';
import { runLoop } from './support/runLoop';
import { callTool, reply } from './support/scriptedModel';

const KEEP_GOING = /The saved plan still has \d+ open item/;

function planFiles(root: string): string[] {
	const dir = path.join(root, '.CodeForge', 'plans');
	return fs.existsSync(dir) ? fs.readdirSync(dir).filter(n => n.endsWith('.plan.md')) : [];
}

function allText(requests: Array<{ body: { messages?: unknown[] } }>): string {
	return requests.map(r => JSON.stringify(r.body.messages ?? [])).join('\n');
}

async function seedPlan(
	root: string,
	sessionId: string,
	items: Array<{ title: string; paths?: string[] }>
): Promise<string> {
	const { createInternalPlan } = await import('../../../extensions/codeforge/src/agent/internalPlans');
	const plan = await createInternalPlan(root, { task: 'Build the feature', sessionId, items });
	return plan.id;
}

describe('plan in place', () => {
	it('two wiki_write task-plan calls in one session leave one .plan.md with the second text', async () => {
		const first = await runLoop({
			task: 'Plan the export feature.',
			planMode: true,
			isolated: false,
			humanInLoop: true,
			weakProfile: false,
			sessionId: 'sess-a',
			script: [
				callTool('wiki_write', { id: 'task-plan', title: 'Export', content: '- [ ] parse input\n- [ ] write csv' }),
				reply({ content: 'Plan saved.' }),
			],
		});
		const root = first.workspaceRoot;
		expect(planFiles(root)).toHaveLength(1);

		await runLoop({
			workspaceRoot: root,
			task: 'Add a step for the docs.',
			planMode: true,
			isolated: false,
			humanInLoop: true,
			weakProfile: false,
			sessionId: 'sess-a',
			script: [
				callTool('wiki_write', {
					id: 'task-plan',
					title: 'Export',
					content: '## Second version\n- [x] parse input\n- [ ] write csv\n- [ ] document the flag',
				}),
				reply({ content: 'Plan updated.' }),
			],
		});
		const files = planFiles(root);
		expect(files).toHaveLength(1);
		const md = fs.readFileSync(path.join(root, '.CodeForge', 'plans', files[0]), 'utf8');
		expect(md).toContain('## Second version');
		expect(md).toContain('document the flag');
		expect(md).toMatch(/- \[x\] 1\. parse input/);
		const pointer = JSON.parse(fs.readFileSync(path.join(root, '.CodeForge', 'plans', 'current.json'), 'utf8')) as {
			id?: string;
		};
		expect(files[0]).toBe(`${pointer.id}.plan.md`);
	});

	it('an isolated sub-run in plan mode does not touch the saved plan', async () => {
		const seed = await runLoop({
			task: 'seed',
			humanInLoop: true,
			weakProfile: false,
			script: [reply({ content: 'blocked: seed only' })],
		});
		const id = await seedPlan(seed.workspaceRoot, 'sess-a', [{ title: 'one' }, { title: 'two' }]);
		await runLoop({
			workspaceRoot: seed.workspaceRoot,
			task: 'Review the file.',
			planMode: true,
			isolated: true,
			humanInLoop: true,
			weakProfile: false,
			sessionId: 'sess-a',
			script: [
				callTool('wiki_write', { id: 'task-plan', title: 'Other', content: '- [ ] unrelated' }),
				reply({ content: 'Findings: none.' }),
			],
		});
		expect(planFiles(seed.workspaceRoot)).toEqual([`${id}.plan.md`]);
		const md = fs.readFileSync(path.join(seed.workspaceRoot, '.CodeForge', 'plans', `${id}.plan.md`), 'utf8');
		expect(md).not.toContain('unrelated');
	});

	it('a pending plan of the same session stays in the prompt whatever the new message says', async () => {
		const seed = await runLoop({
			task: 'seed',
			humanInLoop: true,
			weakProfile: false,
			script: [reply({ content: 'blocked: seed only' })],
		});
		const id = await seedPlan(seed.workspaceRoot, 'sess-a', [{ title: 'parse input' }, { title: 'write csv' }]);
		const same = await runLoop({
			workspaceRoot: seed.workspaceRoot,
			task: 'Please handle the CSV quoting rules as well.',
			isolated: false,
			humanInLoop: true,
			weakProfile: false,
			sessionId: 'sess-a',
			script: [reply({ content: 'blocked: scripted test stops here' })],
		});
		expect(JSON.stringify(same.requests[0].body.messages?.[0])).toContain(`Plan id: ${id}`);

		const other = await runLoop({
			workspaceRoot: seed.workspaceRoot,
			task: 'Please handle the CSV quoting rules as well.',
			isolated: false,
			humanInLoop: true,
			weakProfile: false,
			sessionId: 'sess-b',
			script: [reply({ content: 'blocked: scripted test stops here' })],
		});
		expect(JSON.stringify(other.requests[0].body.messages?.[0])).not.toContain(`Plan id: ${id}`);
	});

	it('a write outside the item paths does not mark a path-less item done', async () => {
		const seed = await runLoop({
			task: 'seed',
			humanInLoop: true,
			weakProfile: false,
			script: [reply({ content: 'blocked: seed only' })],
		});
		const id = await seedPlan(seed.workspaceRoot, 'sess-a', [{ title: 'design' }, { title: 'build' }]);
		await runLoop({
			workspaceRoot: seed.workspaceRoot,
			task: 'Start.',
			isolated: false,
			humanInLoop: true,
			weakProfile: false,
			sessionId: 'sess-a',
			script: [
				callTool('write', { path: 'notes.txt', content: 'scratch\n' }),
				reply({ content: 'blocked: scripted test stops here' }),
			],
		});
		const json = JSON.parse(
			fs.readFileSync(path.join(seed.workspaceRoot, '.CodeForge', 'plans', `${id}.json`), 'utf8')
		) as { items: Array<{ status: string }> };
		expect(json.items.map(i => i.status)).toEqual(['pending', 'pending']);
	});
});

describe('plan keep-going finish gate', () => {
	async function seeded(): Promise<string> {
		const seed = await runLoop({
			task: 'seed',
			humanInLoop: true,
			weakProfile: false,
			script: [reply({ content: 'blocked: seed only' })],
		});
		await seedPlan(seed.workspaceRoot, 'sess-a', [
			{ title: 'create a', paths: ['a.txt'] },
			{ title: 'create b', paths: ['b.txt'] },
		]);
		return seed.workspaceRoot;
	}

	it('refuses once to stop after a plan item with items still open, naming the next item', async () => {
		const root = await seeded();
		const r = await runLoop({
			workspaceRoot: root,
			task: 'Go.',
			isolated: false,
			humanInLoop: true,
			weakProfile: false,
			sessionId: 'sess-a',
			script: [
				callTool('write', { path: 'a.txt', content: 'a\n' }),
				reply({ content: 'Step 1 is done. Shall I continue with step 2?' }),
				callTool('write', { path: 'b.txt', content: 'b\n' }),
				reply({ content: 'Both files are created.' }),
			],
		});
		const text = allText(r.requests);
		expect(text).toMatch(KEEP_GOING);
		expect(text).toContain('Next item: [2] create b');
		const last = JSON.stringify(r.requests[r.requests.length - 1].body.messages ?? []);
		expect(last.match(new RegExp(KEEP_GOING.source, 'g'))).toHaveLength(1);
		expect(r.files.get('b.txt')).toBe('b\n');
	});

	it('accepts the stop when the turn did not touch the plan', async () => {
		const root = await seeded();
		const r = await runLoop({
			workspaceRoot: root,
			task: 'What does a.txt need?',
			isolated: false,
			humanInLoop: true,
			weakProfile: false,
			sessionId: 'sess-a',
			script: [reply({ content: 'It needs one line.' })],
		});
		expect(allText(r.requests)).not.toMatch(KEEP_GOING);
	});

	it('accepts blocked: after plan work', async () => {
		const root = await seeded();
		const r = await runLoop({
			workspaceRoot: root,
			task: 'Go.',
			isolated: false,
			humanInLoop: true,
			weakProfile: false,
			sessionId: 'sess-a',
			script: [
				callTool('write', { path: 'a.txt', content: 'a\n' }),
				reply({ content: 'blocked: b.txt needs a value only the user knows' }),
			],
		});
		expect(allText(r.requests)).not.toMatch(KEEP_GOING);
	});

	it('wiki_write task-plan in agent mode ticks a path-less item on the same plan', async () => {
		const seed = await runLoop({
			task: 'seed',
			humanInLoop: true,
			weakProfile: false,
			script: [reply({ content: 'blocked: seed only' })],
		});
		const id = await seedPlan(seed.workspaceRoot, 'sess-a', [{ title: 'design' }, { title: 'build' }]);
		const r = await runLoop({
			workspaceRoot: seed.workspaceRoot,
			task: 'Go.',
			isolated: false,
			humanInLoop: true,
			weakProfile: false,
			sessionId: 'sess-a',
			script: [
				callTool('wiki_write', { id: 'task-plan', title: 'Build the feature', content: '- [x] design\n- [ ] build' }),
				reply({ content: 'Design is done.' }),
				reply({ content: 'blocked: build needs the API key' }),
			],
		});
		expect(planFiles(seed.workspaceRoot)).toEqual([`${id}.plan.md`]);
		const json = JSON.parse(
			fs.readFileSync(path.join(seed.workspaceRoot, '.CodeForge', 'plans', `${id}.json`), 'utf8')
		) as { items: Array<{ status: string }> };
		expect(json.items.map(i => i.status)).toEqual(['done', 'pending']);
		expect(allText(r.requests)).toContain('Next item: [2] build');
	});
});

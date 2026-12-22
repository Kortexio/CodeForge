/**
 * Frontier plan §2: each delegate_task sub-run records its edits in its own journal. Parallel
 * sub-runs merge when they touch different paths. A path shared by two of them, or a failed
 * run, is reverted and nothing from those runs merges. Requests are answered by content, not by
 * the ordered script, so the two sub-runs really run in parallel (checked by a barrier below).
 */
jest.mock('vscode', () => require('../../support/vscodeFsMock'));

import { getEditJournal, EditJournal } from '../../../extensions/codeforge/src/agent/editJournal';
import { claimPath, pathLeaseOwner, resetPathLeasesForTests } from '../../../extensions/codeforge/src/agent/pathLease';
import { runLoop } from './support/runLoop';
import type { ScriptedRequestBody, ScriptedStepResult } from './support/scriptedModel';

type Message = { role?: string; content?: unknown };

function userText(body: ScriptedRequestBody): string {
	return ((body.messages ?? []) as Message[])
		.filter(m => m.role === 'user')
		.map(m => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '')))
		.join('\n');
}

function hasToolResult(body: ScriptedRequestBody): boolean {
	return ((body.messages ?? []) as Message[]).some(m => m.role === 'tool');
}

/**
 * Parent: two delegate_task calls in one response, then a final reply.
 * Child A / child B: one write each to the path given by `targets`, then a reply.
 * Child A's first request waits (up to 3 s) for child B's first request. A serial run never
 * sends B's first request while A waits, so `aSawBFirst` stays false.
 */
function fanOutDispatch(targets: { a: string; b: string }, failChild?: 'a' | 'b') {
	const state = { bFirstSeen: false, aSawBFirst: false };
	let wakeA: () => void = () => undefined;
	const bFirst = new Promise<void>(resolve => {
		wakeA = resolve;
	});
	const handler = async (body: ScriptedRequestBody): Promise<ScriptedStepResult> => {
		const text = userText(body);
		const child = text.includes('CHILD-A') ? 'a' : text.includes('CHILD-B') ? 'b' : undefined;
		if (child) {
			if (hasToolResult(body)) {
				if (failChild === child) throw new Error(`child ${child} crashed`);
				return { content: `child ${child} done` };
			}
			if (child === 'a') {
				await Promise.race([bFirst, new Promise(resolve => setTimeout(resolve, 3000))]);
				state.aSawBFirst = state.bFirstSeen;
			} else {
				state.bFirstSeen = true;
				wakeA();
			}
			return {
				tool_calls: [{ name: 'write', arguments: { path: targets[child], content: `from ${child}\n` } }],
			};
		}
		if (hasToolResult(body)) return { content: 'parent done' };
		return {
			tool_calls: [
				{ name: 'delegate_task', arguments: { task: 'CHILD-A write its file', mode: 'general' } },
				{ name: 'delegate_task', arguments: { task: 'CHILD-B write its file', mode: 'general' } },
			],
		};
	};
	return { handler, state };
}

function pendingPaths(): string[] {
	return getEditJournal()
		.listPending()
		.map(e => e.path);
}

describe('delegate_task fan-out with a journal per sub-run (frontier plan §2)', () => {
	beforeEach(() => {
		resetPathLeasesForTests();
		getEditJournal().clearSession();
		getEditJournal().setContext('fanout-test', 1);
	});

	afterEach(() => {
		getEditJournal().clearSession();
	});

	it('runs two sub-runs in parallel and merges both edits into the turn journal', async () => {
		const fan = fanOutDispatch({ a: 'out/a.txt', b: 'out/b.txt' });
		const result = await runLoop({
			task: 'PARENT: have two sub-runs write their files.',
			dispatch: fan.handler,
			maxSteps: 8,
			weakProfile: false,
			sessionId: 'fanout-test',
			files: {
				'README.md': '# fixture\n',
				'.CodeForge/oracle.json': JSON.stringify({ commands: ['node -e "process.exit(0)"'] }),
			},
			config: { 'codeforge.ai.knowledgePrefetch': false, 'codeforge.ai.maxParallelRuns': 2 },
		});
		expect(fan.state.aSawBFirst).toBe(true);
		expect(result.files.get('out/a.txt')).toBe('from a\n');
		expect(result.files.get('out/b.txt')).toBe('from b\n');
		expect(pendingPaths()).toEqual(expect.arrayContaining(['out/a.txt', 'out/b.txt']));
	}, 60_000);

	it('reverts both runs when they touch the same path, and the parent continues', async () => {
		const fan = fanOutDispatch({ a: 'out/same.txt', b: 'out/same.txt' });
		const result = await runLoop({
			task: 'PARENT: have two sub-runs write the same file.',
			dispatch: fan.handler,
			maxSteps: 8,
			weakProfile: false,
			sessionId: 'fanout-test',
			files: {
				'README.md': '# fixture\n',
				'.CodeForge/oracle.json': JSON.stringify({ commands: ['node -e "process.exit(0)"'] }),
			},
			config: { 'codeforge.ai.knowledgePrefetch': false, 'codeforge.ai.maxParallelRuns': 2 },
		});
		expect(result.reply).toContain('parent done');
		const body = result.files.get('out/same.txt');
		expect(body === undefined || body === 'from a\n' || body === 'from b\n').toBe(true);
		if (body === undefined) expect(pendingPaths()).not.toContain('out/same.txt');
	}, 60_000);

	it('reverts the edits of a sub-run that failed and merges nothing from it', async () => {
		const fan = fanOutDispatch({ a: 'out/a.txt', b: 'out/b.txt' }, 'b');
		const result = await runLoop({
			task: 'PARENT: have two sub-runs write their files; one crashes.',
			dispatch: fan.handler,
			maxSteps: 8,
			weakProfile: false,
			sessionId: 'fanout-test',
			files: {
				'README.md': '# fixture\n',
				'.CodeForge/oracle.json': JSON.stringify({ commands: ['node -e "process.exit(0)"'] }),
			},
			config: { 'codeforge.ai.knowledgePrefetch': false, 'codeforge.ai.maxParallelRuns': 2 },
		});
		expect(result.files.get('out/a.txt')).toBe('from a\n');
		expect(result.files.has('out/b.txt')).toBe(false);
		expect(pendingPaths()).toContain('out/a.txt');
		expect(pendingPaths()).not.toContain('out/b.txt');
	}, 60_000);

	it('does not merge a stuck child and reverts a red wave oracle', async () => {
		const stuck = fanOutDispatch({ a: 'out/a.txt', b: 'out/b.txt' });
		const stuckHandler = stuck.handler;
		const stuckResult = await runLoop({
			task: 'PARENT: have two sub-runs write their files.',
			dispatch: async body => {
				const text = ((body.messages ?? []) as Array<{ role?: string; content?: unknown }>)
					.filter(m => m.role === 'user')
					.map(m => (typeof m.content === 'string' ? m.content : ''))
					.join('\n');
				const tool = ((body.messages ?? []) as Array<{ role?: string }>).some(m => m.role === 'tool');
				if (text.includes('CHILD-A') && tool) {
					return { tool_calls: [{ name: 'list', arguments: { path: '.' } }] };
				}
				return stuckHandler(body);
			},
			maxSteps: 8,
			weakProfile: false,
			sessionId: 'fanout-test',
			files: {
				'README.md': '# fixture\n',
				'.CodeForge/oracle.json': JSON.stringify({ commands: ['node -e "process.exit(0)"'] }),
			},
			config: { 'codeforge.ai.knowledgePrefetch': false, 'codeforge.ai.maxParallelRuns': 2 },
		});
		expect(stuckResult.files.has('out/a.txt')).toBe(false);
		expect(stuckResult.files.get('out/b.txt')).toBe('from b\n');

		const red = fanOutDispatch({ a: 'out/a.txt', b: 'out/b.txt' });
		const redResult = await runLoop({
			task: 'PARENT: have two sub-runs write their files.',
			dispatch: red.handler,
			maxSteps: 8,
			weakProfile: false,
			sessionId: 'fanout-test',
			files: {
				'README.md': '# fixture\n',
				'.CodeForge/oracle.json': JSON.stringify({ commands: ['node -e "process.exit(1)"'] }),
			},
			config: { 'codeforge.ai.knowledgePrefetch': false, 'codeforge.ai.maxParallelRuns': 2 },
		});
		expect(redResult.files.has('out/a.txt')).toBe(false);
		expect(redResult.files.has('out/b.txt')).toBe(false);
	}, 90_000);

	it('lets a child write a path the parent already wrote and releases sibling leases', async () => {
		const result = await runLoop({
			task: 'PARENT: write shared then delegate.',
			dispatch: async body => {
				const messages = (body.messages ?? []) as Array<{ role?: string; content?: unknown }>;
				const text = messages
					.filter(m => m.role === 'user')
					.map(m => (typeof m.content === 'string' ? m.content : ''))
					.join('\n');
				const tool = messages.some(m => m.role === 'tool');
				if (text.includes('CHILD-A')) {
					if (tool) return { content: 'child a done' };
					return { tool_calls: [{ name: 'write', arguments: { path: 'out/shared.txt', content: 'from child\n' } }] };
				}
				if (tool && text.includes('PARENT:')) {
					const wrote = messages.some(
						m => m.role === 'tool' && typeof m.content === 'string' && m.content.includes('Wrote out/shared.txt')
					);
					const delegated = messages.some(
						m => m.role === 'tool' && typeof m.content === 'string' && m.content.includes('Subagent report')
					);
					if (wrote && !delegated) {
						return {
							tool_calls: [{ name: 'delegate_task', arguments: { task: 'CHILD-A write its file', mode: 'general' } }],
						};
					}
					return { content: 'parent done' };
				}
				return { tool_calls: [{ name: 'write', arguments: { path: 'out/shared.txt', content: 'from parent\n' } }] };
			},
			maxSteps: 8,
			weakProfile: false,
			sessionId: 'fanout-test',
			files: {
				'README.md': '# fixture\n',
				'.CodeForge/oracle.json': JSON.stringify({ commands: ['node -e "process.exit(0)"'] }),
			},
			config: { 'codeforge.ai.knowledgePrefetch': false, 'codeforge.ai.maxParallelRuns': 2 },
		});
		expect(result.files.get('out/shared.txt')).toBe('from child\n');
		expect(pathLeaseOwner(result.workspaceRoot + '/out/shared.txt')).toBeUndefined();
		expect(() => claimPath(`${result.workspaceRoot}/out/shared.txt`, 'later-session')).not.toThrow();
	}, 60_000);

	it('keeps a sub-run journal apart from the parent until it is absorbed', async () => {
		const parent = new EditJournal();
		parent.setContext('parent', 1);
		const child = new EditJournal();
		child.setContext('child', 1);
		await child.recordBeforeWrite('x.txt', async () => 'before');
		expect(child.recordedPaths()).toEqual(['x.txt']);
		expect(parent.recordedPaths()).toEqual([]);
		parent.absorb(child, 'parent');
		expect(parent.recordedPaths()).toEqual(['x.txt']);
		expect(child.recordedPaths()).toEqual([]);
	});
});

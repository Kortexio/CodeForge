/**
 * submit_and_exit completion gate: Agent top-level with open obligation must not
 * finish on prose; Ask/Explore/subagent and zero-obligation Agent may.
 */
jest.mock('vscode', () => require('../../support/vscodeFsMock'));

import * as fs from 'fs';
import { transcriptPath } from '../../../extensions/codeforge/src/agent/transcriptLog';
jest.setTimeout(60_000);

import { COMPLETION_TOOL_REMINDER } from '../../../extensions/codeforge/src/agent/nudges';
import { callTool, reply, type ScriptedRequestBody } from './support/scriptedModel';
import { runLoop } from './support/runLoop';

function blob(requests: { body: ScriptedRequestBody }[]): string {
	return requests.map(r => JSON.stringify(r.body.messages ?? [])).join('\n');
}

function sawCompletionReminder(requests: { body: ScriptedRequestBody }[]): boolean {
	const needle = COMPLETION_TOOL_REMINDER.split('\n')[0];
	return requests.some(r => JSON.stringify(r.body.messages ?? []).includes(needle));
}

describe('completion tool gate', () => {
	it('Agent top-level after a write refuses prose finish', async () => {
		const result = await runLoop({
			files: { 'a.js': 'module.exports = 1;\n' },
			task: 'Export 2 from a.js.',
			humanInLoop: true,
			weakProfile: false,
			// Isolate the completion tool from oracle-after-writes nudges.
			guardrailOverrides: [{ id: 'guard.require-build-after-writes', enabled: false }],
			config: { 'codeforge.ai.toolGroups': ['core', 'shell'] },
			script: [
				callTool('read', { path: 'a.js' }),
				callTool('edit', {
					path: 'a.js',
					old_string: 'module.exports = 1;',
					new_string: 'module.exports = 2;',
				}),
				reply({ content: 'a.js now exports 2.' }),
				reply({ content: 'blocked: stopping after completion reminder' }),
			],
			maxSteps: 8,
		});
		expect(sawCompletionReminder(result.requests)).toBe(true);
		expect(result.reply).toMatch(/blocked:/i);
	});

	it('Agent with no writes and no open items finishes in prose', async () => {
		const result = await runLoop({
			files: { 'README.md': 'hello\n' },
			task: 'What does README.md say?',
			humanInLoop: true,
			weakProfile: false,
			script: [
				callTool('read', { path: 'README.md' }),
				reply({ content: 'It says hello.' }),
			],
			maxSteps: 6,
		});
		expect(sawCompletionReminder(result.requests)).toBe(false);
		expect(result.reply).toContain('hello');
	});

	it('submit_and_exit verified with green oracle finishes done', async () => {
		const verify = 'node -e "process.exit(0)"';
		const result = await runLoop({
			files: {
				'a.js': 'module.exports = 1;\n',
				'.CodeForge/oracle.json': JSON.stringify({ commands: [verify] }),
			},
			task: 'Export 2 from a.js.',
			humanInLoop: true,
			weakProfile: false,
			script: [
				callTool('read', { path: 'a.js' }),
				callTool('edit', {
					path: 'a.js',
					old_string: 'module.exports = 1;',
					new_string: 'module.exports = 2;',
				}),
				callTool('submit_and_exit', {
					summary: 'a.js exports 2.',
					verified: true,
				}),
			],
			maxSteps: 8,
		});
		expect(result.reply).toContain('a.js exports 2.');
		expect(result.reply).not.toMatch(/^blocked:/);
		expect(sawCompletionReminder(result.requests)).toBe(false);
		const submitRow = result.activities.find(a => a.tool === 'submit_and_exit');
		expect(submitRow?.detail ?? '').not.toMatch(/Accepted|a\.js exports 2/);
	});

	it('submit_and_exit verified with red oracle continues', async () => {
		const verify = 'node -e "process.exit(1)"';
		const result = await runLoop({
			files: {
				'a.js': 'module.exports = 1;\n',
				'.CodeForge/oracle.json': JSON.stringify({ commands: [verify] }),
			},
			task: 'Export 2 from a.js.',
			humanInLoop: true,
			weakProfile: false,
			script: [
				callTool('read', { path: 'a.js' }),
				callTool('edit', {
					path: 'a.js',
					old_string: 'module.exports = 1;',
					new_string: 'module.exports = 2;',
				}),
				callTool('submit_and_exit', {
					summary: 'a.js exports 2.',
					verified: true,
				}),
				reply({ content: 'blocked: oracle still red' }),
			],
			maxSteps: 10,
		});
		expect(blob(result.requests)).toMatch(/submit_and_exit was refused|Oracle|still red|exit/i);
		expect(result.reply).toMatch(/blocked:/i);
	});

	it('exhausted verification nudges finish blocked unverified, not done', async () => {
		const result = await runLoop({
			files: { 'notes.md': 'plan\n' },
			task: 'Add a line to notes.md.',
			sessionId: 'unverified-note',
			humanInLoop: true,
			weakProfile: false,
			script: [
				callTool('read', { path: 'notes.md' }),
				callTool('edit', {
					path: 'notes.md',
					old_string: 'plan',
					new_string: 'plan\ndone',
				}),
				...Array.from({ length: 6 }, () => reply({ content: 'Updated notes.md.' })),
			],
			maxSteps: 12,
		});
		expect(
			result.activities.some(a => /no verification recorded|unverified/i.test(a.label ?? ''))
		).toBe(true);
		expect(result.reply).toBe('Updated notes.md.');
		expect(result.reply).not.toMatch(/no build\/test was verified|Guardrail:|Experiment loop:|### Method coach/i);
		const prevHome = process.env.CODEFORGE_HOME;
		process.env.CODEFORGE_HOME = result.codeforgeHome;
		try {
			const log = fs.readFileSync(transcriptPath(result.workspaceRoot, 'unverified-note'), 'utf8');
			expect(log).toMatch(/no build\/test was verified|unverified|no automated verification/i);
		} finally {
			if (prevHome === undefined) delete process.env.CODEFORGE_HOME;
			else process.env.CODEFORGE_HOME = prevHome;
		}
	});

	it('Ask mode finishes in prose after tools', async () => {
		const result = await runLoop({
			files: { 'a.ts': 'const x = 1;\n' },
			task: 'What is in a.ts?',
			askMode: true,
			humanInLoop: true,
			weakProfile: false,
			script: [
				callTool('read', { path: 'a.ts' }),
				reply({ content: 'It declares x.' }),
			],
			maxSteps: 6,
		});
		expect(sawCompletionReminder(result.requests)).toBe(false);
		expect(result.reply).toContain('declares x');
	});

	it('Explore mode finishes in prose after tools', async () => {
		const result = await runLoop({
			files: { 'a.ts': 'const x = 1;\n' },
			task: 'What is in a.ts?',
			exploreOnly: true,
			humanInLoop: true,
			weakProfile: false,
			script: [
				callTool('read', { path: 'a.ts' }),
				reply({ content: 'It declares x.' }),
			],
			maxSteps: 6,
		});
		expect(sawCompletionReminder(result.requests)).toBe(false);
		expect(result.reply).toContain('declares x');
	});

	it('two closed-explore rounds demand an effect and keep the turn open', async () => {
		const result = await runLoop({
			files: { 'a.ts': 'const x = 1;\n' },
			task: 'Read a.ts repeatedly.',
			humanInLoop: true,
			weakProfile: false,
			modelProfilePatch: {
				loop: { stallThreshold: 3, consecutiveMistakeLimit: 6, exploreCap: true },
			},
			script: Array.from({ length: 12 }, () => callTool('read', { path: 'a.ts' })),
			maxSteps: 14,
			hardCap: 14,
		});
		const labels = result.activities.map(a => a.label ?? '').join('\n');
		const msgs = result.requests.map(r => JSON.stringify(r.body.messages ?? [])).join('\n');
		expect(labels).toMatch(/Closed explore/i);
		expect(labels).toMatch(/Closed explore — need effect/i);
		expect(labels).not.toMatch(/Stopped — no effect/i);
		expect(result.reply).not.toMatch(/^done$/i);
		expect(msgs).toMatch(/Call an effectful tool now/);
		expect(msgs).not.toMatch(/paused because|files were re-read without a change/i);
		expect(msgs).not.toMatch(/IDENTICAL_STALL_RECOVERY/);
	});

	it('two closed-explore rounds keep the turn open for an edit', async () => {
		const result = await runLoop({
			files: { 'a.ts': 'const x = 1;\n' },
			task: 'Change x to 2.',
			humanInLoop: true,
			weakProfile: false,
			guardrailOverrides: [{ id: 'guard.require-build-after-writes', enabled: false }],
			config: { 'codeforge.ai.toolGroups': ['core', 'shell'] },
			script: [
				callTool('read', { path: 'a.ts' }),
				callTool('read', { path: 'a.ts' }),
				callTool('read', { path: 'a.ts' }),
				callTool('edit', {
					path: 'a.ts',
					old_string: 'const x = 1;',
					new_string: 'const x = 2;',
				}),
				reply({ content: 'x is 2.' }),
				reply({ content: 'blocked: stopping after edit' }),
			],
			maxSteps: 12,
		});
		expect(result.files.get('a.ts')).toContain('x = 2');
		expect(result.activities.map(a => a.label ?? '')).toContain('Closed explore — need effect');
		expect(result.activities.map(a => a.label ?? '')).not.toContain('Stopped — no effect');
	});
});

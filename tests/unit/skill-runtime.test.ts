import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { parseLoopArgs } from '../../extensions/codeforge/src/agent/chatLoop';
import { findCustomAgent, loadCustomAgents } from '../../extensions/codeforge/src/agent/customAgents';
import { applyGoalToTask, formatGoalPrompt } from '../../extensions/codeforge/src/sessions/sessionGoal';
import { formatStatusline, readCliConfig, writeCliConfig } from '../../extensions/codeforge/src/cli/cliConfig';
import {
	isAutomationDue,
	listAutomations,
	parseScheduleMs,
	writeAutomation,
} from '../../extensions/codeforge/src/automations/automationStore';
import { listSlashCommands, parseSlashInput } from '../../extensions/codeforge/src/views/slashCommands';
import { formatSkillCatalogForTool } from '../../extensions/codeforge/src/skills/skillCatalog';

describe('slash runtime', () => {
	it('lists the new slash commands', () => {
		const names = listSlashCommands().map(c => c.name);
		for (const name of ['goal', 'loop', 'rename-chat', 'shell', 'onboard', 'review-bugbot', 'review-security']) {
			expect(names).toContain(name);
		}
	});

	it('parses /loop and /shell', () => {
		expect(parseSlashInput('/loop 5m run tests')).toEqual({ command: 'loop', args: '5m run tests' });
		expect(parseSlashInput('/shell git status')).toEqual({ command: 'shell', args: 'git status' });
	});
});

describe('chat loop parser', () => {
	it('parses interval prompts and stop', () => {
		expect(parseLoopArgs('stop')).toEqual({ stop: true });
		expect(parseLoopArgs('5m run the tests')).toEqual({
			stop: false,
			intervalMs: 300_000,
			prompt: 'run the tests',
		});
		expect(parseLoopArgs('5s too fast')).toEqual(
			expect.objectContaining({ error: expect.stringMatching(/15s/) })
		);
	});
});

describe('session goal', () => {
	it('injects an open goal into the task', () => {
		expect(formatGoalPrompt({ text: 'Ship canvas', status: 'open' })).toMatch(/Ship canvas/);
		expect(applyGoalToTask('continue', { text: 'Ship canvas', status: 'open' })).toMatch(/Ship canvas/);
		expect(applyGoalToTask('continue', { text: 'Ship canvas', status: 'done' })).toBe('continue');
	});
});

describe('custom agents', () => {
	it('loads a workspace agent by mode name', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-agents-'));
		const dir = path.join(root, '.CodeForge', 'agents');
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(
			path.join(dir, 'docs.md'),
			'---\nname: docs\ndescription: Write docs\n---\n\nWrite the missing README section.\n'
		);
		const loaded = await loadCustomAgents(root);
		expect(loaded.some(a => a.name === 'docs')).toBe(true);
		const found = await findCustomAgent('docs', root);
		expect(found?.prompt).toMatch(/README/);
	});
});

describe('cli config', () => {
	it('formats the status line from a temp config', () => {
		const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cf-cli-')), 'cli-config.json');
		writeCliConfig({ statusline: 'codeforge {model} {workspace}' }, file);
		const cfg = readCliConfig(file);
		expect(formatStatusline(cfg.statusline, { model: 'qwen', workspace: 'repo' })).toBe(
			'codeforge qwen repo'
		);
	});
});

describe('automations', () => {
	it('marks a never-run interval job as due', () => {
		expect(parseScheduleMs('5m')).toBe(300_000);
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-auto-'));
		writeAutomation(
			{
				id: 'nightly',
				schedule: '5m',
				workspace: dir,
				task: 'run tests',
				enabled: true,
			},
			dir
		);
		const jobs = listAutomations(dir);
		expect(jobs).toHaveLength(1);
		expect(isAutomationDue(jobs[0])).toBe(true);
	});
});

describe('skill catalog budget', () => {
	it('keeps a higher default catalog cap', () => {
		expect(formatSkillCatalogForTool.length).toBeGreaterThanOrEqual(0);
		const src = fs.readFileSync(
			path.join(__dirname, '..', '..', 'extensions', 'codeforge', 'src', 'skills', 'skillCatalog.ts'),
			'utf8'
		);
		expect(src).toMatch(/maxChars = 8000/);
	});
});

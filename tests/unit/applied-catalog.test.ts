import { buildAppliedCatalog, formatAlwaysApplyDiskRules } from '../../extensions/codeforge/src/settings/appliedCatalog';
import type { GovernanceState } from '../../extensions/codeforge/src/governance/types';

const governance: GovernanceState = {
	version: 1,
	skills: [
		{
			id: 'skill.agent-workflow',
			kind: 'skill',
			title: 'Agent workflow',
			content: 'read then edit',
			enabled: true,
			builtin: true,
			triggers: ['edit'],
		},
	],
	rules: [
		{
			id: 'rule.small-diffs',
			kind: 'rule',
			title: 'Small diffs',
			content: 'keep diffs small',
			enabled: true,
			builtin: true,
		},
	],
	policies: [
		{
			id: 'policy.write-budget',
			kind: 'policy',
			title: 'Write budget',
			content: 'Pause after the write budget.',
			enabled: true,
			builtin: true,
		},
	],
	guardrails: [
		{
			id: 'guard.require-build',
			kind: 'guardrail',
			title: 'Require build',
			content: 'Block finish while the build is red.',
			enabled: true,
			builtin: true,
			gateId: 'require_build_after_writes',
		},
	],
};

describe('applied catalog', () => {
	it('lists disk skills with origin and skill-tool delivery', () => {
		const catalog = buildAppliedCatalog({
			governance,
			diskSkills: [
				{
					id: 'disk-review',
					scope: 'workspace',
					title: 'Disk review',
					content: 'secret skill body',
					triggers: ['review'],
				},
			],
			diskRules: [
				{
					id: 'disk-always',
					scope: 'user',
					title: 'Always disk',
					content: 'Always apply this rule.',
					globs: [],
					alwaysApply: true,
				},
			],
			mcpServers: [
				{
					id: 'fs',
					name: 'Filesystem',
					enabled: true,
					transport: 'stdio',
				},
			],
		});

		const disk = catalog.skills.find(s => s.id === 'disk-review');
		expect(disk).toEqual(
			expect.objectContaining({
				origin: 'workspace',
				delivery: 'skill-tool',
				toggle: true,
				enabled: true,
			})
		);
		expect(catalog.skills.some(s => s.id === 'skill.agent-workflow' && s.delivery === 'prompt')).toBe(true);
		expect(catalog.rules.find(r => r.id === 'disk-always')?.alwaysApply).toBe(true);
		expect(catalog.rules.find(r => r.id === 'disk-always')?.toggle).toBe(true);
		expect(catalog.policies[0]?.effect).toContain('write budget');
		expect(catalog.guardrails[0]?.gateId).toBe('require_build_after_writes');
		expect(catalog.mcp[0]?.name).toBe('Filesystem');
	});

	it('injects only alwaysApply disk rules and leaves skill bodies out', () => {
		const section = formatAlwaysApplyDiskRules([
			{
				id: 'always',
				scope: 'workspace',
				title: 'Always',
				content: 'Keep the public API stable.',
				globs: [],
				alwaysApply: true,
			},
			{
				id: 'glob',
				scope: 'workspace',
				title: 'Glob only',
				content: 'This glob rule must stay out.',
				globs: ['*.ts'],
				alwaysApply: false,
			},
			{
				id: 'disabled',
				scope: 'workspace',
				title: 'Disabled',
				content: 'Disabled always rule must stay out.',
				globs: [],
				alwaysApply: true,
				enabled: false,
			},
		]);
		expect(section).toContain('Keep the public API stable.');
		expect(section).not.toContain('This glob rule must stay out.');
		expect(section).not.toContain('Disabled always rule must stay out.');
		expect(section).not.toContain('secret skill body');
	});
});

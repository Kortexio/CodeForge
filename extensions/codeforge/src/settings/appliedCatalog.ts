/**
 * What the agent actually applies: governance items plus disk skills/rules and MCP servers.
 * Disk skills and rules can be edited and disabled. A disk skill body enters the prompt only when the agent calls `skill`.
 */

import type { GovernanceState } from '../governance/types';
import type { McpServerConfig } from './aiSettingsStore';
import type { RuleDoc, SkillDoc } from '../skills/skillsRulesLoader';

export type AppliedOrigin = 'governance' | 'extension' | 'user' | 'workspace';
export type AppliedDelivery = 'prompt' | 'skill-tool' | 'loop';

export interface AppliedSkill {
	id: string;
	title: string;
	origin: AppliedOrigin;
	delivery: AppliedDelivery;
	enabled: boolean;
	toggle: boolean;
}

export interface AppliedRule {
	id: string;
	title: string;
	origin: AppliedOrigin;
	delivery: AppliedDelivery;
	enabled: boolean;
	alwaysApply: boolean;
	toggle: boolean;
}

export interface AppliedPolicy {
	id: string;
	title: string;
	enabled: boolean;
	effect: string;
}

export interface AppliedGuardrail {
	id: string;
	title: string;
	gateId: string;
	enabled: boolean;
	effect: string;
}

export interface AppliedMcp {
	id: string;
	name: string;
	enabled: boolean;
	transport: string;
}

export interface AppliedCatalog {
	skills: AppliedSkill[];
	rules: AppliedRule[];
	policies: AppliedPolicy[];
	guardrails: AppliedGuardrail[];
	mcp: AppliedMcp[];
}

function skillOrigin(scope: SkillDoc['scope']): AppliedOrigin {
	if (scope === 'extension' || scope === 'system') return 'extension';
	if (scope === 'user' || scope === 'global') return 'user';
	return 'workspace';
}

function ruleOrigin(scope: RuleDoc['scope']): AppliedOrigin {
	if (scope === 'extension' || scope === 'system') return 'extension';
	if (scope === 'user') return 'user';
	return 'workspace';
}

export function buildAppliedCatalog(input: {
	governance: GovernanceState;
	diskSkills: SkillDoc[];
	diskRules: RuleDoc[];
	mcpServers: McpServerConfig[];
}): AppliedCatalog {
	const skills: AppliedSkill[] = input.governance.skills.map(s => ({
		id: s.id,
		title: s.title,
		origin: 'governance',
		delivery: 'prompt',
		enabled: s.enabled,
		toggle: true,
	}));
	const seen = new Set(skills.map(s => s.id.toLowerCase()));
	for (const s of input.diskSkills) {
		const key = s.id.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		skills.push({
			id: s.id,
			title: s.title,
			origin: skillOrigin(s.scope),
			delivery: 'skill-tool',
			enabled: s.enabled !== false,
			toggle: true,
		});
	}

	const rules: AppliedRule[] = input.governance.rules.map(r => ({
		id: r.id,
		title: r.title,
		origin: 'governance',
		delivery: 'prompt',
		enabled: r.enabled,
		alwaysApply: true,
		toggle: true,
	}));
	for (const r of input.diskRules) {
		rules.push({
			id: r.id,
			title: r.title,
			origin: ruleOrigin(r.scope),
			delivery: r.alwaysApply ? 'prompt' : 'loop',
			enabled: r.enabled !== false,
			alwaysApply: r.alwaysApply,
			toggle: true,
		});
	}

	return {
		skills,
		rules,
		policies: input.governance.policies.map(p => ({
			id: p.id,
			title: p.title,
			enabled: p.enabled,
			effect: p.enabled
				? p.content.trim() || p.description || 'Enabled policy in the agent loop.'
				: 'Disabled. The loop does not apply this policy.',
		})),
		guardrails: input.governance.guardrails.map(g => ({
			id: g.id,
			title: g.title,
			gateId: g.gateId,
			enabled: g.enabled,
			effect: g.enabled
				? g.content.trim() || g.description || `Hard gate ${g.gateId} in the agent loop.`
				: 'Disabled. The loop does not enforce this gate.',
		})),
		mcp: input.mcpServers.map(m => ({
			id: m.id,
			name: m.name || m.id,
			enabled: m.enabled !== false,
			transport: m.transport || (m.url ? 'http' : 'stdio'),
		})),
	};
}

export function formatAlwaysApplyDiskRules(
	rules: RuleDoc[],
	charBudget = 1800
): string {
	const applied = rules.filter(r => r.enabled !== false && r.alwaysApply);
	if (!applied.length) return '';
	let remaining = charBudget;
	const lines: string[] = [];
	for (const r of applied) {
		const full = `- ${r.title}: ${r.content.trim()}`;
		const short = r.description ? `- ${r.title}: ${r.description.trim()}` : '';
		const pick = full.length <= remaining ? full : short && short.length <= remaining ? short : '';
		if (!pick) continue;
		lines.push(pick);
		remaining -= pick.length + 1;
	}
	if (!lines.length) return '';
	return ['## Disk Rules', ...lines].join('\n');
}

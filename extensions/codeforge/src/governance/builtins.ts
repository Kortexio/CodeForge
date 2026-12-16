/**
 * Default skills / rules / policies / guardrails for CodeForge Agent.
 *
 * Tone: neutral instructions that agree with the system prompt and the tool descriptions.
 * Anything the IDE enforces lives in code (oracle, gates), not here.
 */

import {
	GovernanceState,
	SkillItem,
	RuleItem,
	PolicyItem,
	GuardrailItem,
} from './types';

function now(): string {
	return new Date().toISOString();
}

export function builtinSkills(): SkillItem[] {
	return [
		{
			id: 'skill.agent-workflow',
			kind: 'skill',
			title: 'Agent workflow',
			description: 'Understand → edit one concern at a time → verify only when Oracle-after-writes is on',
			triggers: ['agent', 'implement', 'fix', 'build', 'criar', 'implementar'],
			enabled: true,
			builtin: true,
			updatedAt: now(),
			content: [
				'Loop: understand the target → change one concern at a time (`edit` for existing files, `write` for new files) → move on to the next concern. When the Oracle-after-writes guardrail is on, the IDE runs the recorded verification; fix the errors it reports. When it is off, do not run the build or test suite unless the user asked.',
				'A saved plan or a document that lists the steps authorizes all of them: when one step is done, start the next in the same turn. Do not ask for approval or confirmation to continue.',
				'Confirm that the types, methods and routes you use exist (search/symbols) before calling them.',
				'After a failed build/test, fix the listed errors first; unrelated refactors can wait.',
				'When the Oracle-after-writes guardrail is on, the task is done when that verification is green; the IDE runs it after writes and before you finish. When it is off, finish without running the build or test suite unless the user asked. If you cannot finish, reply with `blocked: <reason>`.',
				'Final reply: what changed and how to run it.',
			].join('\n'),
		},
		{
			id: 'skill.harness-weak-models',
			kind: 'skill',
			title: 'Working style for local models',
			description: 'Small steps with frequent verification',
			triggers: ['weak', 'harness', 'local model', 'ollama'],
			enabled: true,
			builtin: true,
			updatedAt: now(),
			content: [
				'1. One file and one concern at a time, then the next, until the listed steps are done or the step budget runs out. Existing files: `edit` with an exact old_string. New files: `write`.',
				'2. Confirm API signatures with retrieve (then read); use search only with a concrete pattern from a tool result.',
				'3. Read each file once, in full. Use startLine+limit only when read says the file exceeds the character cap. Do not read a file again after it is in the chat.',
				'4. After two or three edits, build or test.',
				'5. When the task comes from a card (docs/C*.md), its acceptance criteria are the plan.',
			].join('\n'),
		},
	];
}

export function builtinRules(): RuleItem[] {
	return [
		{
			id: 'rule.safety',
			kind: 'rule',
			title: 'Safety',
			description: 'Default safety constraints',
			enabled: true,
			builtin: true,
			updatedAt: now(),
			content:
				'Use relative workspace paths. Destructive shell commands need user approval. Use the project roots listed in STABLE FACTS; confirm APIs with search/retrieve before using them.',
		},
		{
			id: 'rule.small-diffs',
			kind: 'rule',
			title: 'Small diffs',
			description: 'Prefer surgical edits',
			enabled: true,
			builtin: true,
			updatedAt: now(),
			content:
				'Change existing files with `edit`; rewrite a whole file only when most of it changes. Keep scope to what the user asked and avoid duplicate types/files.',
		},
		{
			id: 'rule.build-loop',
			kind: 'rule',
			title: 'Build loop',
			description: 'Build/test after meaningful edits',
			enabled: true,
			builtin: true,
			updatedAt: now(),
			content:
				'When the Oracle-after-writes guardrail is on, the IDE runs the recorded verification after edits. Do not run that suite yourself. When the guardrail is off, do not run the build or test suite unless the user asked. After a failed verification, fix those errors before adding features.',
		},
	];
}

export function builtinPolicies(): PolicyItem[] {
	return [
		{
			id: 'policy.approval-defaults',
			kind: 'policy',
			title: 'Approval defaults',
			description: 'How mutating tools are approved',
			enabled: true,
			builtin: true,
			updatedAt: now(),
			params: {
				autoApproveReadonly: true,
				respectAutoMode: true,
			},
			content:
				'Readonly tools never need approval. Mutating tools follow ApprovalPolicy / Auto mode. Auto mode may allow write+shell for the session.',
		},
		{
			id: 'policy.write-budget',
			kind: 'policy',
			title: 'Write budget',
			description: 'Run the oracle after N writes without a build',
			enabled: true,
			builtin: true,
			updatedAt: now(),
			params: {
				maxWritesWithoutBuild: 3,
			},
			content:
				'After N file writes without a successful build/test, the IDE runs the project build/test (oracle) and returns the result to the agent.',
		},
		{
			id: 'policy.failed-build-discipline',
			kind: 'policy',
			title: 'Failed-build discipline',
			description: 'While build is red, prioritize fixes',
			enabled: true,
			builtin: true,
			updatedAt: now(),
			params: {
				blockExploreWhileBuildRed: true,
			},
			content:
				'After a failed build, work on the reported errors (targeted read/fix) until the build succeeds.',
		},
		{
			id: 'policy.evidence-only',
			kind: 'policy',
			title: 'Evidence only',
			description: 'Final claims must match a tool result from this turn',
			enabled: true,
			builtin: true,
			updatedAt: now(),
			content:
				'State only what a tool result in this turn shows. A luminance grid, an exit code, or a file body is the fact. Do not say a character moved, a screen changed, or a test passed unless that result shows the change. A coordinate or measurement that is absent from the tool results is not a result. If the user contradicts a claim, the tool result wins. Do not ask the user to click, focus, or open the page.',
		},
	];
}

export function builtinGuardrails(): GuardrailItem[] {
	return [
		{
			id: 'guard.build-fix-gate',
			kind: 'guardrail',
			gateId: 'build_fix_gate',
			title: 'Build-fix gate',
			description: 'After a failed build, return the error list and focus the fix phase',
			enabled: true,
			builtin: true,
			updatedAt: now(),
			params: {
				blockExploreWhileBuildRed: true,
			},
			content:
				'When build/test exits ≠ 0, the error list is kept in STABLE FACTS. Weak profile: after 3 reads with a red build, broad exploration is refused until an edit or build.',
		},
		{
			id: 'guard.require-build-after-writes',
			kind: 'guardrail',
			gateId: 'require_build_after_writes',
			title: 'Oracle after writes',
			description: 'Run build/test automatically after N writes',
			enabled: true,
			builtin: true,
			updatedAt: now(),
			params: {
				maxWritesWithoutBuild: 3,
			},
			content:
				'After N successful writes without a build/test, the IDE runs the oracle and appends its result.',
		},
		{
			id: 'guard.require-plan-before-writes',
			kind: 'guardrail',
			gateId: 'require_plan_before_writes',
			title: 'Plan before writes',
			description: 'Off by default — cards and the orchestrator provide the plan',
			enabled: false,
			builtin: true,
			updatedAt: now(),
			content:
				'When enabled: before the first write, suggest wiki document id=task-plan with a checklist and Definition of Done.',
		},
		{
			id: 'guard.require-failing-test-before-impl',
			kind: 'guardrail',
			gateId: 'require_failing_test_before_impl',
			title: 'TDD: failing test before impl',
			description: 'Optional — off by default (advice only when on)',
			enabled: false,
			builtin: true,
			updatedAt: now(),
			params: {
				maxImplWritesAfterRed: 3,
			},
			content:
				'When enabled: suggest a failing test before production writes.',
		},
		{
			id: 'guard.preserve-build-errors',
			kind: 'guardrail',
			gateId: 'preserve_build_errors_on_compact',
			title: 'Preserve build errors on compact',
			description: 'Keep compiler errors across compact',
			enabled: true,
			builtin: true,
			updatedAt: now(),
			content:
				'Keep openErrors / last build failure in STABLE FACTS and re-inject after compact.',
		},
		{
			id: 'guard.block-mass-rewrite',
			kind: 'guardrail',
			gateId: 'block_mass_rewrite',
			title: 'Large-file rewrite gate',
			description: 'Weak profile: full rewrite of a large existing file is refused in favour of edit',
			enabled: true,
			builtin: true,
			updatedAt: now(),
			params: {
				maxConsecutiveFileWrites: 8,
				largeFileLines: 60,
			},
			content:
				'Weak profile: `write` over an existing file with more than N lines is refused; the agent uses `edit` instead.',
		},
		{
			id: 'guard.anti-explore-loop',
			kind: 'guardrail',
			gateId: 'anti_explore_loop',
			title: 'Anti explore-loop',
			description: 'Retired — toolsets per phase replace it',
			enabled: false,
			builtin: true,
			updatedAt: now(),
			content: 'Retired: phase toolsets decide which tools are available.',
		},
	];
}

export function builtinGovernanceState(): GovernanceState {
	return {
		version: 7,
		skills: builtinSkills(),
		rules: builtinRules(),
		policies: builtinPolicies(),
		guardrails: builtinGuardrails(),
	};
}

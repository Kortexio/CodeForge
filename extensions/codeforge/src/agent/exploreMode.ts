/**
 * Read-only explore agent mode — broad codebase questions only.
 */

import type { AgentModeDefinition } from './agentModes';

export const EXPLORE_MODE: AgentModeDefinition = {
	id: 'explore',
	title: 'Explore',
	description: 'Read-only exploration subagent for broad “where is X” questions.',
	systemPrompt: [
		'### Explore mode (read-only)',
		'You only use read, list, search, retrieve, symbols, and wiki_read.',
		'Do not write, edit, delete, or run shell/dotnet.',
		'Start with retrieve. Read each file once, in full.',
		'Return a short findings summary and cite paths as path:startLine-endLine.',
		'Example:',
		'findings: Cart totals are computed in Services/Cart.cs',
		'- Services/Cart.cs:40-88',
	].join('\n'),
	toolNamespaces: undefined,
	skillHints: [],
};

/** Step budget for an explore sub-run. Unknown values use medium. */
export function exploreStepBudget(thoroughness: unknown): number {
	const t = String(thoroughness ?? '')
		.trim()
		.toLowerCase()
		.replace(/[_-]+/g, ' ');
	if (t === 'quick' || t === 'low') return 6;
	if (t === 'very thorough' || t === 'high') return 24;
	return 12;
}

/**
 * What the parent model sees after delegate_task.
 * File bodies the child pasted are dropped. The transcript path stays off this text.
 */
export function formatSubagentReport(reply: string, toolCount: number): string {
	const lines = String(reply ?? '').split('\n');
	const kept: string[] = [];
	let skipping = false;
	for (const line of lines) {
		if (/^FILE .+ lines \d+-\d+\/\d+/.test(line) || /exceeds the read cap/.test(line)) {
			skipping = true;
			continue;
		}
		if (skipping) {
			const trimmed = line.trim();
			if (
				trimmed === '' ||
				/^\s*\d+\|/.test(line) ||
				/^\(lines \d+-\d+ of \d+\)$/.test(trimmed) ||
				/^\(end of file/.test(trimmed) ||
				/^\(more: startLine=/.test(trimmed) ||
				trimmed === 'The body was not returned.' ||
				trimmed.startsWith('Call retrieve or search') ||
				trimmed.startsWith('Narrow startLine')
			) {
				if (trimmed === '') skipping = false;
				continue;
			}
			skipping = false;
		}
		kept.push(line);
	}
	const body = kept.join('\n').replace(/\n{3,}/g, '\n\n').trim();
	return `Subagent report (${toolCount} tools):\n${body}`;
}

/** Tool names allowed for the explore subagent. */
export const EXPLORE_TOOL_NAMES = new Set([
	'read',
	'list',
	'search',
	'retrieve',
	'symbols',
	'wiki_read',
	'wiki_search',
	'wiki_facts',
	'references',
	'definition',
]);

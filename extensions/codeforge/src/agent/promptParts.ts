/**
 * Step-1 prompt sizes. The cut waits until a live trace shows which part is largest.
 */

export type PromptPartInput = {
	system: number;
	tools: number;
	task: number;
	priorTranscript: number;
	sessionHistory: number;
	other?: number;
};

export type PromptParts = PromptPartInput & { other: number; total: number };

export function promptPartBreakdown(parts: PromptPartInput): PromptParts {
	const other = parts.other ?? 0;
	const total = parts.system + parts.tools + parts.task + parts.priorTranscript + parts.sessionHistory + other;
	return { ...parts, other, total };
}

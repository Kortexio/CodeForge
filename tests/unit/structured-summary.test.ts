import {
	splitStructuredSummary,
	stripCheckpointForChat,
} from '../../extensions/codeforge/src/agent/structuredCompaction';

const TEMPLATE = `Intro the user should see.

## Objective
- Ship the arena

## Requirements
- (none)

## Decisions
- (none)

## Work State
### Completed
- (none)

### Active
- configs

### Blocked
- (none)

## Next Move
1. Write the core loop

## Relevant Files
- \`src/main.ts\`: entry

## Important Context
- (none)
`;

describe('structured summary collapse', () => {
	it('keeps prose and separates our template', () => {
		const split = splitStructuredSummary(TEMPLATE);
		expect(split.prose).toBe('Intro the user should see.');
		expect(split.checkpoint).toContain('## Objective');
		expect(split.checkpoint).toContain('## Next Move');
	});

	it('leaves a reply without the template intact', () => {
		const split = splitStructuredSummary('The build is green.');
		expect(split.prose).toBe('The build is green.');
		expect(split.checkpoint).toBeUndefined();
	});

	it('hides a template-only reply from the chat body', () => {
		const split = splitStructuredSummary(TEMPLATE.replace('Intro the user should see.\n\n', ''));
		expect(split.prose).toBe('');
		expect(split.checkpoint).toContain('## Next Move');
	});

	it('hides a compact dump even when the model omits ## on the headings', () => {
		const dump = [
			'Objective',
			'Produzir um plano para as pendências.',
			'Requirements',
			'Plano em markdown.',
			'Work State',
			'Active',
			'Escrita do plano.',
			'Next Move',
			'Escrever o plano em fases.',
			'Relevant Files',
			'main.ts: orquestração',
		].join('\n');
		const split = splitStructuredSummary(dump);
		expect(split.prose).toBe('');
		expect(split.checkpoint).toContain('Objective');
		expect(split.checkpoint).toContain('Next Move');
		expect(stripCheckpointForChat(dump)).toBe('');
	});

	it('hides a streaming Objective heading before the rest of the template arrives', () => {
		expect(stripCheckpointForChat('Objective\nProduzir um plano para as pendências.')).toBe('');
	});

	it('keeps a normal reply that is not the template', () => {
		expect(stripCheckpointForChat('The clone is at phase 4.')).toBe('The clone is at phase 4.');
	});
});

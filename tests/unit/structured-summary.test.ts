import { splitStructuredSummary } from '../../extensions/codeforge/src/agent/structuredCompaction';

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

	it('keeps the next move visible when the reply is only the template', () => {
		const split = splitStructuredSummary(TEMPLATE.replace('Intro the user should see.\n\n', ''));
		expect(split.prose).toBe('Write the core loop');
		expect(split.checkpoint).toContain('## Next Move');
	});
});

import {
	buildCompactionPrompt,
	formatCheckpointUserMessage,
	formatVerificationLedger,
	looksLikeStructuredSummary,
} from './structuredCompaction';

function assert(cond: boolean, msg: string): void {
	if (!cond) throw new Error(msg);
}

const prompt = buildCompactionPrompt({ update: false, planHint: 'Focus: configs' });
assert(prompt.includes('## Objective'), 'template');
assert(prompt.includes('Focus: configs'), 'plan hint');
assert(looksLikeStructuredSummary('## Objective\nx\n## Work State\ny\n## Next Move\nz'), 'valid');
assert(!looksLikeStructuredSummary('just prose'), 'invalid');
const msg = formatCheckpointUserMessage('## Objective\n- hi', 'a.ts: L1-10');
assert(msg.includes('Checkpoint') && msg.includes('FILES ALREADY READ'), 'checkpoint msg');
const withVerify = formatCheckpointUserMessage('## Objective\n- hi', '', undefined, {
	lastVerifyCommand: 'npm test',
	lastVerifyError: 'AssertionError expected 1',
	openPlanIds: ['p1'],
	openTodoIds: ['t1'],
});
assert(withVerify.includes('VERIFICATION AND OPEN WORK'), 'verify ledger heading');
assert(withVerify.includes('npm test'), 'verify command');
assert(withVerify.includes('AssertionError'), 'verify error');
assert(withVerify.includes('p1') && withVerify.includes('t1'), 'open work ids');
assert(
	formatVerificationLedger({ lastVerifyCommand: 'dotnet test' }).includes('dotnet test'),
	'ledger helper'
);
assert(formatVerificationLedger({}) === '', 'empty ledger');

console.log('structuredCompaction.selftest: ok');

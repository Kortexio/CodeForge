/**
 * Diagnose-only finish gate + completion tool + spec self-check + runtime verify.
 */
import {
	countsAsRuntimeObserve,
	decideSubmitAndExit,
	isEffectfulTool,
	isOracleBuildOrTestCommand,
	shouldRefuseCompletionFinish,
	shouldRefuseDiagFinish,
	shouldRefusePlanFinish,
	shouldRefuseTodoFinish,
	shouldRequestRuntimeVerify,
	shouldRequestSpecSelfCheck,
} from './finishGate';

function assert(cond: boolean, msg: string): void {
	if (!cond) throw new Error(msg);
}

assert(isEffectfulTool('edit'), 'edit effectful');
assert(isEffectfulTool('browser_click'), 'click effectful');
assert(!isEffectfulTool('read'), 'read not effectful');
assert(!isEffectfulTool('browser_snapshot'), 'snapshot not effectful');
assert(isEffectfulTool('shell', 'npm test'), 'mutating shell effectful');
assert(!isEffectfulTool('shell', 'dir src'), 'readonly shell not effectful');
assert(!isEffectfulTool('shell', 'git status'), 'git status not effectful');
assert(!isEffectfulTool('shell', 'type README.md'), 'type not effectful');
assert(!countsAsRuntimeObserve('shell', 'dir'), 'readonly shell not runtime observe');
assert(isOracleBuildOrTestCommand('cargo test --quiet', ['cargo test']), 'recorded command (with extra args) is the oracle');
assert(!isOracleBuildOrTestCommand('dotnet test'), 'no stack is the oracle by name');
assert(
	!isOracleBuildOrTestCommand('echo npm test was mentioned', ['npm test']),
	'oracle match requires full command'
);

assert(
	shouldRefuseTodoFinish({ pendingTodos: 2, todoWorkThisTurn: true, nudges: 0 }),
	'open todos after work refuse finish'
);
assert(
	!shouldRefuseTodoFinish({ pendingTodos: 2, todoWorkThisTurn: true, nudges: 0, blocked: true }),
	'blocked checklist may finish'
);
assert(
	shouldRefuseTodoFinish({ pendingTodos: 2, todoWorkThisTurn: true, nudges: 1 }),
	'checklist keeps refusing while rows are open'
);
assert(
	!shouldRefuseTodoFinish({ pendingTodos: 0, todoWorkThisTurn: true, nudges: 0 }),
	'completed checklist may finish'
);
assert(
	shouldRefusePlanFinish({ pendingItems: 2, planWorkThisTurn: true, planFinishNudges: 3 }),
	'plan keeps refusing while items are open'
);
assert(
	!shouldRefusePlanFinish({ pendingItems: 2, planWorkThisTurn: false, planFinishNudges: 0 }),
	'stale plan without work this turn may finish'
);

assert(
	shouldRefuseCompletionFinish({
		requireCompletionTool: true,
		effectfulWriteCount: 1,
		pendingPlanItems: 0,
		pendingTodos: 0,
		verificationOutstanding: false,
	}),
	'Agent top-level with writes refuses prose finish'
);
assert(
	!shouldRefuseCompletionFinish({
		requireCompletionTool: true,
		effectfulWriteCount: 0,
		pendingPlanItems: 0,
		pendingTodos: 0,
		verificationOutstanding: false,
	}),
	'Agent with no open obligation may finish in prose'
);
assert(
	!shouldRefuseCompletionFinish({
		requireCompletionTool: false,
		effectfulWriteCount: 2,
		pendingPlanItems: 1,
		pendingTodos: 1,
		verificationOutstanding: true,
	}),
	'subagent / non-build does not require submit_and_exit'
);
assert(
	!shouldRefuseCompletionFinish({
		requireCompletionTool: true,
		effectfulWriteCount: 1,
		pendingPlanItems: 0,
		pendingTodos: 0,
		verificationOutstanding: false,
		submitted: true,
	}),
	'submit clears completion refusal'
);
assert(
	!shouldRefuseCompletionFinish({
		requireCompletionTool: true,
		effectfulWriteCount: 1,
		pendingPlanItems: 0,
		pendingTodos: 0,
		verificationOutstanding: true,
		blocked: true,
	}),
	'blocked clears completion refusal'
);

assert(
	decideSubmitAndExit({
		summary: 'done',
		verified: true,
		changedFiles: true,
		oracleGreen: true,
		oracleNone: false,
		hasVerifyCommands: true,
	}).action === 'done',
	'submit verified + green → done'
);
assert(
	decideSubmitAndExit({
		summary: 'done',
		verified: true,
		changedFiles: true,
		oracleGreen: false,
		oracleNone: false,
		hasVerifyCommands: true,
	}).action === 'continue',
	'submit verified + red → continue'
);
assert(
	decideSubmitAndExit({
		summary: 'done',
		verified: false,
		changedFiles: true,
		oracleGreen: true,
		oracleNone: false,
		hasVerifyCommands: true,
	}).action === 'continue',
	'submit verified=false → continue'
);
assert(
	decideSubmitAndExit({
		summary: 'done',
		verified: true,
		changedFiles: true,
		oracleGreen: false,
		oracleNone: true,
		hasVerifyCommands: false,
	}).action === 'done',
	'submit with intentional none → done'
);
assert(
	decideSubmitAndExit({
		summary: 'done',
		verified: true,
		changedFiles: true,
		oracleGreen: false,
		oracleNone: false,
		hasVerifyCommands: false,
	}).action === 'continue',
	'submit without verify commands → continue'
);
assert(
	decideSubmitAndExit({
		summary: 'done',
		verified: true,
		changedFiles: true,
		oracleGreen: false,
		oracleNone: false,
		hasVerifyCommands: false,
		requireVerification: false,
	}).action === 'done',
	'submit with Oracle-after-writes off → done'
);
assert(
	decideSubmitAndExit({
		summary: 'done',
		verified: true,
		changedFiles: true,
		oracleGreen: true,
		oracleNone: false,
		hasVerifyCommands: true,
		blockingRuntimeIssues: ["(pageError) TypeError: Cannot read properties of undefined (reading 'timerA')"],
	}).action === 'continue',
	'submit verified + green + After-state TypeError → continue'
);
assert(
	decideSubmitAndExit({
		summary: 'done',
		verified: true,
		changedFiles: true,
		oracleGreen: true,
		oracleNone: false,
		hasVerifyCommands: true,
		blockingRuntimeIssues: [],
	}).action === 'done',
	'submit verified + green + clean After-state → done'
);

assert(
	shouldRefuseDiagFinish({
		effectfulCount: 0,
		anyToolCount: 5,
		diagFinishNudges: 0,
	}),
	'explore-only refuse'
);

assert(
	!shouldRefuseDiagFinish({
		effectfulCount: 0,
		anyToolCount: 5,
		diagFinishNudges: 0,
		blocked: true,
	}),
	'blocked allows'
);

assert(
	!shouldRefuseDiagFinish({ effectfulCount: 0, anyToolCount: 0, diagFinishNudges: 0 }),
	'no tools at all is a plain answer in chat'
);
assert(
	shouldRefuseDiagFinish({ effectfulCount: 0, anyToolCount: 0, diagFinishNudges: 0, requireEffect: true }),
	'implementation sub-run: a prose plan with no tool is refused (CS6 C05)'
);
assert(
	!shouldRefuseDiagFinish({ effectfulCount: 1, anyToolCount: 1, diagFinishNudges: 0, requireEffect: true }),
	'implementation sub-run with an edit may finish'
);

assert(
	!shouldRefuseDiagFinish({ effectfulCount: 0, anyToolCount: 5, diagFinishNudges: 0, humanInLoop: true }),
	'IDE chat: a read-only answer after tools finishes without a refusal'
);
assert(
	shouldRefuseDiagFinish({
		effectfulCount: 0,
		anyToolCount: 0,
		diagFinishNudges: 0,
		requireEffect: true,
		humanInLoop: true,
	}),
	'IDE chat: an orchestrator implementation item still needs an effectful tool'
);

assert(
	!shouldRefuseDiagFinish({
		effectfulCount: 1,
		anyToolCount: 5,
		diagFinishNudges: 0,
	}),
	'effectful allows'
);

assert(
	!shouldRefuseDiagFinish({
		effectfulCount: 0,
		anyToolCount: 0,
		diagFinishNudges: 0,
	}),
	'no tools allows (direct reply)'
);

assert(
	!shouldRefuseDiagFinish({
		effectfulCount: 0,
		anyToolCount: 3,
		diagFinishNudges: 0,
		planMode: true,
	}),
	'plan allows'
);

assert(
	!shouldRefuseDiagFinish({
		effectfulCount: 0,
		anyToolCount: 3,
		diagFinishNudges: 0,
		exploreOnly: true,
	}),
	'exploreOnly allows diagnose-only finish'
);

assert(
	!shouldRequestSpecSelfCheck({
		verifiedGreen: true,
		writtenSourceCount: 1,
		readSpecCount: 1,
		writtenTestCount: 0,
		specCheckNudges: 0,
		exploreOnly: true,
	}),
	'exploreOnly skips spec self-check'
);

assert(
	!shouldRequestRuntimeVerify({
		verifiedGreen: true,
		writtenSourceCount: 1,
		runtimeObserveCount: 0,
		runtimeVerifyNudges: 0,
		exploreOnly: true,
	}),
	'exploreOnly skips runtime verify'
);

assert(
	!shouldRefuseDiagFinish({
		effectfulCount: 0,
		anyToolCount: 3,
		diagFinishNudges: 2,
		maxDiagFinishNudges: 2,
	}),
	'cap exhausted allows'
);

assert(
	shouldRefuseDiagFinish({
		effectfulCount: 0,
		anyToolCount: 3,
		diagFinishNudges: 1,
		maxDiagFinishNudges: 2,
	}),
	'second refuse still'
);

assert(
	!shouldRequestSpecSelfCheck({
		verifiedGreen: true,
		writtenSourceCount: 1,
		readSpecCount: 1,
		writtenTestCount: 0,
		specCheckNudges: 0,
		humanInLoop: true,
	}),
	'IDE chat: no spec self-check turn before finish'
);
assert(
	!shouldRequestRuntimeVerify({
		verifiedGreen: true,
		writtenSourceCount: 1,
		runtimeObserveCount: 0,
		runtimeVerifyNudges: 0,
		humanInLoop: true,
	}),
	'IDE chat: no runtime verify turn before finish'
);
assert(
	shouldRequestRuntimeVerify({
		verifiedGreen: true,
		writtenSourceCount: 1,
		runtimeObserveCount: 0,
		runtimeVerifyNudges: 0,
		humanInLoop: true,
		browserToolsOn: true,
	}),
	'IDE chat with browser tools still requires observe'
);
assert(
	!shouldRequestRuntimeVerify({
		verifiedGreen: true,
		writtenSourceCount: 1,
		runtimeObserveCount: 1,
		runtimeVerifyNudges: 0,
		humanInLoop: true,
		browserToolsOn: true,
	}),
	'browser observe clears the IDE runtime gate'
);
assert(
	!shouldRequestRuntimeVerify({
		verifiedGreen: true,
		writtenSourceCount: 1,
		runtimeObserveCount: 0,
		runtimeVerifyNudges: 0,
		humanInLoop: true,
		browserToolsOn: true,
		blocked: true,
	}),
	'blocked still skips runtime verify'
);
assert(
	shouldRequestSpecSelfCheck({
		verifiedGreen: true,
		writtenSourceCount: 1,
		readSpecCount: 1,
		writtenTestCount: 0,
		specCheckNudges: 0,
	}),
	'spec read + source change'
);

assert(
	!shouldRequestSpecSelfCheck({
		verifiedGreen: true,
		writtenSourceCount: 2,
		readSpecCount: 0,
		writtenTestCount: 0,
		specCheckNudges: 0,
	}),
	'no spec read → skip even if no tests'
);

assert(
	!shouldRequestSpecSelfCheck({
		verifiedGreen: true,
		writtenSourceCount: 1,
		readSpecCount: 1,
		writtenTestCount: 0,
		specCheckNudges: 1,
	}),
	'one-shot only'
);

assert(
	!shouldRequestSpecSelfCheck({
		verifiedGreen: false,
		writtenSourceCount: 1,
		readSpecCount: 1,
		writtenTestCount: 0,
		specCheckNudges: 0,
	}),
	'needs green'
);

assert(
	!shouldRequestSpecSelfCheck({
		verifiedGreen: true,
		writtenSourceCount: 1,
		readSpecCount: 1,
		writtenTestCount: 2,
		specCheckNudges: 0,
	}),
	'tests touched → skip even with spec'
);

assert(!isOracleBuildOrTestCommand('npm start', ['npm test --silent']), 'start is not the recorded verification');
assert(
	countsAsRuntimeObserve('browser_snapshot'),
	'snapshot counts (even if not effectful)'
);
assert(countsAsRuntimeObserve('shell', 'npm start', ['npm test --silent']), 'start shell counts');
assert(
	!countsAsRuntimeObserve('shell', 'npm run dev', ['npm test --silent'], true),
	'with browser tools, a start command is not observe'
);
assert(
	countsAsRuntimeObserve('browser_navigate', undefined, undefined, true),
	'browser_navigate counts when browser tools are on'
);
assert(!countsAsRuntimeObserve('shell', 'npm test --silent', ['npm test --silent']), 'the recorded verification does not count');

assert(
	shouldRequestRuntimeVerify({
		verifiedGreen: true,
		writtenSourceCount: 1,
		runtimeObserveCount: 0,
		runtimeVerifyNudges: 0,
	}),
	'runtime verify fires'
);

assert(
	!shouldRequestRuntimeVerify({
		verifiedGreen: true,
		writtenSourceCount: 1,
		runtimeObserveCount: 1,
		runtimeVerifyNudges: 0,
	}),
	'already observed → skip'
);

assert(
	!shouldRequestRuntimeVerify({
		verifiedGreen: true,
		writtenSourceCount: 0,
		runtimeObserveCount: 0,
		runtimeVerifyNudges: 0,
	}),
	'no writes → skip'
);

assert(
	!shouldRequestRuntimeVerify({
		verifiedGreen: false,
		writtenSourceCount: 1,
		runtimeObserveCount: 0,
		runtimeVerifyNudges: 0,
	}),
	'needs green'
);

assert(
	!shouldRequestRuntimeVerify({
		verifiedGreen: true,
		writtenSourceCount: 1,
		runtimeObserveCount: 0,
		runtimeVerifyNudges: 1,
	}),
	'one-shot only'
);

console.log('finishGate.selftest: ok');

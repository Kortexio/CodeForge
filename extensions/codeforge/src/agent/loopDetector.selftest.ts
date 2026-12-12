/**
 * Soft stallThreshold recovers once; hard consecutiveMistakeLimit wraps stuck.
 */
import {
	createLoopDetector,
	hashResult,
	isNoEffectRound,
	resolveConsecutiveMistakeLimit,
	resolveStallThreshold,
	shouldRecoverIdenticalStall,
	shouldRecoverNoEffect,
	shouldStopNoEffect,
	shouldStopNoEffectAfterRecovery,
	dropExploreTools,
} from './loopDetector';

function assert(cond: boolean, msg: string): void {
	if (!cond) throw new Error(msg);
}

assert(resolveStallThreshold(undefined) === 3, 'default stall 3');
assert(resolveStallThreshold(5) === 5, 'profile stall 5');
assert(resolveStallThreshold(1) === 2, 'floor 2');
assert(resolveConsecutiveMistakeLimit(undefined) === 6, 'default mistake 6');
assert(resolveConsecutiveMistakeLimit(4, 5) === 5, 'mistake at least soft stall');
assert(
	shouldRecoverIdenticalStall({ identicalSteps: 3, stallThreshold: 3, mistakeLimit: 6 }),
	'soft identical recovers'
);
assert(
	!shouldRecoverIdenticalStall({ identicalSteps: 6, stallThreshold: 3, mistakeLimit: 6 }),
	'hard identical does not recover'
);

function repeatStep(det: ReturnType<typeof createLoopDetector>, fp: string, result: string): void {
	det.recordCall(fp, hashResult(result));
	det.endStep();
}

// Default hard limit (6): soft stall is 3, but shouldStop waits for 6 identical repeats.
{
	const det = createLoopDetector();
	repeatStep(det, 'read:a', 'A'); // seeds the fingerprint, not a repeat
	assert(!det.shouldStop(), 'first occurrence is not a repeat');
	repeatStep(det, 'read:a', 'A'); // 1
	repeatStep(det, 'read:a', 'A'); // 2
	repeatStep(det, 'read:a', 'A'); // 3 — soft stall, not hard stop
	assert(!det.shouldStop(), 'three repeats do not trip the hard mistake limit');
	assert(det.getConsecutiveIdenticalSteps() === 3, 'soft streak is 3');
	repeatStep(det, 'read:a', 'A'); // 4
	repeatStep(det, 'read:a', 'A'); // 5
	assert(!det.shouldStop(), 'five repeats still under hard limit 6');
	repeatStep(det, 'read:a', 'A'); // 6
	assert(det.shouldStop(), 'default mistake limit 6 trips after 6 identical repeat steps');
	assert(/6 consecutive steps/.test(det.cause()), 'default cause mentions 6');
}

// Explicit hard limit 5: stop at 5 identical repeats.
{
	const det = createLoopDetector({ stallThreshold: 3, consecutiveMistakeLimit: 5 });
	repeatStep(det, 'read:a', 'A'); // seed
	repeatStep(det, 'read:a', 'A'); // 1
	repeatStep(det, 'read:a', 'A'); // 2
	repeatStep(det, 'read:a', 'A'); // 3
	repeatStep(det, 'read:a', 'A'); // 4
	assert(!det.shouldStop(), 'hard limit 5 does not stop at 4');
	repeatStep(det, 'read:a', 'A'); // 5
	assert(det.shouldStop(), 'hard limit 5 stops at 5');
	assert(/5 consecutive steps/.test(det.cause()), 'cause reports the hard limit');
}

// A non-repeat call resets the streak regardless of threshold.
{
	const det = createLoopDetector({ consecutiveMistakeLimit: 5 });
	repeatStep(det, 'read:a', 'A'); // seed
	repeatStep(det, 'read:a', 'A'); // 1
	repeatStep(det, 'read:a', 'A'); // 2
	repeatStep(det, 'edit:b', 'B'); // new fingerprint — resets the streak to 0
	repeatStep(det, 'read:a', 'A'); // 1
	repeatStep(det, 'read:a', 'A'); // 2
	assert(!det.shouldStop(), 'streak reset by a non-repeat step');
}

// A tripped identical streak can be cleared so one recovery round is possible.
{
	const det = createLoopDetector({ consecutiveMistakeLimit: 3 });
	repeatStep(det, 'read:a', 'A');
	repeatStep(det, 'read:a', 'A');
	repeatStep(det, 'read:a', 'A');
	repeatStep(det, 'read:a', 'A');
	assert(det.shouldStop() && det.stallKind() === 'identical', 'identical stall kind');
	det.resetIdenticalStreak();
	assert(!det.shouldStop(), 'reset clears the identical stall');
	assert(det.stallKind() === null, 'no stall kind after reset');
}

// Six different commands failing with the same error line (paths and numbers differ) stop the loop.
{
	const det = createLoopDetector();
	for (let i = 0; i < 6; i++) {
		det.recordCall(`shell:cmd${i}`, hashResult(`out${i}`));
		det.recordFailure(
			`$ run ${i}\nC:\\w\\src\\f${i}.ts(${i + 3},5): error TS2304: Cannot find name 'x'.\nexit 2`
		);
		det.endStep();
	}
	assert(det.shouldStop() && det.stallKind() === 'failure', 'same failure line stops the loop');
	assert(/TS2304/.test(det.cause()), 'cause names the error');
}

// Different errors in a row do not stop.
{
	const det = createLoopDetector();
	const codes = ['TS2304', 'TS2322', 'TS2345', 'TS7006', 'TS2339', 'TS1005'];
	for (const code of codes) {
		det.recordFailure(`src/a.ts(1,1): error ${code}: something`);
		det.endStep();
	}
	assert(!det.shouldStop(), 'different errors keep going');
}

// A successful write between failures resets the streak.
{
	const det = createLoopDetector();
	for (let i = 0; i < 6; i++) {
		det.recordFailure('npm ERR! missing script: test');
		if (i % 2 === 1) det.recordSuccessfulWrite();
		det.endStep();
	}
	assert(!det.shouldStop(), 'edits between failures reset the streak');
}

// Failure hard limit follows consecutiveMistakeLimit (and soft stall raises the floor).
{
	const det = createLoopDetector({ stallThreshold: 6, consecutiveMistakeLimit: 6 });
	for (let i = 0; i < 5; i++) det.recordFailure('npm ERR! missing script: test');
	assert(!det.shouldStop(), 'limit 6 is not reached after 5');
	det.recordFailure('npm ERR! missing script: test');
	assert(det.shouldStop(), 'limit 6 reached');
	const low = createLoopDetector({ stallThreshold: 2, consecutiveMistakeLimit: 6 });
	for (let i = 0; i < 5; i++) low.recordFailure('npm ERR! missing script: test');
	assert(!low.shouldStop(), 'default hard failure limit stays 6');
	low.recordFailure('npm ERR! missing script: test');
	assert(low.shouldStop(), 'hard failure limit 6');
}

assert(
	isNoEffectRound({
		toolNames: ['think'],
		closedExploreOnly: false,
		hadUiChange: false,
		hadUiUnchanged: false,
	}),
	'think-only is no effect'
);
assert(
	isNoEffectRound({
		toolNames: ['read'],
		closedExploreOnly: true,
		hadUiChange: false,
		hadUiUnchanged: false,
	}),
	'closed explore is no effect'
);
assert(
	isNoEffectRound({
		toolNames: ['browser_navigate', 'browser_type'],
		closedExploreOnly: false,
		hadUiChange: false,
		hadUiUnchanged: true,
	}),
	'unchanged browser is no effect'
);
assert(
	!isNoEffectRound({
		toolNames: ['edit'],
		closedExploreOnly: false,
		hadUiChange: false,
		hadUiUnchanged: false,
	}),
	'edit is effect'
);
assert(!shouldStopNoEffect(1), 'one no-effect round continues');
assert(shouldStopNoEffect(2), 'two no-effect rounds stop');
assert(shouldRecoverNoEffect({ noEffectRounds: 2, recovered: false }), 'recover at two');
assert(
	shouldStopNoEffectAfterRecovery({ noEffectRounds: 1, recovered: true }),
	'wrap after failed recovery'
);
assert(!dropExploreTools(['edit', 'read']).has('read'), 'drop explore');
assert(dropExploreTools(['edit', 'read']).has('edit'), 'keep edit');

console.log('loopDetector.selftest: ok');

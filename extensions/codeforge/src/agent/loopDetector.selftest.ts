/**
 * Configurable stall threshold must actually gate shouldStop/cause — not a no-op knob.
 */
import { createLoopDetector, hashResult } from './loopDetector';

function assert(cond: boolean, msg: string): void {
	if (!cond) throw new Error(msg);
}

function repeatStep(det: ReturnType<typeof createLoopDetector>, fp: string, result: string): void {
	det.recordCall(fp, hashResult(result));
	det.endStep();
}

// Default threshold (3): the first call seeds the fingerprint; it takes 3 more
// identical steps (consecutiveIdenticalSteps counts repeat-only steps) to trip.
{
	const det = createLoopDetector();
	repeatStep(det, 'read:a', 'A'); // seeds the fingerprint, not a repeat
	assert(!det.shouldStop(), 'first occurrence is not a repeat');
	repeatStep(det, 'read:a', 'A'); // consecutiveIdenticalSteps=1
	repeatStep(det, 'read:a', 'A'); // consecutiveIdenticalSteps=2
	assert(!det.shouldStop(), 'two repeats do not trip the default threshold yet');
	repeatStep(det, 'read:a', 'A'); // consecutiveIdenticalSteps=3
	assert(det.shouldStop(), 'default threshold 3 trips after 3 identical repeat steps');
	assert(/3 consecutive steps/.test(det.cause()), 'default cause mentions 3');
}

// Loosened threshold (5): the same repeat streak that trips the default must NOT stop yet.
{
	const det = createLoopDetector({ stallThreshold: 5 });
	repeatStep(det, 'read:a', 'A'); // seed
	repeatStep(det, 'read:a', 'A'); // 1
	repeatStep(det, 'read:a', 'A'); // 2
	repeatStep(det, 'read:a', 'A'); // 3 — would trip the default
	assert(!det.shouldStop(), 'threshold 5 does not stop at 3 identical repeat steps');
	repeatStep(det, 'read:a', 'A'); // 4
	repeatStep(det, 'read:a', 'A'); // 5
	assert(det.shouldStop(), 'threshold 5 stops once 5 identical repeat steps are reached');
	assert(/5 consecutive steps/.test(det.cause()), 'cause reports the configured threshold');
}

// A non-repeat call resets the streak regardless of threshold.
{
	const det = createLoopDetector({ stallThreshold: 5 });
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
	const det = createLoopDetector();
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
		det.recordFailure(`$ run ${i}\nC:\\w\\src\\f${i}.ts(${i + 3},5): error TS2304: Cannot find name 'x'.\nexit 2`);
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

// The threshold follows the profile stall threshold, with a floor of 4.
{
	const det = createLoopDetector({ stallThreshold: 6 });
	for (let i = 0; i < 5; i++) det.recordFailure('npm ERR! missing script: test');
	assert(!det.shouldStop(), 'threshold 6 is not reached after 5');
	det.recordFailure('npm ERR! missing script: test');
	assert(det.shouldStop(), 'threshold 6 reached');
	const low = createLoopDetector({ stallThreshold: 2 });
	for (let i = 0; i < 3; i++) low.recordFailure('npm ERR! missing script: test');
	assert(!low.shouldStop(), 'floor of 4 failures');
}

console.log('loopDetector.selftest: ok');

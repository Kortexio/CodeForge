import * as assert from 'assert';
import {
	createProtocolAggregator,
	emptyProtocolCounters,
	exploreThrashRate,
	type RunTelemetryRecord,
} from './protocolTelemetry';

const empty = emptyProtocolCounters();
assert.equal(empty.exploreCalls, 0);
assert.equal(empty.exploreQueryRepeats, 0);

const agg = createProtocolAggregator();
agg.observe({ kind: 'protocol', label: 'exploreCalls' });
agg.observe({ kind: 'protocol', label: 'exploreCalls' });
agg.observe({ kind: 'protocol', label: 'exploreQueryRepeats' });
const snap = agg.snapshot();
assert.equal(snap.protocol.exploreCalls, 2);
assert.equal(snap.protocol.exploreQueryRepeats, 1);
agg.observe({
	kind: 'protocol',
	label: 'promptParts',
	detail: JSON.stringify({ system: 1, tools: 2, task: 3, priorTranscript: 4, sessionHistory: 5, other: 0, total: 15 }),
});
const withParts = agg.snapshot();
assert.equal(withParts.promptParts?.total, 15, 'step-1 prompt parts are kept');

const mk = (exploreCalls: number, exploreQueryRepeats: number): RunTelemetryRecord => ({
	at: new Date().toISOString(),
	serverId: 't',
	model: 'm',
	source: 'chat',
	protocol: { ...emptyProtocolCounters(), exploreCalls, exploreQueryRepeats },
	sampleCount: 0,
	sampleReasons: [],
});
assert.equal(exploreThrashRate([mk(5, 5)]), 0, 'below minExplore → 0');
assert.ok(Math.abs(exploreThrashRate([mk(20, 5)]) - 0.25) < 1e-9);

console.log('protocolTelemetry.selftest: ok');

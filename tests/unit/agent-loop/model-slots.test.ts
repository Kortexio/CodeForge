/**
 * Model slots in the agent loop: parallel sub-runs of one step share the server's slots.
 * The dispatch handler runs inside the model call, so its in-flight count is the real
 * number of requests open at the server.
 */
// eslint-disable-next-line @typescript-eslint/no-var-requires, @typescript-eslint/no-unsafe-return -- same vscode mock as the other agent-loop suites
jest.mock('vscode', () => require('../../support/vscodeFsMock'));
// The first test loads agentLoop through ts-jest; a cold cache can exceed the 5 s default.
jest.setTimeout(60_000);

import { runLoop } from './support/runLoop';
import type { ScriptedRequestBody, ScriptedStepResult } from './support/scriptedModel';

const PARENT_MARKER = 'PARENT-TASK: ask two helpers to explore.';

type Probe = { inFlight: number; peak: number };

function parentHasToolResults(body: ScriptedRequestBody): boolean {
    const messages = (body.messages ?? []) as Array<{ role?: string }>;
    return messages.some(m => m.role === 'tool');
}

/** Parent delegates two explore sub-runs in one step; each child waits, so overlap is visible. */
function twoChildrenDispatch(probe: Probe) {
    return async (body: ScriptedRequestBody): Promise<ScriptedStepResult> => {
        if (JSON.stringify(body.messages ?? []).includes(PARENT_MARKER)) {
            if (!parentHasToolResults(body)) {
                return {
                    tool_calls: [
                        {
                            name: 'delegate_task',
                            arguments: { mode: 'explore', task: 'CHILD-A: list exports in README.md' },
                        },
                        {
                            name: 'delegate_task',
                            arguments: { mode: 'explore', task: 'CHILD-B: list headings in README.md' },
                        },
                    ],
                };
            }
            return { content: 'Both helpers reported.' };
        }
        probe.inFlight += 1;
        probe.peak = Math.max(probe.peak, probe.inFlight);
        await new Promise(resolve => setTimeout(resolve, 25));
        probe.inFlight -= 1;
        return { content: 'Helper finished.' };
    };
}

async function runTwoHelpers(maxParallelRuns?: number): Promise<Probe> {
    const probe: Probe = { inFlight: 0, peak: 0 };
    const r = await runLoop({
        task: PARENT_MARKER,
        dispatch: twoChildrenDispatch(probe),
        humanInLoop: true,
        weakProfile: false,
        config: {
            'codeforge.ai.exploreSubagent': true,
            ...(maxParallelRuns === undefined ? {} : { 'codeforge.ai.maxParallelRuns': maxParallelRuns }),
        },
    });
    expect(r.reply).toContain('Both helpers reported.');
    return probe;
}

describe('model slots in the agent loop', () => {
    it('default (no llama probe, setting unset): two sub-runs never overlap at the server', async () => {
        const probe = await runTwoHelpers();
        expect(probe.peak).toBe(1);
    });

    it('maxParallelRuns = 2: the two sub-runs may overlap, up to the configured limit', async () => {
        const probe = await runTwoHelpers(2);
        expect(probe.peak).toBe(2);
    });
});

/**
 * IDE chat (humanInLoop) vs headless finish behaviour. Same scripted model, same task;
 * only the flag differs. Headless keeps the diagnose-only refusal, the IDE chat does not.
 */
// eslint-disable-next-line @typescript-eslint/no-var-requires, @typescript-eslint/no-unsafe-return -- same vscode mock as the other agent-loop suites
jest.mock('vscode', () => require('../../support/vscodeFsMock'));
// The first test loads agentLoop through ts-jest; a cold cache can exceed the 5 s default.
jest.setTimeout(60_000);

import { runLoop } from './support/runLoop';
import { callTool, reply, type ScriptedStep } from './support/scriptedModel';
import { DIAG_ONLY_FINISH_NOTE } from '../../../extensions/codeforge/src/agent/nudges';

const task = 'What does README.md say? Answer in one sentence.';

function readThenAnswer(): ScriptedStep[] {
    return [callTool('read', { path: 'README.md' }), reply({ content: 'It says fixture.' })];
}

function sawDiagRefusal(requests: Array<{ body: { messages?: unknown[] } }>): boolean {
    const needle = DIAG_ONLY_FINISH_NOTE.split('\n')[0];
    return requests.some(r => JSON.stringify(r.body.messages ?? []).includes(needle));
}

describe('humanInLoop finish gate', () => {
    it('IDE chat: a read-only answer after one tool finishes without a refusal', async () => {
        const r = await runLoop({
            task,
            script: readThenAnswer(),
            humanInLoop: true,
            weakProfile: false,
        });
        expect(sawDiagRefusal(r.requests)).toBe(false);
        expect(r.requests.length).toBe(2);
        expect(r.reply).not.toMatch(/^blocked:/);
    });

    it('headless (flag unset): the same read-only answer is refused and asks for a tool', async () => {
        const r = await runLoop({
            task,
            script: readThenAnswer(),
            weakProfile: false,
        });
        expect(sawDiagRefusal(r.requests)).toBe(true);
    });

    it('IDE chat: a delegate_task sub-run keeps the diagnose-only refusal', async () => {
        // Request order with the ordered script: 1 parent delegates, 2 child reads,
        // 3 child answers in prose, 4 child is refused (sees the note) if the gate is on.
        const r = await runLoop({
            task: 'Use a helper to read README.md and report its title.',
            script: [
                callTool('delegate_task', {
                    mode: 'general',
                    task: 'Read README.md and report its title.',
                }),
                callTool('read', { path: 'README.md' }),
                reply({ content: 'The title is fixture.' }),
                reply({ content: 'Parent summary: fixture.' }),
            ],
            humanInLoop: true,
            weakProfile: false,
        });
        const needle = DIAG_ONLY_FINISH_NOTE.split('\n')[0];
        expect(r.requests.length).toBeGreaterThanOrEqual(4);
        expect(JSON.stringify(r.requests[3]?.body.messages ?? [])).toContain(needle);
    });
});

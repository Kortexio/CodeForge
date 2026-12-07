/**
 * An approval prompt names the chat session that asks, so a person with two runs knows which tab.
 */
const shownMessages: string[] = [];

jest.mock('vscode', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const base = require('../support/vscodeFsMock') as { window: Record<string, unknown> };
    return {
        ...base,
        window: {
            ...base.window,
            showInformationMessage: (message: string) => {
                shownMessages.push(message);
                return Promise.resolve(undefined);
            },
        },
    };
});

import { ApprovalDialog } from '../../extensions/codeforge/src/ui/approvalDialog';
import { initApprovalPolicy } from '../../extensions/codeforge/src/policy/approvalPolicy';

describe('approval prompt session title', () => {
    beforeAll(() => {
        const store = new Map<string, unknown>();
        initApprovalPolicy({
            globalState: {
                get: (key: string) => store.get(key),
                update: (key: string, value: unknown) => {
                    store.set(key, value);
                    return Promise.resolve();
                },
            },
        } as unknown as import('vscode').ExtensionContext);
    });

    beforeEach(() => {
        shownMessages.length = 0;
    });

    it('an edit prompt starts with the asking session title', async () => {
        await ApprovalDialog.show({
            tool: 'write',
            arguments: { path: 'src/a.ts' },
            risk: 'high',
            reason: 'Write a file',
            sessionTitle: 'Refactor auth',
        });
        expect(shownMessages).toHaveLength(1);
        expect(shownMessages[0]).toContain('Session "Refactor auth": Write a file');
    });

    it('without a title the prompt keeps the plain reason', async () => {
        await ApprovalDialog.show({
            tool: 'write',
            arguments: { path: 'src/a.ts' },
            risk: 'high',
            reason: 'Write a file',
        });
        expect(shownMessages).toHaveLength(1);
        expect(shownMessages[0]).not.toContain('Session "');
        expect(shownMessages[0]).toContain('Write a file');
    });
});

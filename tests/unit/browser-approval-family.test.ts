/**
 * Browser tools share one Cursor-like family grant (session/always/setting).
 */
jest.mock('vscode', () => require('../support/vscodeFsMock'));

import { ApprovalPolicy } from '../../extensions/codeforge/src/policy/approvalPolicy';

describe('browser approval family', () => {
	const updates: Array<{ key: string; value: unknown }> = [];
	const configStore: Record<string, unknown> = {
		allowAll: false,
		fullAgentFreedom: false,
		autoApprove: [],
		autoApproveEdits: false,
		autoApproveBrowser: false,
	};

	const policy = new ApprovalPolicy({
		globalState: { get: () => undefined, update: async () => undefined },
	} as never);

	beforeEach(() => {
		updates.length = 0;
		configStore.allowAll = false;
		configStore.fullAgentFreedom = false;
		configStore.autoApprove = [];
		configStore.autoApproveEdits = false;
		configStore.autoApproveBrowser = false;
		policy.clearSession();

		const vscode = require('../support/vscodeFsMock');
		jest.spyOn(vscode.workspace, 'getConfiguration').mockReturnValue({
			get: (key: string) => configStore[key],
			update: async (key: string, value: unknown) => {
				configStore[key] = value;
				updates.push({ key, value });
			},
		});
	});

	it('remember(session) on browser_navigate unlocks browser_click without a second grant', async () => {
		expect(policy.isAutoApproved('browser_navigate')).toBe(false);
		await policy.remember('browser_navigate', 'session');
		expect(policy.isAutoApproved('browser_navigate')).toBe(true);
		expect(policy.isAutoApproved('browser_click')).toBe(true);
		expect(policy.isAutoApproved('browser_type')).toBe(true);
		expect(policy.isAutoApproved('browser_tabs')).toBe(true);
		expect(policy.isAutoApproved('computer_click')).toBe(false);
		expect(policy.isAutoApproved('shell')).toBe(false);
	});

	it('autoApproveBrowser setting covers every browser_* tool', () => {
		configStore.autoApproveBrowser = true;
		expect(policy.isAutoApproved('browser_navigate')).toBe(true);
		expect(policy.isAutoApproved('browser_screenshot')).toBe(true);
		expect(policy.isAutoApproved('computer_screenshot')).toBe(false);
	});

	it('allowAutoSession includes browser and leaves computer gated', async () => {
		await policy.allowAutoSession();
		expect(policy.isAutoApproved('edit')).toBe(true);
		expect(policy.isAutoApproved('shell')).toBe(true);
		expect(policy.isAutoApproved('browser_navigate')).toBe(true);
		expect(policy.isAutoApproved('computer_click')).toBe(false);
	});
});

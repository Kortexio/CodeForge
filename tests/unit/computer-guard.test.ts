/**
 * Computer-use guard: no auto-approve, input pauses while the approval dialog is open,
 * headless/non-Windows does not pretend success.
 */
jest.mock('vscode', () => require('../support/vscodeFsMock'));

import { ApprovalPolicy } from '../../extensions/codeforge/src/policy/approvalPolicy';
import {
	computerInputBlockedReason,
	computerUnavailableReason,
	isComputerTool,
} from '../../extensions/codeforge/src/computer/guard';
import { setApprovalDialogOpenForTests } from '../../extensions/codeforge/src/ui/approvalDialog';
import { webFetchBlockedReason } from '../../extensions/codeforge/src/agent/webTools';

describe('computer grant and web fetch guards', () => {
	const policy = new ApprovalPolicy({
		globalState: { get: () => undefined, update: async () => undefined },
	} as never);

	afterEach(() => {
		setApprovalDialogOpenForTests(false);
	});

	it('auto-approves computer tools when allow-all is on', () => {
		jest.spyOn(policy, 'globalAllowAllEnabled').mockReturnValue(true);
		expect(policy.isAutoApproved('computer_click')).toBe(true);
		expect(policy.isAutoApproved('computer_session')).toBe(true);
		expect(policy.isAutoApproved('run_elevated')).toBe(true);
		expect(policy.isAutoApproved('shell')).toBe(true);
	});

	it('auto-approves the whole browser family from one grant; computer stays gated', async () => {
		jest.spyOn(policy, 'globalAllowAllEnabled').mockReturnValue(false);
		jest.spyOn(policy, 'autoApproveBrowserEnabled').mockReturnValue(false);
		expect(policy.isAutoApproved('browser_navigate')).toBe(false);
		await policy.allowAllBrowser('session');
		expect(policy.isAutoApproved('browser_navigate')).toBe(true);
		expect(policy.isAutoApproved('browser_click')).toBe(true);
		expect(policy.isAutoApproved('browser_type')).toBe(true);
		expect(policy.isAutoApproved('computer_click')).toBe(false);
		policy.clearSession();
		jest.spyOn(policy, 'autoApproveBrowserEnabled').mockReturnValue(true);
		expect(policy.isAutoApproved('browser_hover')).toBe(true);
		expect(policy.isAutoApproved('computer_type')).toBe(false);
	});

	it('refuses computer input while an approval dialog is open', () => {
		expect(isComputerTool('computer_click')).toBe(true);
		setApprovalDialogOpenForTests(true);
		expect(computerInputBlockedReason('computer_click')).toMatch(/Not run:/);
		expect(computerInputBlockedReason('computer_screenshot')).toBeNull();
	});

	it('reports Not run when the desktop channel is closed', () => {
		const reason = computerUnavailableReason();
		if (process.platform !== 'win32' || process.env.CI === 'true') {
			expect(reason).toMatch(/Not run:/);
		}
	});

	it('blocks file and metadata URLs and allows localhost', () => {
		expect(webFetchBlockedReason('file:///c:/secret')).toMatch(/Error:/);
		expect(webFetchBlockedReason('http://169.254.169.254/latest')).toMatch(/Error:/);
		expect(webFetchBlockedReason('http://127.0.0.1:3000/')).toBeNull();
	});
});

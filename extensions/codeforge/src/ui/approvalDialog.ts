/**
 * CodeForge AI - Approval Dialog
 *
 * Cursor-like HITL: Accept once, Allow all file edits / browser (session/always), Deny.
 */

import * as vscode from 'vscode';
import { EDIT_TOOLS, getApprovalPolicy } from '../policy/approvalPolicy';
import { assistedDecision } from '../policy/assistedApproval';

export interface ApprovalRequest {
	tool: string;
	arguments: Record<string, unknown>;
	risk: 'low' | 'medium' | 'high' | 'critical';
	reason: string;
	/** Title of the chat session asking. Shown first, so a person with two runs knows which tab asks. */
	sessionTitle?: string;
	workspaceRoot?: string;
}

export interface ApprovalResult {
	approved: boolean;
	scope:
		| 'once'
		| 'session'
		| 'always'
		| 'edits-session'
		| 'edits-always'
		| 'browser-session'
		| 'browser-always';
}

let approvalDialogDepth = 0;
/** Worker runs have no window. Anything the stored policy does not already allow is denied. */
let unattendedApprovals = false;

export function setUnattendedApprovals(on: boolean): void {
	unattendedApprovals = on;
}

export function isApprovalDialogOpen(): boolean {
	return approvalDialogDepth > 0;
}

/** Test hook. */
export function setApprovalDialogOpenForTests(open: boolean): void {
	approvalDialogDepth = open ? 1 : 0;
}

export class ApprovalDialog {
	static async show(request: ApprovalRequest): Promise<ApprovalResult> {
		const policy = getApprovalPolicy();
		if (policy.isAutoApproved(request.tool)) {
			return { approved: true, scope: 'once' };
		}
		if (
			policy.getPermissionLevel() === 'assisted' &&
			assistedDecision(request.tool, request.arguments, request.workspaceRoot) === 'allow'
		) {
			return { approved: true, scope: 'once' };
		}
		if (unattendedApprovals) {
			return { approved: false, scope: 'once' };
		}

		approvalDialogDepth += 1;
		try {
			const titled: ApprovalRequest = request.sessionTitle
				? { ...request, reason: `Session "${request.sessionTitle}": ${request.reason}` }
				: request;
			const toolKey = request.tool.toLowerCase();
			if (EDIT_TOOLS.has(toolKey)) {
				return await ApprovalDialog.showForEdits(titled);
			}
			if (getApprovalPolicy().isBrowserTool(toolKey)) {
				return await ApprovalDialog.showForBrowser(titled);
			}
			return await ApprovalDialog.showGeneric(titled);
		} finally {
			approvalDialogDepth = Math.max(0, approvalDialogDepth - 1);
		}
	}

	/** Cursor-style prompts for write / rename / delete. */
	private static async showForEdits(request: ApprovalRequest): Promise<ApprovalResult> {
		const policy = getApprovalPolicy();
		const path =
			String(request.arguments.path ?? request.arguments.oldPath ?? request.arguments.newPath ?? '');
		const preview =
			typeof request.arguments.contentPreview === 'string'
				? String(request.arguments.contentPreview).slice(0, 200)
				: '';

		const message = [
			request.reason,
			path ? `File: ${path}` : `Tool: ${request.tool}`,
			preview ? `\nPreview:\n${preview}` : '',
			'',
			'Allow this change? You can also allow all file edits so we will not ask again.',
		]
			.filter(Boolean)
			.join('\n');

		const accept: vscode.MessageItem = { title: 'Accept' };
		const allowSession: vscode.MessageItem = { title: 'Allow All Edits (Session)' };
		const allowAlways: vscode.MessageItem = { title: 'Allow All Edits (Always)' };
		const allowAll: vscode.MessageItem = { title: 'Allow All' };
		const deny: vscode.MessageItem = { title: 'Reject', isCloseAffordance: true };

		const result = await vscode.window.showInformationMessage(
			message,
			{ modal: true },
			accept,
			allowSession,
			allowAlways,
			allowAll,
			deny
		);

		if (!result || result === deny || result.title === 'Reject') {
			return { approved: false, scope: 'once' };
		}

		if (result === allowAll || result.title === 'Allow All') {
			await policy.setGlobalAllowAll(true);
			void vscode.window.setStatusBarMessage('CodeForge: Allow all tools enabled', 4000);
			return { approved: true, scope: 'always' };
		}

		if (result === allowAlways || result.title === 'Allow All Edits (Always)') {
			await policy.allowAllEdits('always');
			void vscode.window.setStatusBarMessage(
				'CodeForge: all file edits allowed (always)',
				4000
			);
			return { approved: true, scope: 'edits-always' };
		}

		if (result === allowSession || result.title === 'Allow All Edits (Session)') {
			await policy.allowAllEdits('session');
			void vscode.window.setStatusBarMessage(
				'CodeForge: all file edits allowed (this session)',
				4000
			);
			return { approved: true, scope: 'edits-session' };
		}

		return { approved: true, scope: 'once' };
	}

	/** Cursor-style prompts for in-IDE browser_* tools (one grant covers the family). */
	private static async showForBrowser(request: ApprovalRequest): Promise<ApprovalResult> {
		const policy = getApprovalPolicy();
		const url = typeof request.arguments.url === 'string' ? request.arguments.url : '';
		const message = [
			request.reason,
			`Tool: ${request.tool}`,
			url ? `URL: ${url}` : '',
			'',
			'Allow the CodeForge browser (Playwright)? One grant covers navigate, click, type, and related browser tools. Desktop computer_* stays separate.',
		]
			.filter(Boolean)
			.join('\n');

		const accept: vscode.MessageItem = { title: 'Accept' };
		const allowSession: vscode.MessageItem = { title: 'Allow Browser (Session)' };
		const allowAlways: vscode.MessageItem = { title: 'Allow Browser (Always)' };
		const allowAll: vscode.MessageItem = { title: 'Allow All' };
		const deny: vscode.MessageItem = { title: 'Reject', isCloseAffordance: true };

		const result = await vscode.window.showInformationMessage(
			message,
			{ modal: true },
			accept,
			allowSession,
			allowAlways,
			allowAll,
			deny
		);

		if (!result || result === deny || result.title === 'Reject') {
			return { approved: false, scope: 'once' };
		}

		if (result === allowAll || result.title === 'Allow All') {
			await policy.setGlobalAllowAll(true);
			void vscode.window.setStatusBarMessage('CodeForge: Allow all tools enabled', 4000);
			return { approved: true, scope: 'always' };
		}

		if (result === allowAlways || result.title === 'Allow Browser (Always)') {
			await policy.allowAllBrowser('always');
			void vscode.window.setStatusBarMessage(
				'CodeForge: browser tools allowed (always)',
				4000
			);
			return { approved: true, scope: 'browser-always' };
		}

		if (result === allowSession || result.title === 'Allow Browser (Session)') {
			await policy.allowAllBrowser('session');
			void vscode.window.setStatusBarMessage(
				'CodeForge: browser tools allowed (this session)',
				4000
			);
			return { approved: true, scope: 'browser-session' };
		}

		return { approved: true, scope: 'once' };
	}

	private static async showGeneric(request: ApprovalRequest): Promise<ApprovalResult> {
		const policy = getApprovalPolicy();
		const riskEmoji = {
			low: '🟢',
			medium: '🟡',
			high: '🟠',
			critical: '🔴',
		};

		const message = `${riskEmoji[request.risk]} ${request.reason}\n\nTool: ${request.tool}\nArguments: ${JSON.stringify(request.arguments, null, 2)}`;

		const allowOnce: vscode.MessageItem = { title: 'Allow Once' };
		const allowSession: vscode.MessageItem = { title: 'Allow for Session' };
		const allowAlways: vscode.MessageItem = { title: 'Always Allow' };
		const allowAll: vscode.MessageItem = { title: 'Allow All' };
		const deny: vscode.MessageItem = { title: 'Deny', isCloseAffordance: true };

		const result = await vscode.window.showWarningMessage(
			message,
			{ modal: true },
			allowOnce,
			allowSession,
			allowAlways,
			allowAll,
			deny
		);

		if (!result || result === deny || result.title === 'Deny') {
			return { approved: false, scope: 'once' };
		}

		if (result === allowAll || result.title === 'Allow All') {
			await policy.setGlobalAllowAll(true);
			void vscode.window.setStatusBarMessage('CodeForge: Allow all tools enabled', 4000);
			return { approved: true, scope: 'always' };
		}

		let scope: 'once' | 'session' | 'always' = 'once';
		if (result === allowSession || result.title === 'Allow for Session') {
			scope = 'session';
		} else if (result === allowAlways || result.title === 'Always Allow') {
			scope = 'always';
		}

		if (scope !== 'once') {
			await policy.remember(request.tool, scope);
			const label = scope === 'always' ? 'Always' : 'This session';
			void vscode.window.setStatusBarMessage(
				`CodeForge: ${request.tool} allowed (${label})`,
				4000
			);
		}

		return { approved: true, scope };
	}

	static async showQuick(request: ApprovalRequest): Promise<boolean> {
		const result = await ApprovalDialog.show(request);
		return result.approved;
	}
}

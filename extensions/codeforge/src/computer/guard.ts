/**
 * Computer-use availability and the per-turn grant.
 * The per-turn grant is skipped when Allow all is on (see ApprovalPolicy.globalAllowAllEnabled).
 */

import * as vscode from 'vscode';
import { isApprovalDialogOpen } from '../ui/approvalDialog';

/** Turn ids granted this desktop session. Each run has its own id, so one run's grant never covers another. */
const grantedTurnIds = new Set<string>();

export function isComputerTool(name: string): boolean {
	return name.trim().toLowerCase().startsWith('computer_');
}

/** Screen reads are allowed while an approval dialog is open; input is not. */
const COMPUTER_READS = new Set(['computer_screenshot', 'computer_ocr', 'computer_find_image']);

export function isComputerInput(name: string): boolean {
	const key = name.trim().toLowerCase();
	return key.startsWith('computer_') && !COMPUTER_READS.has(key);
}

export function computerChannelOpen(): boolean {
	if (process.platform !== 'win32') return false;
	if (
		process.env.CODEFORGE_HEADLESS === '1' ||
		process.env.CODEFORGE_BENCH === '1' ||
		process.env.CI === 'true'
	) {
		return false;
	}
	try {
		if (vscode.workspace.getConfiguration('codeforge.ai').get<boolean>('computerInteractive') === false) {
			return false;
		}
	} catch {
		return false;
	}
	return true;
}

export function computerUnavailableReason(): string | null {
	if (process.platform !== 'win32') return 'Not run: computer use is implemented on Windows only.';
	if (!computerChannelOpen()) {
		return 'Not run: computer use needs an interactive Windows desktop (disabled in headless/bench).';
	}
	return null;
}

export function computerInputBlockedReason(name: string): string | null {
	if (!isComputerInput(name)) return null;
	if (isApprovalDialogOpen()) {
		return 'Not run: computer input is paused while an approval dialog is open.';
	}
	return null;
}

export function computerTurnGranted(turnId: string): boolean {
	return grantedTurnIds.has(turnId);
}

export function grantComputerTurn(turnId: string): void {
	grantedTurnIds.add(turnId);
}

/** Drops one run's grant, or every grant when no turn id is given. */
export function clearComputerGrant(turnId?: string): void {
	if (!turnId) {
		grantedTurnIds.clear();
		return;
	}
	grantedTurnIds.delete(turnId);
}

/** Test hook. */
export function setComputerGrantForTests(turnId: string | undefined): void {
	grantedTurnIds.clear();
	if (turnId) grantedTurnIds.add(turnId);
}

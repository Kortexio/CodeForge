/**
 * ask_user waits on the chat window. Headless runs never reach this path.
 */

export interface AskUserRequest {
	id: string;
	question: string;
	options: string[];
	multiple: boolean;
	allowFreeText: boolean;
}

export type AskUserAnswer =
	| { dismissed: true }
	| { dismissed?: false; selected?: string[]; text?: string };

export type AskUserPromptResult =
	| { kind: 'answer'; answer: AskUserAnswer }
	| { kind: 'unavailable'; reason: string };

export interface AskUserHost {
	ask(request: AskUserRequest, signal?: AbortSignal): Promise<AskUserPromptResult>;
}

let host: AskUserHost | undefined;
let seq = 0;

export function setAskUserHost(next: AskUserHost | undefined): void {
	host = next;
}

export function nextAskUserId(): string {
	seq += 1;
	return `ask-${seq}`;
}

export function formatAskUserResult(request: AskUserRequest, answer: AskUserAnswer): string {
	if (answer.dismissed) return 'The user dismissed the question without answering.';
	const selected = (answer.selected ?? []).map(s => String(s).trim()).filter(Boolean);
	if (request.options.length && selected.length) {
		const allowed = new Set(request.options);
		const picked = selected.filter(s => allowed.has(s));
		if (!picked.length) return 'The user dismissed the question without answering.';
		if (request.multiple) return `User selected: ${picked.join('; ')}`;
		return `User selected: ${picked[0]}`;
	}
	if (answer.text !== undefined) return `User answered: ${String(answer.text)}`;
	return 'The user dismissed the question without answering.';
}

export async function promptAskUser(
	request: Omit<AskUserRequest, 'id'> & { id?: string },
	signal?: AbortSignal
): Promise<AskUserPromptResult> {
	if (!host) {
		return { kind: 'unavailable', reason: 'Not run: chat view is not available.' };
	}
	const full: AskUserRequest = {
		id: request.id ?? nextAskUserId(),
		question: request.question,
		options: request.options,
		multiple: request.multiple,
		allowFreeText: request.allowFreeText,
	};
	return host.ask(full, signal);
}

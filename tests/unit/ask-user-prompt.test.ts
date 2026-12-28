/**
 * ask_user waits for a real chat answer. A host that never sees the question cannot
 * produce "User selected", and a missing chat view ends as Not run.
 */
import {
	formatAskUserResult,
	promptAskUser,
	setAskUserHost,
	type AskUserRequest,
} from '../../extensions/codeforge/src/system/askUserPrompt';
import { runSystemTool } from '../../extensions/codeforge/src/system/systemTools';

const request: AskUserRequest = {
	id: 'ask-1',
	question: 'Delete the table?',
	options: ['Yes', 'No'],
	multiple: false,
	allowFreeText: true,
};

describe('ask_user chat prompt', () => {
	const prevHeadless = process.env.CODEFORGE_HEADLESS;
	const prevBench = process.env.CODEFORGE_BENCH;
	const prevCi = process.env.CI;

	beforeEach(() => {
		delete process.env.CODEFORGE_HEADLESS;
		delete process.env.CODEFORGE_BENCH;
		delete process.env.CI;
		setAskUserHost(undefined);
	});

	afterEach(() => {
		setAskUserHost(undefined);
		if (prevHeadless === undefined) delete process.env.CODEFORGE_HEADLESS;
		else process.env.CODEFORGE_HEADLESS = prevHeadless;
		if (prevBench === undefined) delete process.env.CODEFORGE_BENCH;
		else process.env.CODEFORGE_BENCH = prevBench;
		if (prevCi === undefined) delete process.env.CI;
		else process.env.CI = prevCi;
	});

	it('formats the option the host actually returned', () => {
		expect(formatAskUserResult(request, { selected: ['No'] })).toBe('User selected: No');
		expect(formatAskUserResult(request, { dismissed: true })).toBe(
			'The user dismissed the question without answering.'
		);
		expect(formatAskUserResult({ ...request, options: [] }, { text: 'keep going' })).toBe(
			'User answered: keep going'
		);
	});

	it('returns Not run when no chat host is registered', async () => {
		expect(await promptAskUser(request)).toEqual({
			kind: 'unavailable',
			reason: 'Not run: chat view is not available.',
		});
		expect(await runSystemTool('ask_user', { question: 'Delete the table?', options: ['Yes', 'No'] })).toBe(
			'Not run: chat view is not available.'
		);
	});

	it('returns the host answer for the same question the tool received', async () => {
		const seen: AskUserRequest[] = [];
		setAskUserHost({
			ask: async req => {
				seen.push(req);
				return { kind: 'answer', answer: { selected: ['Yes'] } };
			},
		});
		const result = await runSystemTool('ask_user', {
			question: 'Delete the table?',
			options: ['Yes', 'No'],
		});
		expect(seen).toHaveLength(1);
		expect(seen[0].question).toBe('Delete the table?');
		expect(seen[0].options).toEqual(['Yes', 'No']);
		expect(result).toBe('User selected: Yes');
	});

	it('does not invent a selection when the host dismisses', async () => {
		setAskUserHost({
			ask: async () => ({ kind: 'answer', answer: { dismissed: true } }),
		});
		expect(await runSystemTool('ask_user', { question: 'Continue?', options: ['Yes'] })).toBe(
			'The user dismissed the question without answering.'
		);
	});
});

/**
 * 502 / aborted stream retries once when the user did not cancel. Overflow stays separate.
 */
import { shouldRetryTransientLlm } from '../../extensions/codeforge/src/agent/agentLoopHooks';

describe('transient LLM retry', () => {
	it('retries a 502 once', () => {
		expect(
			shouldRetryTransientLlm({
				status: 502,
				errText: 'This operation was aborted',
				userCancelled: false,
				userAborted: false,
				alreadyRetried: false,
				isOverflow: false,
			})
		).toBe(true);
	});

	it('does not retry when the user cancelled or already retried', () => {
		expect(
			shouldRetryTransientLlm({
				status: 502,
				errText: 'aborted',
				userCancelled: true,
				userAborted: false,
				alreadyRetried: false,
				isOverflow: false,
			})
		).toBe(false);
		expect(
			shouldRetryTransientLlm({
				status: 502,
				errText: 'aborted',
				userCancelled: false,
				userAborted: true,
				alreadyRetried: false,
				isOverflow: false,
			})
		).toBe(false);
		expect(
			shouldRetryTransientLlm({
				status: 502,
				errText: 'aborted',
				userCancelled: false,
				userAborted: false,
				alreadyRetried: true,
				isOverflow: false,
			})
		).toBe(false);
	});

	it('does not steal overflow retries', () => {
		expect(
			shouldRetryTransientLlm({
				status: 400,
				errText: 'context length exceeded',
				userCancelled: false,
				userAborted: false,
				alreadyRetried: false,
				isOverflow: true,
			})
		).toBe(false);
	});
});

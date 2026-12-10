import { stuckWrapPrompt } from '../../extensions/codeforge/src/agent/nudges';

describe('stuck wrap is for the model, not a user dump', () => {
	const prompt = stuckWrapPrompt('already-read or same-path search refused without an edit');

	it('does not tell the model to echo Stop reason to the user', () => {
		expect(prompt).not.toMatch(/State the stop reason above/i);
		expect(prompt).toMatch(/Do not paste "Stop reason"/i);
		expect(prompt).toMatch(/short message for the USER/i);
	});

	it('still carries the internal cause for the wrap call', () => {
		expect(prompt).toContain('already-read or same-path search refused without an edit');
	});
});

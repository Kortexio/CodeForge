/**
 * Frontier plan §1b: the first request carries no retrieve packet, and every request of the turn
 * declares the same tools. Code only reaches the model through a `retrieve` tool result.
 */
jest.mock('vscode', () => require('../../support/vscodeFsMock'));

import { callTool, reply } from './support/scriptedModel';
import { runLoop } from './support/runLoop';

const BODY_SNIPPET = 'return total * 0.9';
const SYMBOL = 'applyZetaDiscount';
const FILES = {
	'src/pricing.ts': `export function ${SYMBOL}(total: number): number {\n\t${BODY_SNIPPET};\n}\n`,
};

type Message = { role?: string; content?: unknown };
type Body = { messages?: Message[]; tools?: Array<{ function?: { name?: string } }> };

function toolNames(body: Body): string[] {
	return (body.tools ?? [])
		.map(t => t.function?.name ?? '')
		.filter(Boolean)
		.sort();
}

function contentOf(m: Message): string {
	return typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '');
}

describe('first request surface (frontier plan §1b)', () => {
	it('keeps the retrieve snippet out of the first request and declares the same tools on every request', async () => {
		const result = await runLoop({
			files: FILES,
			task: `Where is ${SYMBOL} defined? Reply with the path only.`,
			script: [callTool('retrieve', { query: SYMBOL }), reply({ content: 'src/pricing.ts' })],
			maxSteps: 6,
			humanInLoop: true,
			config: { 'codeforge.ai.knowledgePrefetch': false },
		});
		expect(result.reply).toContain('src/pricing.ts');
		expect(result.requests.length).toBeGreaterThanOrEqual(2);

		const first = result.requests[0].body as Body;
		const second = result.requests[1].body as Body;

		const firstSystem = contentOf(first.messages?.[0] ?? {});
		expect(firstSystem).not.toContain(BODY_SNIPPET);
		expect(JSON.stringify(first.messages ?? [])).not.toContain(BODY_SNIPPET);

		expect(toolNames(second)).toEqual(toolNames(first));
		expect(toolNames(first)).toContain('retrieve');
		expect(toolNames(first)).not.toContain('web_search');
		expect(toolNames(first)).toContain('browser_navigate');

		const retrieveResult = (second.messages ?? []).filter(m => m.role === 'tool').map(contentOf).join('\n');
		expect(retrieveResult).toContain(BODY_SNIPPET);
	}, 60_000);
});

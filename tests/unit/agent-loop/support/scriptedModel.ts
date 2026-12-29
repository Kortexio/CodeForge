/**
 * Scripted OpenAI-compatible /chat/completions for agent-loop unit tests.
 * Replaces global.fetch; non-completions URLs return 404.
 */

export type ScriptedToolCall = {
	id?: string;
	name: string;
	arguments: Record<string, unknown> | string;
};

export type ScriptedStepResult = {
	content?: string;
	/** Think-channel text; tool-round `content` folds into Thought, not the bubble. */
	reasoning_content?: string;
	tool_calls?: ScriptedToolCall[];
	finish_reason?: string;
	prompt_tokens?: number;
	completion_tokens?: number;
	cached_tokens?: number;
	/** When set, a streaming request emits this content in these SSE pieces instead of one body. */
	streamPieces?: string[];
};

export type ScriptedRequestBody = {
	model?: string;
	messages?: unknown[];
	tools?: unknown[];
	tool_choice?: unknown;
	max_tokens?: number;
	temperature?: number;
	stream?: boolean;
	[key: string]: unknown;
};

export type ScriptedStep = (
	requestBody: ScriptedRequestBody
) => ScriptedStepResult | Promise<ScriptedStepResult>;

export type RecordedRequest = {
	url: string;
	body: ScriptedRequestBody;
};

let steps: ScriptedStep[] = [];
let recorded: RecordedRequest[] = [];
let originalFetch: typeof fetch | undefined;
let stepIndex = 0;
/** When set, every request is answered by this handler and the ordered queue is not used. */
let dispatch: ScriptedStep | undefined;

function jsonResponse(data: unknown, status = 200): Response {
	return new Response(JSON.stringify(data), {
		status,
		headers: { 'Content-Type': 'application/json' },
	});
}

function buildMessage(step: ScriptedStepResult) {
	const tool_calls = (step.tool_calls ?? []).map((tc, i) => ({
		id: tc.id ?? `call_${stepIndex}_${i}`,
		type: 'function' as const,
		function: {
			name: tc.name,
			arguments:
				typeof tc.arguments === 'string' ? tc.arguments : JSON.stringify(tc.arguments ?? {}),
		},
	}));
	return {
		role: 'assistant',
		content: step.content ?? (tool_calls.length ? '' : ''),
		...(step.reasoning_content ? { reasoning_content: step.reasoning_content } : {}),
		...(tool_calls.length ? { tool_calls } : {}),
	};
}

function sseResponse(step: ScriptedStepResult): Response {
	const pieces = step.streamPieces?.length ? step.streamPieces : [step.content ?? ''];
	const toolCalls = (step.tool_calls ?? []).map((tc, i) => ({
		index: i,
		id: tc.id ?? `call_stream_${i}`,
		type: 'function' as const,
		function: {
			name: tc.name,
			arguments: typeof tc.arguments === 'string' ? tc.arguments : JSON.stringify(tc.arguments ?? {}),
		},
	}));
	const encoder = new TextEncoder();
	const body = new ReadableStream<Uint8Array>({
		start(controller) {
			const send = (payload: unknown) => {
				controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
			};
			for (const piece of pieces) {
				if (piece) send({ choices: [{ index: 0, delta: { content: piece } }] });
			}
			for (const tc of toolCalls) {
				send({ choices: [{ index: 0, delta: { tool_calls: [tc] } }] });
			}
			send({
				choices: [{
					index: 0,
					delta: {},
					finish_reason: toolCalls.length ? 'tool_calls' : (step.finish_reason ?? 'stop'),
				}],
				usage: {
					prompt_tokens: step.prompt_tokens ?? 100,
					completion_tokens: step.completion_tokens ?? 50,
					...(typeof step.cached_tokens === 'number'
						? { prompt_tokens_details: { cached_tokens: step.cached_tokens } }
						: {}),
				},
			});
			controller.enqueue(encoder.encode('data: [DONE]\n\n'));
			controller.close();
		},
	});
	return new Response(body, {
		status: 200,
		headers: { 'Content-Type': 'text/event-stream' },
	});
}

async function scriptedFetch(input: string | URL | { url: string }, init?: RequestInit): Promise<Response> {
	const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
	if (!/\/chat\/completions\/?$/i.test(url.replace(/\?.*$/, ''))) {
		return jsonResponse({ error: 'not found' }, 404);
	}
	let body: ScriptedRequestBody = {};
	try {
		body = JSON.parse(String(init?.body ?? '{}')) as ScriptedRequestBody;
	} catch {
		body = {};
	}
	recorded.push({ url, body });
	let step: ScriptedStepResult;
	if (dispatch) {
		step = await dispatch(body);
	} else if (stepIndex >= steps.length) {
		// Harness may inject oracle / diag / budget wraps after the scripted finale.
		step = {
			content: 'blocked: scripted model exhausted — stopping.',
			finish_reason: 'stop',
		};
	} else {
		step = await steps[stepIndex++]!(body);
	}
	const message = buildMessage(step);
	// Named pieces stream, including a tool round's preamble. An empty list stays JSON
	// so a later answer does not cover the clear. Unset pieces stream only for prose.
	if (body.stream === true) {
		const namedPieces = step.streamPieces;
		const wantStream = namedPieces === undefined ? !message.tool_calls?.length : namedPieces.length > 0;
		if (wantStream) return sseResponse(step);
	}
	return jsonResponse({
		id: `scripted-${stepIndex}`,
		object: 'chat.completion',
		choices: [
			{
				index: 0,
				message,
				finish_reason: step.finish_reason ?? (message.tool_calls ? 'tool_calls' : 'stop'),
			},
		],
		usage: {
			prompt_tokens: step.prompt_tokens ?? 100,
			completion_tokens: step.completion_tokens ?? 50,
			total_tokens: (step.prompt_tokens ?? 100) + (step.completion_tokens ?? 50),
			...(typeof step.cached_tokens === 'number'
				? { prompt_tokens_details: { cached_tokens: step.cached_tokens } }
				: {}),
		},
	});
}

export function installScriptedModel(script: ScriptedStep[]): void {
	steps = [...script];
	dispatch = undefined;
	recorded = [];
	stepIndex = 0;
	if (!originalFetch) {
		originalFetch = globalThis.fetch;
	}
	globalThis.fetch = scriptedFetch as typeof fetch;
}

/**
 * Answers each request from its content (for example the sub-run's task), so parallel requests
 * do not depend on the order they arrive in. Unlike installScriptedModel there is no shared queue.
 */
export function installDispatchModel(handler: ScriptedStep): void {
	steps = [];
	dispatch = handler;
	recorded = [];
	stepIndex = 0;
	if (!originalFetch) {
		originalFetch = globalThis.fetch;
	}
	globalThis.fetch = scriptedFetch as typeof fetch;
}

export function uninstallScriptedModel(): void {
	if (originalFetch) {
		globalThis.fetch = originalFetch;
		originalFetch = undefined;
	}
	steps = [];
	dispatch = undefined;
	recorded = [];
	stepIndex = 0;
}

export function getRecordedRequests(): RecordedRequest[] {
	return recorded;
}

/** Convenience: fixed reply with optional tool calls. */
export function reply(result: ScriptedStepResult): ScriptedStep {
	return () => result;
}

/** Convenience: one tool call. */
export function callTool(
	name: string,
	args: Record<string, unknown>,
	opts?: { content?: string }
): ScriptedStep {
	return () => ({
		content: opts?.content ?? '',
		tool_calls: [{ name, arguments: args }],
	});
}

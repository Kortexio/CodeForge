/**
 * Provider embeddings (OpenAI-compatible /embeddings).
 */

import { AiSettingsStore } from '../settings/aiSettingsStore';

let settingsStore: AiSettingsStore | undefined;

export function setEmbeddingsSettingsStore(store: AiSettingsStore): void {
	settingsStore = store;
}

export async function embedTexts(texts: string[]): Promise<number[][]> {
	if (!texts.length) return [];
	const cfg = embeddingsEndpoint();
	if (!cfg) return texts.map(() => []);

	const res = await fetch(`${cfg.base}/embeddings`, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}),
		},
		body: JSON.stringify({
			model: cfg.model,
			input: texts,
		}),
	});
	if (!res.ok) {
		const err = await res.text().catch(() => '');
		throw new Error(`embeddings failed: ${res.status} ${err.slice(0, 200)}`);
	}
	const json = (await res.json()) as {
		data?: Array<{ embedding: number[]; index: number }>;
	};
	const data = json.data ?? [];
	const ordered = [...data].sort((a, b) => a.index - b.index);
	return texts.map((_, i) => ordered[i]?.embedding ?? []);
}

/**
 * Endpoint for /embeddings. Only `codeforge.ai.embeddingBaseUrl` counts: the chat server is never
 * used for embeddings by default, because it has one slot and embeddings would take it from the
 * first turn. A value equal to the chat server's base URL is also refused. Null = no embeddings
 * (the retrieve stays lexical).
 */
export function embeddingsEndpoint(): { base: string; apiKey: string; model: string } | null {
	let cfg: { get<T>(key: string, fallback?: T): T | undefined };
	try {
		// eslint-disable-next-line @typescript-eslint/no-require-imports -- vscode is absent outside the extension host
		const vscode = require('vscode') as typeof import('vscode');
		cfg = vscode.workspace.getConfiguration('codeforge.ai');
	} catch {
		return null;
	}
	const embeddingBase = normalizeBase(cfg.get<string>('embeddingBaseUrl') ?? '');
	if (!embeddingBase) return null;
	if (embeddingBase === normalizeBase(chatBaseUrl(cfg))) return null;
	const state = settingsStore?.getState();
	const active = state?.servers?.find(s => s.id === state.activeServerId) ?? state?.servers?.[0];
	const model =
		cfg.get<string>('embeddingModel') || active?.embeddingModel || guessEmbeddingModel(active?.kind ?? 'openai');
	return {
		base: embeddingBase,
		apiKey: cfg.get<string>('embeddingApiKey') || '',
		model,
	};
}

export function hasEmbeddingsEndpoint(): boolean {
	return embeddingsEndpoint() !== null;
}

function normalizeBase(url: string): string {
	return url.trim().replace(/\/$/, '');
}

/** Base URL of the chat server (the active server in settings, else codeforge.ai.baseUrl). */
function chatBaseUrl(cfg: { get<T>(key: string, fallback?: T): T | undefined }): string {
	const state = settingsStore?.getState();
	const active = state?.servers?.find(s => s.id === state.activeServerId) ?? state?.servers?.[0];
	if (active) return active.baseUrl || defaultBase(active.kind);
	return cfg.get<string>('baseUrl') || defaultBase(cfg.get<string>('provider') || 'openai');
}

function defaultBase(provider: string): string {
	switch (provider) {
		case 'anthropic':
			return 'https://api.anthropic.com/v1';
		case 'ollama':
			return 'http://127.0.0.1:11434/v1';
		case 'lmstudio':
			return 'http://127.0.0.1:1234/v1';
		case 'openrouter':
			return 'https://openrouter.ai/api/v1';
		default:
			return 'https://api.openai.com/v1';
	}
}

function guessEmbeddingModel(provider: string): string {
	if (provider === 'ollama') return 'nomic-embed-text';
	return 'text-embedding-3-small';
}

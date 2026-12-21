/**
 * Debounced workspace index + optional semantic embedding refresh.
 */

import * as vscode from 'vscode';
import { readAiPref } from '../settings/agentPrefs';
import { canRunBackgroundEmbeddings } from './embeddingGate';
import { hasEmbeddingsEndpoint } from './embeddings';
import {
	ensureWorkspaceIndex,
	getIndexedCount,
	indexEmbeddings,
} from './workspaceIndex';
import { shouldIndexFileEvent } from '../agent/harnessPaths';

const DEBOUNCE_MS = 5000;
/** First background embedding pass: after the lexical index has settled, once the process is idle. */
const EMBED_IDLE_DELAY_MS = 60_000;
const EMBED_BUSY_RETRY_MS = 30_000;

let embedTimer: ReturnType<typeof setTimeout> | undefined;

let debounceTimer: ReturnType<typeof setTimeout> | undefined;
let watcher: vscode.FileSystemWatcher | undefined;
let embeddingInFlight = false;
const indexReadyEmitter = new vscode.EventEmitter<{ indexed: number; embedded: number }>();
/** Fires after each successful refresh (lexical ± embeddings). */
export const onWorkspaceIndexReady = indexReadyEmitter.event;

function semanticIndexMode(): 'auto' | 'off' {
	const v = readAiPref<string>('semanticIndex', 'auto');
	return v === 'off' ? 'off' : 'auto';
}

export async function refreshWorkspaceIndex(opts?: {
	embeddings?: boolean;
}): Promise<{ indexed: number; embedded: number }> {
	const { indexed } = await ensureWorkspaceIndex();
	let embedded = 0;
	const mayEmbed = canRunBackgroundEmbeddings({
		mode: semanticIndexMode(),
		hasEndpoint: hasEmbeddingsEndpoint(),
	});
	if (opts?.embeddings !== false && mayEmbed && !embeddingInFlight) {
		embeddingInFlight = true;
		try {
			embedded = await indexEmbeddings(3000, false);
		} catch {
			embedded = 0;
		} finally {
			embeddingInFlight = false;
		}
	}
	const result = { indexed: indexed || getIndexedCount(), embedded };
	indexReadyEmitter.fire(result);
	return result;
}

/** Embeddings wait for an idle process and a separate endpoint; without one nothing is scheduled. */
function scheduleEmbeddingPass(delayMs: number): void {
	if (embedTimer) clearTimeout(embedTimer);
	embedTimer = setTimeout(() => {
		embedTimer = undefined;
		const mode = semanticIndexMode();
		const hasEndpoint = hasEmbeddingsEndpoint();
		if (!hasEndpoint || mode !== 'auto') return;
		if (!canRunBackgroundEmbeddings({ mode, hasEndpoint })) {
			scheduleEmbeddingPass(EMBED_BUSY_RETRY_MS);
			return;
		}
		void refreshWorkspaceIndex({ embeddings: true });
	}, delayMs);
}

function scheduleRefresh(): void {
	if (semanticIndexMode() === 'off') return;
	if (debounceTimer) clearTimeout(debounceTimer);
	debounceTimer = setTimeout(() => {
		void refreshWorkspaceIndex({ embeddings: true });
	}, DEBOUNCE_MS);
}

/** Start FileSystemWatcher + initial index. Returns disposables. */
export function startWorkspaceIndexWatcher(
	context: vscode.ExtensionContext
): vscode.Disposable[] {
	const disposables: vscode.Disposable[] = [];
	disposables.push(indexReadyEmitter);
	void refreshWorkspaceIndex({ embeddings: false });
	scheduleEmbeddingPass(EMBED_IDLE_DELAY_MS);

	watcher?.dispose();
	watcher = vscode.workspace.createFileSystemWatcher(
		'**/*.{ts,tsx,js,jsx,cs,py,go,rs,md}'
	);
	disposables.push(watcher);
	const onFile = (uri: vscode.Uri) => {
		if (shouldIndexFileEvent(uri.fsPath)) scheduleRefresh();
	};
	disposables.push(watcher.onDidChange(onFile));
	disposables.push(watcher.onDidCreate(onFile));
	disposables.push(watcher.onDidDelete(onFile));
	disposables.push(
		vscode.workspace.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration('codeforge.ai.semanticIndex')) {
				scheduleRefresh();
			}
		})
	);
	disposables.push(
		vscode.workspace.onDidChangeWorkspaceFolders(() => {
			void refreshWorkspaceIndex({ embeddings: true });
		})
	);
	for (const d of disposables) {
		context.subscriptions.push(d);
	}
	return disposables;
}

export function stopWorkspaceIndexWatcherForTests(): void {
	if (debounceTimer) clearTimeout(debounceTimer);
	debounceTimer = undefined;
	if (embedTimer) clearTimeout(embedTimer);
	embedTimer = undefined;
	watcher?.dispose();
	watcher = undefined;
}

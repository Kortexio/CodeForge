/**
 * Agent and update preferences.
 * Keys marked included:false are absent from the configuration registry, so
 * vscode configuration.update throws. This file is the source of truth.
 * codeforge.ai.mode stays in workspace settings: that key is registered.
 */

import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as path from 'path';
import * as vscode from 'vscode';
import { ensureDir, homeRoot } from '../storage/paths';

export const AI_PREF_KEYS = [
	'enabled',
	'weakModelMode',
	'collapseToolCards',
	'autoApprove',
	'autoApproveEdits',
	'autoApproveBrowser',
	'allowAll',
	'confirmRunPython',
	'outsideWorkspaceWrites',
	'previewEdits',
	'protectExistingTests',
	'shellSandbox',
	'fullAgentFreedom',
	'traceLevel',
	'tabCompletion',
	'agentCheckpointSteps',
	'agentHardCap',
	'contextBudget',
	'embeddingBaseUrl',
	'embeddingModel',
	'semanticIndex',
	'retrieveRerank',
	'exploreSubagent',
	'toolGroups',
	'browserHeadless',
	'devServerUrl',
	'knowledgePrefetch',
	'maxParallelRuns',
	'busySend',
	'computerInteractive',
	'provider',
	'baseUrl',
	'model',
	'apiKey',
] as const;

export const UPDATE_PREF_KEYS = [
	'checkOnStartup',
	'githubRepo',
	'apiBaseUrl',
	'downloadUrl',
	'currentVersion',
] as const;

type PrefMap = Record<string, unknown>;

let cache: PrefMap | undefined;
let loadedFile = '';

export function aiPrefsFile(): string {
	return path.join(homeRoot(), 'ai', 'prefs.json');
}

/** Jest runs that do not set CODEFORGE_HOME keep using the vscode mock config. */
function diskEnabled(): boolean {
	if (process.env.JEST_WORKER_ID && !process.env.CODEFORGE_HOME?.trim()) {
		return false;
	}
	return true;
}

function load(): PrefMap {
	const file = aiPrefsFile();
	if (cache && loadedFile === file) {
		return cache;
	}
	loadedFile = file;
	cache = {};
	if (!diskEnabled()) {
		return cache;
	}
	try {
		const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
		if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
			cache = raw as PrefMap;
		}
	} catch {
		cache = {};
	}
	return cache;
}

export function resetAiPrefsCache(): void {
	cache = undefined;
	loadedFile = '';
}

function fullAi(key: string): string {
	return key.startsWith('codeforge.') ? key : `codeforge.ai.${key}`;
}

function fullUpdate(key: string): string {
	return key.startsWith('codeforge.') ? key : `codeforge.update.${key}`;
}

function readStored<T>(fullKey: string): T | undefined {
	const prefs = load();
	if (!Object.prototype.hasOwnProperty.call(prefs, fullKey)) {
		return undefined;
	}
	return prefs[fullKey] as T;
}

export function readAiPref<T>(key: string, fallback: T): T {
	if (key === 'mode') {
		const mode = vscode.workspace.getConfiguration('codeforge.ai').get<T>('mode');
		return mode === undefined ? fallback : mode;
	}
	const stored = readStored<T>(fullAi(key));
	if (stored !== undefined) {
		return stored;
	}
	const got = vscode.workspace.getConfiguration('codeforge.ai').get<T>(key);
	return got === undefined ? fallback : got;
}

export function readUpdatePref<T>(key: string, fallback: T): T {
	const stored = readStored<T>(fullUpdate(key));
	if (stored !== undefined) {
		return stored;
	}
	const got = vscode.workspace.getConfiguration('codeforge.update').get<T>(key);
	return got === undefined ? fallback : got;
}

async function persist(next: PrefMap): Promise<void> {
	cache = next;
	loadedFile = aiPrefsFile();
	if (!diskEnabled()) {
		return;
	}
	const file = aiPrefsFile();
	await ensureDir(path.dirname(file));
	const tmp = `${file}.${process.pid}.tmp`;
	await fsp.writeFile(tmp, JSON.stringify(next, null, 2), 'utf8');
	await fsp.rename(tmp, file);
}

export async function writeAiPrefs(patch: Record<string, unknown>): Promise<void> {
	const next = { ...load() };
	for (const [key, value] of Object.entries(patch)) {
		if (value === undefined) {
			continue;
		}
		next[fullAi(key)] = value;
	}
	await persist(next);
}

export async function writeUpdatePrefs(patch: Record<string, unknown>): Promise<void> {
	const next = { ...load() };
	for (const [key, value] of Object.entries(patch)) {
		if (value === undefined) {
			continue;
		}
		next[fullUpdate(key)] = value;
	}
	await persist(next);
}

function inspectedValue(section: string, key: string): unknown {
	const inspected = vscode.workspace.getConfiguration(section).inspect(key);
	if (!inspected) {
		return undefined;
	}
	if (inspected.globalValue !== undefined) {
		return inspected.globalValue;
	}
	if (inspected.workspaceValue !== undefined) {
		return inspected.workspaceValue;
	}
	return inspected.workspaceFolderValue;
}

/**
 * Copy only keys the profile settings.json actually stores.
 * A key already in the shared file is left as-is.
 */
export async function migrateAiPrefsFromProfile(): Promise<void> {
	if (!diskEnabled()) {
		return;
	}
	const next = { ...load() };
	let changed = false;
	for (const key of AI_PREF_KEYS) {
		const full = fullAi(key);
		if (Object.prototype.hasOwnProperty.call(next, full)) {
			continue;
		}
		const value = inspectedValue('codeforge.ai', key);
		if (value === undefined) {
			continue;
		}
		next[full] = value;
		changed = true;
	}
	for (const key of UPDATE_PREF_KEYS) {
		const full = fullUpdate(key);
		if (Object.prototype.hasOwnProperty.call(next, full)) {
			continue;
		}
		const value = inspectedValue('codeforge.update', key);
		if (value === undefined) {
			continue;
		}
		next[full] = value;
		changed = true;
	}
	if (changed) {
		await persist(next);
	}
}

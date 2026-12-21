/**
 * One-shot migration from the legacy global weakModelMode setting
 * onto per-model ModelProfile.contractClass.
 */

import * as fs from 'fs';
import * as vscode from 'vscode';
import { readAiPref } from '../settings/agentPrefs';
import {
	loadModelProfile,
	profileFilePath,
	saveModelProfile,
	type ContractClassChoice,
} from './modelProfile';
import { legacyWeakModeToContractClass } from './weakModelProfile';

const MIGRATED_KEY = 'codeforge.contractClass.migratedFromWeakMode';

export type ServerModels = { id: string; models: string[] };

/**
 * If the legacy setting was on/force, stamp contractClass: weak on existing profiles
 * that do not already have an explicit choice. off/auto leaves profiles as auto.
 * Runs once per machine (globalState flag).
 */
export function migrateWeakModelModeToContractClass(
	context: vscode.ExtensionContext,
	servers: ServerModels[]
): void {
	if (context.globalState.get<boolean>(MIGRATED_KEY)) return;
	const raw = readAiPref<unknown>('weakModelMode', 'off');
	const choice: ContractClassChoice = legacyWeakModeToContractClass(raw);
	if (choice === 'weak') {
		for (const server of servers) {
			for (const model of server.models || []) {
				const fp = profileFilePath(server.id, model);
				if (!fs.existsSync(fp)) continue;
				const profile = loadModelProfile(server.id, model, {
					createIfMissing: false,
					applyHysteresis: false,
				});
				if (profile.contractClass !== undefined && profile.contractClass !== null) {
					continue;
				}
				profile.contractClass = 'weak';
				saveModelProfile(profile);
			}
		}
	}
	void context.globalState.update(MIGRATED_KEY, true);
}

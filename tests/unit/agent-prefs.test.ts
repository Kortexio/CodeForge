import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import {
	aiPrefsFile,
	migrateAiPrefsFromProfile,
	readAiPref,
	resetAiPrefsCache,
	writeAiPrefs,
} from '../../extensions/codeforge/src/settings/agentPrefs';

describe('agent prefs store', () => {
	let home = '';
	let prevHome: string | undefined;

	beforeEach(() => {
		prevHome = process.env.CODEFORGE_HOME;
		home = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-prefs-'));
		process.env.CODEFORGE_HOME = home;
		resetAiPrefsCache();
	});

	afterEach(() => {
		resetAiPrefsCache();
		if (prevHome === undefined) delete process.env.CODEFORGE_HOME;
		else process.env.CODEFORGE_HOME = prevHome;
		fs.rmSync(home, { recursive: true, force: true });
	});

	it('saves toolGroups and devServerUrl without cfg.update', async () => {
		const update = jest.fn(async () => {
			throw new Error('codeforge.ai.enabled is not a registered configuration');
		});
		const spy = jest.spyOn(vscode.workspace, 'getConfiguration').mockReturnValue({
			get: () => undefined,
			update,
			inspect: () => undefined,
		} as unknown as vscode.WorkspaceConfiguration);

		await writeAiPrefs({ toolGroups: ['git'], devServerUrl: 'http://localhost:3000' });
		resetAiPrefsCache();

		expect(readAiPref<string[]>('toolGroups', [])).toEqual(['git']);
		expect(readAiPref<string>('devServerUrl', '')).toBe('http://localhost:3000');
		expect(update).not.toHaveBeenCalled();
		const stored = JSON.parse(fs.readFileSync(aiPrefsFile(), 'utf8')) as Record<string, unknown>;
		expect(stored['codeforge.ai.toolGroups']).toEqual(['git']);
		expect(stored['codeforge.ai.devServerUrl']).toBe('http://localhost:3000');
		spy.mockRestore();
	});

	it('copies only keys the profile settings.json actually stores', async () => {
		const spy = jest.spyOn(vscode.workspace, 'getConfiguration').mockImplementation(section => {
			return {
				get: () => undefined,
				update: async () => undefined,
				inspect: (key: string) => {
					if (section === 'codeforge.ai' && key === 'toolGroups') {
						return { key, globalValue: ['web'] };
					}
					if (section === 'codeforge.ai' && key === 'enabled') {
						return { key, defaultValue: true };
					}
					return undefined;
				},
			} as unknown as vscode.WorkspaceConfiguration;
		});

		await migrateAiPrefsFromProfile();
		resetAiPrefsCache();
		expect(readAiPref<string[]>('toolGroups', [])).toEqual(['web']);
		const stored = JSON.parse(fs.readFileSync(aiPrefsFile(), 'utf8')) as Record<string, unknown>;
		expect(stored['codeforge.ai.enabled']).toBeUndefined();
		spy.mockRestore();
	});
});

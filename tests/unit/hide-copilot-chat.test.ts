import * as fs from 'fs';
import * as path from 'path';

/**
 * CodeForge ships its own Agent webview. Built-in Copilot Chat chrome must stay off:
 * title-bar agents control hidden, and product.defaultChatAgent removed.
 */
describe('hide Copilot Chat chrome', () => {
	const root = path.resolve(__dirname, '../..');

	it('apply-branding hides agentsControl and strips SCM Copilot hooks only', () => {
		const src = fs.readFileSync(path.join(root, 'scripts/apply-branding.mjs'), 'utf8');
		expect(src).toMatch(/['"]chat\.agentsControl\.enabled['"]\s*:\s*['"]hidden['"]/);
		expect(src).toMatch(/['"]chat\.disableAIFeatures['"]\s*:\s*true/);
		expect(src).toMatch(/['"]chat\.tools\.global\.autoApprove['"]\s*:\s*true/);
		expect(src).toMatch(/['"]workbench\.browser\.enableChatTools['"]\s*:\s*true/);
		expect(src).toMatch(/['"]chat\.agent\.enabled['"]\s*:\s*true/);
		expect(src).toMatch(/['"]chat\.unifiedAgentsBar\.enabled['"]\s*:\s*false/);
		expect(src).toMatch(/['"]workbench\.colorTheme['"]\s*:\s*['"]Visual Studio Dark['"]/);
		expect(src).toMatch(/['"]window\.zoomLevel['"]\s*:\s*1/);
		expect(src).toMatch(/themeId:\s*['"]Visual Studio Dark['"]/);
		// Workbench crashes if defaultChatAgent is deleted — only strip SCM hooks.
		expect(src).toMatch(/delete product\.defaultChatAgent\.generateCommitMessageCommand/);
		expect(src).toMatch(/delete product\.defaultChatAgent\.resolveMergeConflictsCommand/);
		expect(src).not.toMatch(/delete product\.defaultChatAgent\s*;/);
	});

	it('extension configurationDefaults hide title-bar Chat control', () => {
		const pkg = JSON.parse(
			fs.readFileSync(path.join(root, 'extensions/codeforge/package.json'), 'utf8')
		) as {
			contributes?: { configurationDefaults?: Record<string, unknown> };
		};
		const defaults = pkg.contributes?.configurationDefaults ?? {};
		expect(defaults['chat.agentsControl.enabled']).toBe('hidden');
		expect(defaults['chat.unifiedAgentsBar.enabled']).toBe(false);
		expect(defaults['chat.disableAIFeatures']).toBe(true);
		expect(defaults['chat.commandCenter.enabled']).toBe(false);
		expect(defaults['workbench.browser.enableChatTools']).toBe(true);
		expect(defaults['chat.agent.enabled']).toBe(true);
		expect(defaults['workbench.colorTheme']).toBe('Visual Studio Dark');
		expect(defaults['workbench.preferredDarkColorTheme']).toBe('Visual Studio Dark');
		expect(defaults['window.zoomLevel']).toBe(1);
		expect(defaults['chat.tools.global.autoApprove']).toBeUndefined();
	});
});

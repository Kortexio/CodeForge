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
		expect(src).toMatch(/['"]chat\.disableAIFeatures['"]\s*:\s*false/);
		expect(src).toMatch(/['"]chat\.extensionUnification\.enabled['"]\s*:\s*false/);
		expect(src).toMatch(/['"]chat\.unifiedAgentsBar\.enabled['"]\s*:\s*false/);
		// Workbench crashes if defaultChatAgent is deleted — only strip SCM hooks.
		expect(src).toMatch(/delete product\.defaultChatAgent\.generateCommitMessageCommand/);
		expect(src).toMatch(/delete product\.defaultChatAgent\.resolveMergeConflictsCommand/);
		expect(src).not.toMatch(/delete product\.defaultChatAgent\s*;/);
		expect(src).toMatch(/agent\.extensionId = CODEFORGE_EXTENSION_ID/);
		expect(src).toMatch(/agent\.chatExtensionId = CODEFORGE_EXTENSION_ID/);
		expect(src).toMatch(/aka\\\.ms\|api\\\.github\\\.com/);
	});

	it('unification does not disable the extension when it is also the chat agent', () => {
		const src = fs.readFileSync(
			path.join(
				root,
				'vscode/src/vs/workbench/services/extensionManagement/browser/extensionEnablementService.ts'
			),
			'utf8'
		);
		expect(src).toMatch(/this\._completionsExtensionId === this\._chatExtensionId/);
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
		expect(defaults['chat.disableAIFeatures']).toBe(false);
		expect(defaults['chat.extensionUnification.enabled']).toBe(false);
		expect(defaults['chat.commandCenter.enabled']).toBe(false);
	});
});

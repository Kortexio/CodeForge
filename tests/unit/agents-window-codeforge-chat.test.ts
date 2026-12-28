import * as fs from 'fs';
import * as path from 'path';

/**
 * Agents Window hosts codeforge.chat (overlay) for New Session and active chat — not native widgets.
 */
describe('Agents Window CodeForge Agent chat', () => {
	const root = path.resolve(__dirname, '../..');

	it('overlay ships CodeForgeAgentChatView for codeforge.chat', () => {
		const view = fs.readFileSync(
			path.join(
				root,
				'resources/vscode-overlay/src/vs/sessions/contrib/providers/codeforge/browser/codeforgeAgentChatView.ts'
			),
			'utf8'
		);
		expect(view).toMatch(/CODEFORGE_CHAT_VIEW_ID\s*=\s*'codeforge\.chat'/);
		expect(view).toMatch(/class CodeForgeAgentChatView/);
		expect(view).toMatch(/webviewViewService\.resolve/);
		expect(view).toMatch(/kind:\s*ChatViewKind/);
		// ProgressService location codeforge.chat throws outside the sidebar ViewPane.
		expect(view).not.toMatch(/withProgress\(\s*\{\s*location:\s*CODEFORGE_CHAT_VIEW_ID/);
	});

	it('apply-vscode-patches wires New Session and chat leaves to CodeForgeAgentChatView', () => {
		const src = fs.readFileSync(path.join(root, 'scripts/apply-vscode-patches.mjs'), 'utf8');
		expect(src).toMatch(/CodeForgeAgentChatView/);
		expect(src).toMatch(/createNewChatView[\s\S]*CodeForgeAgentChatView/);
		expect(src).toMatch(/createChatView[\s\S]*CodeForgeAgentChatView,\s*'chat'/);
	});

	it('CodeForge Settings webview opens in MODAL_GROUP', () => {
		const src = fs.readFileSync(path.join(root, 'scripts/apply-vscode-patches.mjs'), 'utf8');
		expect(src).toMatch(/viewType === 'codeforge\.settings'/);
		expect(src).toMatch(/MODAL_GROUP/);
	});

	it('Agents Window keeps Auxiliary Bar hidden so Agent fills the center', () => {
		const src = fs.readFileSync(path.join(root, 'scripts/apply-vscode-patches.mjs'), 'utf8');
		expect(src).toMatch(/Agents Window hides empty Auxiliary Bar/);
		expect(src).toMatch(/Agents Window never auto-opens empty Auxiliary Bar/);
		expect(src).toMatch(/Agents Window disables single-pane empty Auxiliary Bar/);
		expect(src).toMatch(/this\.partVisibility\.auxiliaryBar = false/);
	});

	const layoutPolicy = path.join(root, 'vscode/src/vs/sessions/browser/layoutPolicy.ts');
	(fs.existsSync(layoutPolicy) ? it : it.skip)(
		'checked-out Code-OSS Agents Window sources keep the Auxiliary Bar hidden',
		() => {
			const policy = fs.readFileSync(layoutPolicy, 'utf8');
			expect(policy).toMatch(/auxiliaryBar:\s*false/);
			const factory = fs.readFileSync(
				path.join(root, 'vscode/src/vs/sessions/browser/workbenchFactory.ts'),
				'utf8'
			);
			expect(factory).toMatch(/always use the classic layout/);
			expect(factory).not.toMatch(/SinglePaneWorkbench/);
			const settings = fs.readFileSync(
				path.join(root, 'vscode/src/vs/sessions/services/configuration/common/codeforgeAgentsWindowSettings.ts'),
				'utf8'
			);
			expect(settings).toMatch(/sessions\.layout\.singlePaneDetailPanel['"]:\s*false/);
			const layout = fs.readFileSync(
				path.join(root, 'vscode/src/vs/sessions/contrib/layout/browser/desktopSessionLayoutController.ts'),
				'utf8'
			);
			expect(layout).toMatch(/Never auto-open the Auxiliary/);
			expect(layout).toMatch(/always collapse an empty Auxiliary Bar/);
		}
	);

	it('Agent composer exposes openSettings and Agents toolbar labels Settings', () => {
		const html = fs.readFileSync(
			path.join(root, 'extensions/codeforge/src/views/chatViewHtml.ts'),
			'utf8'
		);
		expect(html).toMatch(/id="settingsBtn"/);
		expect(html).toMatch(/type:\s*'openSettings'/);
	});

	const toolbarPath = path.join(
		root,
		'vscode/src/vs/sessions/contrib/sessions/browser/customizationsToolbar.contribution.ts'
	);
	(fs.existsSync(toolbarPath) ? it : it.skip)(
		'checked-out Code-OSS Agents toolbar labels Settings',
		() => {
			const toolbar = fs.readFileSync(toolbarPath, 'utf8');
			expect(toolbar).toMatch(/settingsActionLabel/);
			expect(toolbar).toMatch(/CODEFORGE_CUSTOMIZATIONS_OPEN_SETTINGS \? undefined : SessionIsCreatedContext/);
		}
	);

	it('mode/permission chips stay off native ChatInput (Agent has its own composer)', () => {
		const contrib = fs.readFileSync(
			path.join(
				root,
				'resources/vscode-overlay/src/vs/sessions/contrib/providers/codeforge/browser/codeforgeSessions.contribution.ts'
			),
			'utf8'
		);
		expect(contrib).toMatch(/Menus\.NewSessionConfig/);
		expect(contrib).toMatch(/Menus\.NewSessionControl/);
		expect(contrib).not.toMatch(/MenuId\.ChatInput/);
	});
});

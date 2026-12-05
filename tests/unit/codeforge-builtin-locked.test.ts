import * as fs from 'fs';
import * as path from 'path';

describe('CodeForge built-in lock', () => {
	const root = path.resolve(__dirname, '../..');

	it('refuses to disable kortexio.codeforge and says why', () => {
		const src = fs.readFileSync(
			path.join(
				root,
				'vscode/src/vs/workbench/services/extensionManagement/browser/extensionEnablementService.ts'
			),
			'utf8'
		);
		expect(src).toContain("extension.identifier.id.toLowerCase() === 'kortexio.codeforge'");
		expect(src).toContain('Cannot disable the CodeForge extension. It is part of the application.');
	});

	it('opens CodeForge Settings in the centered modal editor', () => {
		const src = fs.readFileSync(
			path.join(root, 'vscode/src/vs/workbench/api/browser/mainThreadWebviewPanels.ts'),
			'utf8'
		);
		expect(src).toContain("viewType === 'codeforge.settings' ? MODAL_GROUP : undefined");
	});

	it('hides kortexio.codeforge from the extension list and refuses uninstall', () => {
		const src = fs.readFileSync(
			path.join(root, 'vscode/src/vs/workbench/contrib/extensions/browser/extensionsWorkbenchService.ts'),
			'utf8'
		);
		expect(src).toContain("extension.identifier.id.toLowerCase() !== 'kortexio.codeforge'");
		expect(src).toContain('Cannot uninstall the CodeForge extension. It is part of the application.');
	});
});

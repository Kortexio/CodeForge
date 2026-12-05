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

	it('hides kortexio.codeforge from the extension list and refuses uninstall', () => {
		const src = fs.readFileSync(
			path.join(root, 'vscode/src/vs/workbench/contrib/extensions/browser/extensionsWorkbenchService.ts'),
			'utf8'
		);
		expect(src).toContain("extension.identifier.id.toLowerCase() !== 'kortexio.codeforge'");
		expect(src).toContain('Cannot uninstall the CodeForge extension. It is part of the application.');
	});
});

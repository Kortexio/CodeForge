/**
 * Extension preferences are edited in the CodeForge Settings panel.
 * The editor Settings UI must not list them, and navigation-only keys are not settings.
 */
import * as fs from 'fs';
import * as path from 'path';

const pkg = JSON.parse(
	fs.readFileSync(path.join(__dirname, '../../extensions/codeforge/package.json'), 'utf8')
) as {
	contributes: { configuration: { properties: Record<string, { included?: boolean }> } };
};

const panel = fs.readFileSync(
	path.join(__dirname, '../../extensions/codeforge/src/settings/aiSettingsPanel.ts'),
	'utf8'
);

describe('extension settings surface', () => {
	const props = pkg.contributes.configuration.properties;

	it('hides every contributed setting from the editor Settings UI', () => {
		const keys = Object.keys(props);
		expect(keys.length).toBeGreaterThan(0);
		// The chat writes this key on Send. included:false removes it from the
		// configuration registry and the write throws before the turn starts.
		const registeredBecauseWritten = new Set(['codeforge.ai.mode']);
		for (const key of keys) {
			if (registeredBecauseWritten.has(key)) {
				expect(props[key].included).not.toBe(false);
				continue;
			}
			expect(props[key].included).toBe(false);
		}
	});

	it('does not register navigation links as settings', () => {
		expect(props['codeforge.ai.openModels']).toBeUndefined();
		expect(props['codeforge.ai.openMcp']).toBeUndefined();
		expect(props['codeforge.ai.openGuardrails']).toBeUndefined();
	});

	it('keeps each action on its settings tab', () => {
		expect(panel).toContain('id="importUserMcp"');
		expect(panel).toContain('id="tab-tools"');
		expect(panel).toContain('id="tab-index"');
		expect(panel).toContain('id="tab-updates"');
		expect(panel).toContain("type: 'refreshMcp'");
		expect(panel).toContain("type: 'reloadSkills'");
		expect(panel).toContain("type: 'indexEmbeddings'");
		expect(panel).toContain("type: 'inspectWorkspace'");
		expect(panel).toContain("type: 'showTrace'");
		expect(panel).toContain("type: 'generateInstructions'");
		expect(panel).toContain("type: 'checkForUpdates'");
	});

	it('keeps governance and MCP cards collapsed until opened, with editable fields', () => {
		expect(panel).toContain("card.className = 'card' + (govOpenId === item.id ? '' : ' collapsed')");
		expect(panel).toContain("card.className = 'card' + (mcpOpenId === mcp.id ? '' : ' collapsed')");
		expect(panel).toContain("type: 'diskSave'");
		expect(panel).toContain('data-act="toggle"');
		expect(panel).toContain('<textarea class="lines" data-f="args"');
		expect(panel).toContain('<textarea class="lines" data-f="env"');
		expect(panel).toContain('textarea.lines');
		expect(panel).toContain('overflow: auto');
	});

	it('uses one button style and shows a visible click state', () => {
		expect(panel).toContain('button.primary:active:not(:disabled)');
		expect(panel).toContain('button.busy');
		expect(panel).toContain('button.done::before');
		expect(panel).toContain('class="secondary" id="reviseHarness"');
		expect(panel).toContain('class="secondary" id="calibrateOpenReport"');
		expect(panel).toContain('class="secondary plugins-manage"');
		expect(panel).not.toContain('background: var(--fg); color: var(--bg)');
		expect(panel).toContain("type: 'actionDone'");
		expect(panel).toContain('function markBusy(btn)');
		expect(panel).toContain("btn.classList.add('busy')");
	});
});

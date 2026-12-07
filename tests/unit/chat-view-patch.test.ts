/**
 * The CHAT tab is removed from the build: the view container and the view are never
 * registered, Ctrl+Alt+I no longer targets that view, and running the patch twice is a no-op.
 */
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { pathToFileURL } from 'url';

const root = path.resolve(__dirname, '../..');
const moduleUrl = pathToFileURL(path.join(root, 'scripts/chat-view-patch.mjs')).href;
const chatDir = path.join(root, 'vscode/src/vs/workbench/contrib/chat/browser');

type PatchRun = { first: string; second: string; changed: [boolean, boolean]; warning?: string };

function runPatch(fn: 'patchChatParticipantSource' | 'patchChatActionsSource', src: string): PatchRun {
	const runner = `
		import { ${fn} as patch } from ${JSON.stringify(moduleUrl)};
		let input = '';
		process.stdin.on('data', d => (input += d));
		process.stdin.on('end', () => {
			const a = patch(input);
			const b = patch(a.src);
			process.stdout.write(JSON.stringify({ first: a.src, second: b.src, changed: [a.changed, b.changed], warning: a.warning }));
		});
	`;
	const r = spawnSync(process.execPath, ['--input-type=module', '-e', runner], { input: src, encoding: 'utf8' });
	expect(r.status).toBe(0);
	return JSON.parse(r.stdout) as PatchRun;
}

const PARTICIPANT_FIXTURE = [
	"const chatViewIcon = registerIcon('chat-view-icon', Codicon.chatSparkle, localize('chatViewIcon', 'View icon of the chat view.'));",
	'',
	'const chatViewContainer: ViewContainer = Registry.as<IViewContainersRegistry>(ViewExtensions.ViewContainersRegistry).registerViewContainer({',
	'\tid: ChatViewContainerId,',
	'}, ViewContainerLocation.AuxiliaryBar, { isDefault: true, doNotRegisterOpenCommand: true });',
	'',
	'const chatViewDescriptor: IViewDescriptor = {',
	'\tid: ChatViewId,',
	'};',
	'Registry.as<IViewsRegistry>(ViewExtensions.ViewsRegistry).registerViews([chatViewDescriptor], chatViewContainer);',
	'',
	'const chatParticipantExtensionPoint = 1;',
	'',
].join('\n');

const ACTIONS_FIXTURE = [
	'class PrimaryOpenChatGlobalAction extends OpenChatGlobalAction {',
	'\tconstructor() {',
	'\t\tsuper({',
	'\t\t\tid: CHAT_OPEN_ACTION_ID,',
	`\t\t\ttitle: localize2('openChat', "Open Chat"),`,
	'\t\t\tkeybinding: {',
	'\t\t\t\tweight: KeybindingWeight.WorkbenchContrib,',
	'\t\t\t\tprimary: KeyMod.CtrlCmd | KeyMod.Alt | KeyCode.KeyI,',
	'\t\t\t\tmac: {',
	'\t\t\t\t\tprimary: KeyMod.CtrlCmd | KeyMod.WinCtrl | KeyCode.KeyI',
	'\t\t\t\t}',
	'\t\t\t},',
	'\t\t\tmenu: [{ id: MenuId.ChatTitleBarMenu }]',
	'\t\t});',
	'\t}',
	'}',
].join('\n');

/** Top-level statements only: registration calls must sit inside the never-called function. */
function topLevelRegistrations(src: string): string[] {
	const out: string[] = [];
	let depth = 0;
	for (const line of src.split(/\r?\n/)) {
		if (depth === 0 && /registerViewContainer\(|registerViews\(/.test(line) && !line.trim().startsWith('//')) out.push(line);
		depth += (line.match(/\{/g) ?? []).length - (line.match(/\}/g) ?? []).length;
	}
	return out;
}

describe('chat view patch', () => {
	it('moves both registrations into a function that is never called, once', () => {
		const r = runPatch('patchChatParticipantSource', PARTICIPANT_FIXTURE);
		expect(r.warning).toBeUndefined();
		expect(r.changed).toEqual([true, false]);
		expect(r.second).toBe(r.first);
		expect(topLevelRegistrations(r.first)).toEqual([]);
		expect(r.first).toContain('function registerBuiltinChatView(): void {');
		expect(r.first).toContain('void registerBuiltinChatView;');
		expect(r.first).not.toMatch(/\bregisterBuiltinChatView\(\)\s*;/);
		expect(r.first).toContain('const chatParticipantExtensionPoint = 1;');
	});

	it('drops Ctrl+Alt+I from Open Chat, once, and keeps the command', () => {
		const r = runPatch('patchChatActionsSource', ACTIONS_FIXTURE);
		expect(r.warning).toBeUndefined();
		expect(r.changed).toEqual([true, false]);
		expect(r.second).toBe(r.first);
		expect(r.first).not.toContain('KeyCode.KeyI');
		expect(r.first).toContain('id: CHAT_OPEN_ACTION_ID,');
		expect(r.first).toContain('menu: [{ id: MenuId.ChatTitleBarMenu }]');
	});

	it('reports a warning instead of changing an unknown file', () => {
		const r = runPatch('patchChatParticipantSource', 'const x = 1;\n');
		expect(r.changed).toEqual([false, false]);
		expect(r.warning).toMatch(/upstream may have changed/);
	});

	const upstream = path.join(chatDir, 'chatParticipant.contribution.ts');
	(fs.existsSync(upstream) ? it : it.skip)('applies to the checked-out Code-OSS sources', () => {
		const participant = runPatch('patchChatParticipantSource', fs.readFileSync(upstream, 'utf8'));
		expect(participant.warning).toBeUndefined();
		expect(topLevelRegistrations(participant.first)).toEqual([]);
		expect(participant.second).toBe(participant.first);
		const actions = runPatch('patchChatActionsSource', fs.readFileSync(path.join(chatDir, 'actions/chatActions.ts'), 'utf8'));
		expect(actions.warning).toBeUndefined();
		expect(actions.second).toBe(actions.first);
		expect(actions.first).not.toMatch(/title: localize2\('openChat', "Open Chat"\),\s*\n\s*keybinding/);
	});
});

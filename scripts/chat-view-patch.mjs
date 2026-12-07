/**
 * Removes the built-in Chat view (the CHAT tab in the Auxiliary Bar) from the Code-OSS build.
 * CodeForge ships its own view container ("AI"). The chat participant extension point and
 * the chat services stay: the Agents window runs the CodeForge participant through them.
 *
 * Pure string transforms so apply-vscode-patches.mjs can run them on every setup and the
 * unit tests can check that running twice changes nothing.
 */

export const CHAT_VIEW_MARKER = 'CodeForge: the built-in Chat view is not registered';
export const CHAT_OPEN_KEY_MARKER = 'CodeForge: Ctrl+Alt+I does not open the built-in Chat view';

const CONTAINER_START =
	'const chatViewContainer: ViewContainer = Registry.as<IViewContainersRegistry>(ViewExtensions.ViewContainersRegistry).registerViewContainer({';
const VIEWS_LINE =
	'Registry.as<IViewsRegistry>(ViewExtensions.ViewsRegistry).registerViews([chatViewDescriptor], chatViewContainer);';

/**
 * chatParticipant.contribution.ts: the container and view registrations move into a function
 * that is never called. Every import stays referenced (the workbench builds with noUnusedLocals).
 */
export function patchChatParticipantSource(src) {
	if (src.includes(CHAT_VIEW_MARKER)) return { src, changed: false, warning: undefined };
	const start = src.indexOf(CONTAINER_START);
	const viewsAt = src.indexOf(VIEWS_LINE, start);
	if (start < 0 || viewsAt < 0) {
		return {
			src,
			changed: false,
			warning: 'Could not find the Chat view container and view registration — upstream may have changed',
		};
	}
	const end = viewsAt + VIEWS_LINE.length;
	const eol = src.includes('\r\n') ? '\r\n' : '\n';
	const body = src
		.slice(start, end)
		.split(/\r?\n/)
		.map(line => (line ? `\t${line}` : line))
		.join(eol);
	const wrapped = [
		`// ${CHAT_VIEW_MARKER} (no CHAT tab in the Auxiliary Bar; codeforge ships "AI").`,
		'function registerBuiltinChatView(): void {',
		body,
		'}',
		'void registerBuiltinChatView;',
	].join(eol);
	return { src: src.slice(0, start) + wrapped + src.slice(end), changed: true, warning: undefined };
}

const OPEN_CHAT_KEYBINDING = /(id: CHAT_OPEN_ACTION_ID,\s*\n\s*title: localize2\('openChat', "Open Chat"\),)\s*\n(\s*)keybinding: \{\s*\n\s*weight: KeybindingWeight\.WorkbenchContrib,\s*\n\s*primary: KeyMod\.CtrlCmd \| KeyMod\.Alt \| KeyCode\.KeyI,\s*\n\s*mac: \{\s*\n\s*primary: KeyMod\.CtrlCmd \| KeyMod\.WinCtrl \| KeyCode\.KeyI\s*\n\s*\}\s*\n\s*\},/;

/** chatActions.ts: workbench.action.chat.open keeps its command but loses Ctrl+Alt+I. */
export function patchChatActionsSource(src) {
	if (src.includes(CHAT_OPEN_KEY_MARKER)) return { src, changed: false, warning: undefined };
	if (!OPEN_CHAT_KEYBINDING.test(src)) {
		return {
			src,
			changed: false,
			warning: 'Could not find the Open Chat keybinding — upstream may have changed',
		};
	}
	const eol = src.includes('\r\n') ? '\r\n' : '\n';
	return {
		src: src.replace(OPEN_CHAT_KEYBINDING, (_m, head, indent) => `${head}${eol}${indent}// ${CHAT_OPEN_KEY_MARKER}.`),
		changed: true,
		warning: undefined,
	};
}

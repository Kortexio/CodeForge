/**
 * Product mode: same CORE tools, with verify hints for a running app.
 */

import type { AgentModeDefinition } from './agentModes';

export const PRODUCT_MODE: AgentModeDefinition = {
	id: 'product',
	title: 'Product',
	description: 'Verify the running app in the browser and, when needed, on the desktop.',
	systemPrompt: [
		'### Product mode',
		'After source edits, open the app (dev server URL or the URL you started) with browser_navigate.',
		'Read the After-state before the final summary.',
		'The page is CodeForge Playwright (bundled, any workspace). Canvas and WebGL pixels are in browser_screenshot. Do not ask the user to open the URL and do not add Playwright to the workspace.',
	].join('\n'),
	skillHints: [],
	toolGroups: ['browser'],
};

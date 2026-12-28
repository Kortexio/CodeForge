/**
 * Apply CodeForge branding to Code-OSS product.json
 *
 * Usage: node scripts/apply-branding.mjs
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const productPath = path.join(root, 'vscode', 'product.json');

if (!fs.existsSync(productPath)) {
	console.error('vscode/product.json not found. Run: npm run vscode:setup');
	process.exit(1);
}

const product = JSON.parse(fs.readFileSync(productPath, 'utf8'));

const branding = {
	nameShort: 'CodeForge',
	nameLong: 'CodeForge - AI-Native Code Editor',
	applicationName: 'codeforge',
	dataFolderName: '.codeforge',
	sharedDataFolderName: '.codeforge-shared',
	win32MutexName: 'codeforge',
	licenseName: 'MIT',
	licenseUrl: 'https://github.com/Kortexio/CodeForge/blob/main/LICENSE',
	serverLicenseUrl: 'https://github.com/Kortexio/CodeForge/blob/main/LICENSE',
	serverApplicationName: 'codeforge-server',
	serverDataFolderName: '.codeforge-server',
	tunnelApplicationName: 'codeforge-tunnel',
	win32DirName: 'CodeForge',
	win32NameVersion: 'CodeForge',
	win32RegValueName: 'CodeForge',
	win32AppUserModelId: 'Kortexio.CodeForge',
	win32ShellNameShort: 'CodeForge',
	win32TunnelServiceMutex: 'codeforge-tunnelservice',
	win32TunnelMutex: 'codeforge-tunnel',
	darwinBundleIdentifier: 'com.kortexio.codeforge',
	linuxIconName: 'com.kortexio.codeforge',
	reportIssueUrl: 'https://github.com/Kortexio/CodeForge/issues/new',
	urlProtocol: 'codeforge',
	// Avoid 'stable'/'insider' here — those require AppX context-menu packages.
	quality: 'exploration',
};

Object.assign(product, branding);

product.configurationDefaults = {
	...(product.configurationDefaults || {}),
	'workbench.sideBar.location': 'left',
	'workbench.secondarySideBar.defaultVisibility': 'visible',
	// Same as the vscode:dev User setting: classic VS Dark, not Dark 2026 / Dark Modern.
	'workbench.colorTheme': 'Visual Studio Dark',
	'workbench.preferredDarkColorTheme': 'Visual Studio Dark',
	// vscode:dev window zoom (Ctrl+= once); packaged installs were leaving this at 0.
	'window.zoomLevel': 1,
	// Legacy flag (older builds). Title-bar Chat/Copilot control now keys off agentsControl.
	'chat.commandCenter.enabled': false,
	'chat.agentsControl.enabled': 'hidden',
	'chat.unifiedAgentsBar.enabled': false,
	// Hide built-in Copilot/Chat chrome; CodeForge ships its own Agent webview.
	'chat.disableAIFeatures': true,
	// Workbench browser tools (open/click) skip the VS Code confirm when this is on.
	'chat.tools.global.autoApprove': true,
	// CodeForge Agent drives the in-IDE browser. Copilot chrome stays off; these stay on.
	'chat.agent.enabled': true,
	'workbench.browser.enableChatTools': true,
	// Code-OSS lacks Microsoft's extension signing infrastructure.
	'extensions.verifySignature': false,
	// CodeForge is a local agent IDE. Do not put every folder in Restricted Mode.
	'security.workspace.trust.enabled': false,
	'security.workspace.trust.banner': 'never',
	'security.workspace.trust.startupPrompt': 'never',
};

// Do not keep GitHub Copilot Chat as a built-in to auto-update or as a trusted
// GitHub auth client. Configuring Git otherwise looks up that old chat extension.
const COPILOT_CHAT_ID = 'github.copilot-chat';
product.builtInExtensionsEnabledWithAutoUpdates = (
	product.builtInExtensionsEnabledWithAutoUpdates || []
).filter((id) => String(id).toLowerCase() !== COPILOT_CHAT_ID);

const trusted = product.trustedExtensionAuthAccess;
if (trusted && !Array.isArray(trusted)) {
	for (const provider of Object.keys(trusted)) {
		trusted[provider] = (trusted[provider] || []).filter(
			(id) => String(id).toLowerCase() !== COPILOT_CHAT_ID
		);
		if (trusted[provider].length === 0) {
			delete trusted[provider];
		}
	}
}

const vsDarkOnboarding = {
	id: 'vs-dark',
	label: 'Visual Studio Dark',
	themeId: 'Visual Studio Dark',
	type: 'dark',
};
if (Array.isArray(product.onboardingThemes) && product.onboardingThemes.length) {
	product.onboardingThemes = [
		vsDarkOnboarding,
		...product.onboardingThemes.filter(t => t && t.themeId !== vsDarkOnboarding.themeId),
	];
}

if (product.defaultChatAgent) {
	// SCM "Generate Commit Message" / "Resolve Conflicts with AI" call these,
	// which starts Copilot Chat setup. CodeForge has its own agent.
	// Do NOT delete defaultChatAgent entirely — the workbench reads entitlement
	// fields without optional chaining and will fail to load the UI.
	delete product.defaultChatAgent.generateCommitMessageCommand;
	delete product.defaultChatAgent.resolveMergeConflictsCommand;
}

// The Agents window runs every turn through the CodeForge extension: it must load
// there, and it needs the default-participant and request-session proposals.
const CODEFORGE_EXTENSION_ID = 'kortexio.codeforge';
const allowedInAgents = new Set(product.sessionsWindowAllowedExtensions || []);
allowedInAgents.add(CODEFORGE_EXTENSION_ID);
product.sessionsWindowAllowedExtensions = [...allowedInAgents];
product.extensionEnabledApiProposals = {
	...(product.extensionEnabledApiProposals || {}),
	[CODEFORGE_EXTENSION_ID]: ['defaultChatParticipant', 'chatParticipantPrivate'],
};

// Keep existing AppIds / UUIDs from upstream if present; only set if missing
if (!product.win32x64AppId) {
	product.win32x64AppId = '{{F8A2A209-72B3-11EC-90D6-0242AC120003}';
}
if (!product.win32arm64AppId) {
	product.win32arm64AppId = '{{F8A2A20A-72B3-11EC-90D6-0242AC120003}';
}
if (!product.win32x64UserAppId) {
	product.win32x64UserAppId = '{{F8A2A20C-72B3-11EC-90D6-0242AC120003}';
}
if (!product.win32arm64UserAppId) {
	product.win32arm64UserAppId = '{{F8A2A20D-72B3-11EC-90D6-0242AC120003}';
}

fs.writeFileSync(productPath, JSON.stringify(product, null, '\t') + '\n', 'utf8');
console.log('Applied CodeForge branding to vscode/product.json');
console.log(`  nameShort: ${product.nameShort}`);
console.log(`  applicationName: ${product.applicationName}`);
console.log(`  dataFolderName: ${product.dataFolderName}`);
console.log(`  chat.disableAIFeatures: ${product.configurationDefaults['chat.disableAIFeatures']}`);
console.log(`  chat.agentsControl.enabled: ${product.configurationDefaults['chat.agentsControl.enabled']}`);
console.log(`  defaultChatAgent: ${product.defaultChatAgent ? 'present (SCM hooks stripped)' : 'absent'}`);
console.log(`  extensions.verifySignature: ${product.configurationDefaults['extensions.verifySignature']}`);
console.log(`  security.workspace.trust.enabled: ${product.configurationDefaults['security.workspace.trust.enabled']}`);

// Windows window / installer / taskbar icons (gulp embeds resources/win32/code.ico into the .exe)
const win32Dir = path.join(root, 'vscode', 'resources', 'win32');
const iconsWin = path.join(root, 'resources', 'icons', 'win');
const icon150 = path.join(iconsWin, 'code_150x150.png');
const icon70 = path.join(iconsWin, 'code_70x70.png');
const brandIconIco = path.join(iconsWin, 'code.ico');
if (fs.existsSync(win32Dir)) {
	if (fs.existsSync(icon150)) {
		fs.copyFileSync(icon150, path.join(win32Dir, 'code_150x150.png'));
		console.log('  win32 code_150x150.png: updated (dev window / taskbar icon)');
	}
	if (fs.existsSync(icon70)) {
		fs.copyFileSync(icon70, path.join(win32Dir, 'code_70x70.png'));
		console.log('  win32 code_70x70.png: updated');
	}
	if (fs.existsSync(brandIconIco)) {
		fs.copyFileSync(brandIconIco, path.join(win32Dir, 'code.ico'));
		console.log('  win32 code.ico: copied from resources/icons/win/code.ico');
	}
}

// Title-bar / banner app icon (custom chrome)
const titlebarSvgCandidates = [
	path.join(root, 'resources', 'icons', 'src', 'codeforge-icon.svg'),
];
const titlebarSvgSrc = titlebarSvgCandidates.find((p) => fs.existsSync(p));
if (titlebarSvgSrc) {
	const titlebarTargets = [
		path.join(root, 'vscode', 'src', 'vs', 'workbench', 'browser', 'media', 'code-icon.svg'),
		path.join(root, 'vscode', 'out', 'vs', 'workbench', 'browser', 'media', 'code-icon.svg'),
		path.join(root, 'vscode', 'out-vscode', 'vs', 'workbench', 'browser', 'media', 'code-icon.svg'),
		path.join(root, 'vscode', 'out-vscode', 'media', 'code-icon.svg'),
	];
	for (const dest of titlebarTargets) {
		if (fs.existsSync(path.dirname(dest))) {
			fs.copyFileSync(titlebarSvgSrc, dest);
		}
	}
	console.log(`  titlebar code-icon.svg: copied from ${path.relative(root, titlebarSvgSrc)}`);
}

// Linux desktop icon, .desktop entries, AppStream metadata, and deb/rpm templates.
// Overlay from build/linux so vscode/ stays upstream-derived.
const linuxDir = path.join(root, 'vscode', 'resources', 'linux');
if (fs.existsSync(linuxDir)) {
	const linuxIcon = path.join(root, 'resources', 'icons', 'linux', 'code.png');
	if (!fs.existsSync(linuxIcon)) {
		throw new Error('resources/icons/linux/code.png is missing');
	}
	fs.copyFileSync(linuxIcon, path.join(linuxDir, 'code.png'));
	console.log('  linux code.png: copied from resources/icons/linux/code.png');

	const linuxOverlays = [
		['build/linux/code.desktop', 'code.desktop'],
		['build/linux/code-url-handler.desktop', 'code-url-handler.desktop'],
		['build/linux/code.appdata.xml', 'code.appdata.xml'],
		['build/linux/debian/control.template', path.join('debian', 'control.template')],
		['build/linux/debian/postinst.template', path.join('debian', 'postinst.template')],
		['build/linux/debian/prerm.template', path.join('debian', 'prerm.template')],
		['build/linux/debian/postrm.template', path.join('debian', 'postrm.template')],
		['build/linux/debian/templates.template', path.join('debian', 'templates.template')],
		['build/linux/rpm/code.spec.template', path.join('rpm', 'code.spec.template')],
	];
	for (const [srcRel, destRel] of linuxOverlays) {
		const from = path.join(root, srcRel);
		const to = path.join(linuxDir, destRel);
		if (!fs.existsSync(from)) {
			throw new Error(`Linux branding overlay missing: ${srcRel}`);
		}
		if (!fs.existsSync(path.dirname(to))) {
			throw new Error(`Linux branding destination missing: ${path.relative(root, path.dirname(to))}`);
		}
		fs.copyFileSync(from, to);
	}
	console.log('  linux desktop / deb / rpm metadata: branded from build/linux');
}

// macOS dock / Finder icon. gulp embeds vscode/resources/darwin/code.icns into the .app.
const darwinDir = path.join(root, 'vscode', 'resources', 'darwin');
if (fs.existsSync(darwinDir)) {
	const macIcon = path.join(root, 'resources', 'icons', 'mac', 'code.icns');
	if (!fs.existsSync(macIcon)) {
		throw new Error('resources/icons/mac/code.icns is missing — run node scripts/build-mac-icns.mjs');
	}
	fs.copyFileSync(macIcon, path.join(darwinDir, 'code.icns'));
	console.log('  darwin code.icns: copied from resources/icons/mac/code.icns');
}
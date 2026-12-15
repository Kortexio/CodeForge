/**
 * Apply CodeForge patches on top of Code-OSS.
 * Currently:
 * - Allow Visual Studio 2026 (folder "18") in Windows toolchain check
 * - Register codeforge in gulpfile.extensions.ts compilations
 * - Strip upstream Copilot / Claude / Codex npm deps CodeForge does not ship
 */

import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { patchChatActionsSource, patchChatParticipantSource } from './chat-view-patch.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const preinstallPath = path.join(root, 'vscode', 'build', 'npm', 'preinstall.ts');
const gulpExtensionsPath = path.join(root, 'vscode', 'build', 'gulpfile.extensions.ts');

/**
 * Microsoft agent-host / Copilot / Codex packages. CodeForge ships its own agent
 * (extensions/codeforge) and strips the built-in Copilot extension at package time.
 * Keeping these in package.json only inflates install size and caused Release CI
 * peer conflicts (`@anthropic-ai/sdk` vs `claude-agent-sdk`).
 *
 * Kept on purpose: `foundry-local-sdk` (dictation typecheck), `@microsoft/mxc-sdk` (sandbox).
 */
const UNUSED_VENDOR_AI_PACKAGES = [
	'@anthropic-ai/sdk',
	'@anthropic-ai/claude-agent-sdk',
	'@openai/codex',
	'@github/copilot',
	'@github/copilot-sdk',
	'@vscode/copilot-api',
];

function stripUnusedVendorAiPackages(packageJsonPath, label) {
	if (!fs.existsSync(packageJsonPath)) {
		return;
	}
	const pkg = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
	const sections = ['dependencies', 'devDependencies', 'optionalDependencies'];
	const removed = [];
	for (const section of sections) {
		const bag = pkg[section];
		if (!bag || typeof bag !== 'object') continue;
		for (const name of UNUSED_VENDOR_AI_PACKAGES) {
			if (Object.prototype.hasOwnProperty.call(bag, name)) {
				delete bag[name];
				removed.push(`${section}:${name}`);
			}
		}
		// Platform optional packages pulled only for Copilot CLI (e.g. @github/copilot-win32-x64).
		for (const name of Object.keys(bag)) {
			if (/^@github\/copilot-/.test(name) || /^@anthropic-ai\/claude-agent-sdk-/.test(name) || /^@openai\/codex-/.test(name)) {
				delete bag[name];
				removed.push(`${section}:${name}`);
			}
		}
	}
	if (removed.length === 0) {
		console.log(`Vendor AI deps already stripped from ${label}`);
		return;
	}
	fs.writeFileSync(packageJsonPath, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
	console.log(`Stripped unused vendor AI deps from ${label}: ${removed.join(', ')}`);
}

stripUnusedVendorAiPackages(path.join(root, 'vscode', 'package.json'), 'vscode/package.json');
stripUnusedVendorAiPackages(path.join(root, 'vscode', 'remote', 'package.json'), 'vscode/remote/package.json');

/**
 * The agent-host sources stay in the compile (the workbench and the main
 * process import them) but the vendor packages above are stripped. Ambient
 * stubs let `compile-client` typecheck those imports without installing them.
 * CodeForge does not call these SDKs; a runtime hit on that path still fails.
 */
function writeVendorAiTypeStubs() {
	const agentHost = path.join(root, 'vscode', 'src', 'vs', 'platform', 'agentHost');
	const outFile = path.join(root, 'vscode', 'src', 'typings', 'codeforge-vendor-ai-stubs.d.ts');
	if (!fs.existsSync(agentHost)) {
		console.warn('Vendor AI stubs skipped: agentHost sources not found');
		return;
	}
	const specs = [
		'@anthropic-ai/sdk',
		'@anthropic-ai/claude-agent-sdk',
		'@github/copilot-sdk',
		'@github/copilot',
		'@vscode/copilot-api',
		'@openai/codex',
	];
	const mods = new Map(specs.map(spec => [spec, { named: new Set(), defaults: new Set(), members: new Map() }]));
	const walk = dir => {
		for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				walk(full);
			} else if (entry.name.endsWith('.ts')) {
				scanVendorImports(full, mods);
			}
		}
	};
	walk(agentHost);
	const blocks = [];
	for (const spec of specs) {
		const rec = mods.get(spec);
		if (rec.named.size === 0 && rec.defaults.size === 0) {
			continue;
		}
		const lines = [`declare module '${spec}' {`];
		for (const name of [...rec.defaults].sort()) {
			const members = [...(rec.members.get(name) ?? [])].sort();
			lines.push(`\tdeclare class ${name} {`);
			lines.push('\t\tconstructor(...args: any[]);');
			lines.push('\t}');
			if (members.length > 0) {
				lines.push(`\tdeclare namespace ${name} {`);
				for (const member of members) {
					lines.push(`\t\texport type ${member} = any;`);
				}
				lines.push('\t}');
			}
			lines.push(`\texport default ${name};`);
		}
		for (const name of [...rec.named].sort()) {
			// A class is both a value and a type. `export const X: any` is only a value,
			// and `import type { X }` then fails wherever the source uses X as a type.
			lines.push(`\texport class ${name} {`);
			lines.push('\t\tconstructor(...args: any[]);');
			lines.push('\t\t[key: string]: any;');
			lines.push('\t}');
		}
		lines.push('}');
		blocks.push(lines.join('\n'));
	}
	const header = [
		'/*---------------------------------------------------------------------------------------------',
		' * CodeForge: ambient stand-ins for vendor AI SDKs stripped from package.json.',
		' * Generated by scripts/apply-vscode-patches.mjs. Not a runtime implementation.',
		' *--------------------------------------------------------------------------------------------*/',
		'',
	].join('\n');
	const next = `${header}${blocks.join('\n\n')}\n`;
	fs.mkdirSync(path.dirname(outFile), { recursive: true });
	if (fs.existsSync(outFile) && fs.readFileSync(outFile, 'utf8') === next) {
		console.log('Vendor AI type stubs already match agentHost imports');
		return;
	}
	fs.writeFileSync(outFile, next, 'utf8');
	console.log(`Wrote vendor AI type stubs to ${path.relative(root, outFile)}`);
}

function scanVendorImports(file, mods) {
	const src = fs.readFileSync(file, 'utf8');
	const re = /import\s+(?:type\s+)?([\w*\s{},]+)\s+from\s+['"]([^'"]+)['"]/g;
	let match;
	while ((match = re.exec(src))) {
		const rec = mods.get(match[2]);
		if (!rec) {
			continue;
		}
		const clause = match[1].trim();
		if (clause.startsWith('{')) {
			addVendorNamed(rec, clause.slice(1, -1));
		} else if (clause.includes('{')) {
			const [def, rest] = clause.split('{');
			const name = def.replace(',', '').replace(/^type\s+/, '').trim();
			if (name) {
				rec.defaults.add(name);
			}
			addVendorNamed(rec, rest.replace('}', ''));
		} else {
			const name = clause.replace(/^type\s+/, '').trim();
			if (name) {
				rec.defaults.add(name);
			}
		}
	}
	for (const rec of mods.values()) {
		for (const name of rec.defaults) {
			const memberRe = new RegExp(`\\b${name}\\.([A-Za-z_]\\w*)`, 'g');
			let member;
			while ((member = memberRe.exec(src))) {
				if (!rec.members.has(name)) {
					rec.members.set(name, new Set());
				}
				rec.members.get(name).add(member[1]);
			}
		}
	}
}

function addVendorNamed(rec, body) {
	for (const part of body.split(',')) {
		const name = part.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0].trim();
		if (name && name !== '*') {
			rec.named.add(name);
		}
	}
}

writeVendorAiTypeStubs();

// Tests stay in the project. Excluding them makes the gulp file stream feed
// sources the TypeScript program does not list, and the emit step aborts.
// @ts-nocheck below is what keeps those files from failing the typecheck.

/**
 * `any` stand-ins still fail strict checks (implicit any, missing generics) inside
 * the upstream agent host. Those files are the Copilot/Claude host CodeForge does
 * not ship. `@ts-nocheck` lets compile-client finish; executing that path at
 * runtime still needs the stripped packages and is not the CodeForge agent.
 */
function nocheckStrippedAgentHost() {
	const agentHost = path.join(root, 'vscode', 'src', 'vs', 'platform', 'agentHost');
	if (!fs.existsSync(agentHost)) return;
	const marker = '// @ts-nocheck CodeForge: vendor AI SDKs are stripped from this build.';
	const roots = [
		path.join(agentHost, 'node', 'claude'),
		path.join(agentHost, 'node', 'copilot'),
		path.join(agentHost, 'node', 'codex'),
		path.join(agentHost, 'node', 'otel'),
		path.join(agentHost, 'common', 'otel'),
		path.join(agentHost, 'test'),
	];
	const files = [
		path.join(agentHost, 'node', 'shared', 'copilotApiService.ts'),
		path.join(agentHost, 'node', 'agentHostGitHubTelemetryRouter.ts'),
	];
	const walk = dir => {
		if (!fs.existsSync(dir)) return;
		for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) walk(full);
			else if (entry.name.endsWith('.ts')) files.push(full);
		}
	};
	for (const dir of roots) walk(dir);
	let stamped = 0;
	for (const file of files) {
		if (!fs.existsSync(file)) continue;
		const src = fs.readFileSync(file, 'utf8');
		if (src.startsWith(marker)) continue;
		fs.writeFileSync(file, `${marker}\n${src}`, 'utf8');
		stamped++;
	}
	console.log(stamped === 0 ? 'Agent-host @ts-nocheck already applied' : `Stamped @ts-nocheck on ${stamped} agent-host files`);
}

nocheckStrippedAgentHost();

if (!fs.existsSync(preinstallPath)) {
	console.error('vscode/build/npm/preinstall.ts not found. Run vscode setup first.');
	process.exit(1);
}

let source = fs.readFileSync(preinstallPath, 'utf8');

const oldVersions = `const supportedVersions = ['2022', '2019'];`;
const newVersions = `const supportedVersions = ['2022', '2019', '18', '2026'];`;
// Upstream (2026+) uses year/folder objects and already lists VS 2026.
const upstreamObjectForm =
	/const supportedVersions = \[[\s\S]*?\{ year: '2026', folder: '18' \}[\s\S]*?\];/.test(source);

if (source.includes(oldVersions)) {
	source = source.replace(oldVersions, newVersions);
	source = source.replace(
		'set vs2022_install=<path> (or vs2019_install for older versions)',
		'set vs2022_install=<path> (or vs2019_install / vs18_install / vs2026_install)'
	);
	fs.writeFileSync(preinstallPath, source, 'utf8');
	console.log('Patched vscode/build/npm/preinstall.ts to accept Visual Studio 2026 (18)');
} else if (source.includes(newVersions) || upstreamObjectForm) {
	console.log('VS toolchain patch already applied (or upstream includes VS 2026)');
} else {
	console.error('Could not find supportedVersions marker in preinstall.ts — upstream may have changed.');
	process.exit(1);
}

// Register built-in AI extension compilation
if (fs.existsSync(gulpExtensionsPath)) {
	let gulpSrc = fs.readFileSync(gulpExtensionsPath, 'utf8');
	const marker = `'extensions/codeforge/tsconfig.json',`;
	if (gulpSrc.includes(marker)) {
		console.log('codeforge already registered in gulpfile.extensions.ts');
	} else {
		const anchor = `'extensions/npm/tsconfig.json',`;
		if (!gulpSrc.includes(anchor)) {
			console.error('Could not find npm tsconfig anchor in gulpfile.extensions.ts');
			process.exit(1);
		}
		gulpSrc = gulpSrc.replace(anchor, `${anchor}\n\t${marker}`);
		fs.writeFileSync(gulpExtensionsPath, gulpSrc, 'utf8');
		console.log('Registered extensions/codeforge in gulpfile.extensions.ts');
	}
}

// Allow local Windows packaging without Windows SDK signtool.exe
const gulpVscodePath = path.join(root, 'vscode', 'build', 'gulpfile.vscode.ts');
if (fs.existsSync(gulpVscodePath)) {
	let gulpVscode = fs.readFileSync(gulpVscodePath, 'utf8');
	const oldSign = `function hasAuthenticodeSignature(filePath: string): Promise<boolean> {
	return new Promise((resolve, reject) => {
		const proc = cp.spawn('signtool.exe', ['verify', '/pa', filePath]);
		proc.on('error', reject);
		proc.on('exit', code => resolve(code === 0));
	});
}`;
	const newSign = `function hasAuthenticodeSignature(filePath: string): Promise<boolean> {
	return new Promise((resolve, reject) => {
		const proc = cp.spawn('signtool.exe', ['verify', '/pa', filePath]);
		proc.on('error', (err: NodeJS.ErrnoException) => {
			// Local builds often lack the Windows SDK signtool on PATH.
			if (err && err.code === 'ENOENT') {
				resolve(false);
				return;
			}
			reject(err);
		});
		proc.on('exit', code => resolve(code === 0));
	});
}`;
	if (gulpVscode.includes('if (err && err.code === \'ENOENT\')')) {
		console.log('signtool ENOENT patch already applied');
	} else if (gulpVscode.includes(oldSign)) {
		gulpVscode = gulpVscode.replace(oldSign, newSign);
		fs.writeFileSync(gulpVscodePath, gulpVscode, 'utf8');
		console.log('Patched gulpfile.vscode.ts to tolerate missing signtool.exe');
	} else {
		console.warn('Could not patch signtool handling — upstream may have changed');
	}
}

// Remove the built-in Chat view (CHAT tab in the Auxiliary Bar) — CodeForge ships codeforge ("AI").
const chatBrowserDir = path.join(root, 'vscode', 'src', 'vs', 'workbench', 'contrib', 'chat', 'browser');
for (const [file, patch, done] of [
	[path.join(chatBrowserDir, 'chatParticipant.contribution.ts'), patchChatParticipantSource, 'Chat view registration removal'],
	[path.join(chatBrowserDir, 'actions', 'chatActions.ts'), patchChatActionsSource, 'Open Chat keybinding removal'],
]) {
	if (!fs.existsSync(file)) continue;
	const result = patch(fs.readFileSync(file, 'utf8'));
	if (result.warning) {
		console.warn(result.warning);
	} else if (result.changed) {
		fs.writeFileSync(file, result.src, 'utf8');
		console.log(`Patched ${path.basename(file)}: ${done}`);
	} else {
		console.log(`${done} already applied`);
	}
}

// CodeForge: top-level Settings TOC entry "AI" (between Chat and Features).
const settingsLayoutPath = path.join(
	root,
	'vscode',
	'src',
	'vs',
	'workbench',
	'contrib',
	'preferences',
	'browser',
	'settingsLayout.ts'
);
if (fs.existsSync(settingsLayoutPath)) {
	let layoutSrc = fs.readFileSync(settingsLayoutPath, 'utf8');
	const aiTocUnifiedMarker = "id: 'ai/models'";
	const featuresAnchor = `\t\t{
			id: 'features',
			label: localize('features', "Features"),`;
	const aiNode = `\t\t{
			id: 'ai',
			label: localize('ai', "AI"),
			children: [
				{
					id: 'ai/models',
					label: localize('aiModels', "Models"),
					settings: ['codeforge.ai.openModels']
				},
				{
					id: 'ai/mcp',
					label: localize('aiMcp', "MCP"),
					settings: ['codeforge.ai.openMcp']
				},
				{
					id: 'ai/guardrails',
					label: localize('aiGuardrails', "Guardrails"),
					settings: ['codeforge.ai.openGuardrails']
				},
				{
					id: 'ai/agent',
					label: localize('aiAgent', "Agent"),
					settings: [
						'codeforge.ai.enabled',
						'codeforge.ai.mode',
						'codeforge.ai.weakModelMode',
						'codeforge.ai.agent*',
						'codeforge.ai.collapse*',
						'codeforge.ai.traceLevel',
						'codeforge.ai.autoApprove*',
						'codeforge.ai.previewEdits',
						'codeforge.ai.contextBudget',
						'codeforge.ai.tabCompletion'
					]
				}
			]
		},
`;

	if (layoutSrc.includes(aiTocUnifiedMarker) && layoutSrc.includes("localize('ai', \"AI\")")) {
		console.log('AI Settings TOC (Models/MCP/Guardrails/Agent) already present in settingsLayout.ts');
	} else {
		const aiStart = layoutSrc.indexOf("\t\t{\n\t\t\tid: 'ai',");
		const featuresStart = layoutSrc.indexOf(featuresAnchor);
		if (aiStart >= 0 && featuresStart > aiStart) {
			layoutSrc = layoutSrc.slice(0, aiStart) + aiNode + layoutSrc.slice(featuresStart);
			fs.writeFileSync(settingsLayoutPath, layoutSrc, 'utf8');
			console.log('Patched settingsLayout.ts: unified AI TOC with CodeForge Settings sections');
		} else if (featuresStart >= 0) {
			layoutSrc = layoutSrc.replace(featuresAnchor, aiNode + featuresAnchor);
			fs.writeFileSync(settingsLayoutPath, layoutSrc, 'utf8');
			console.log('Patched settingsLayout.ts: inserted AI TOC between Chat and Features');
		} else {
			console.warn('Could not find Features TOC anchor in settingsLayout.ts — upstream may have changed');
		}
	}
}

// CodeForge: promote extension settings into top-level AI TOC (core resolve drops empty AI node).
const settingsEditor2Path = path.join(
	root,
	'vscode',
	'src',
	'vs',
	'workbench',
	'contrib',
	'preferences',
	'browser',
	'settingsEditor2.ts'
);
if (fs.existsSync(settingsEditor2Path)) {
	let editorSrc = fs.readFileSync(settingsEditor2Path, 'utf8');
	const promoteMarker = 'CodeForge: extension settings are not matched by core tocData resolve';
	if (editorSrc.includes(promoteMarker)) {
		console.log('AI TOC promote patch already present in settingsEditor2.ts');
	} else {
		const promoteOld = `		resolvedSettingsRoot.children!.push(await createTocTreeForExtensionSettings(this.extensionService, extensionSettingsGroups, filter));

		resolvedSettingsRoot.children!.unshift(getCommonlyUsedData(groups));`;
		const promoteNew = `		// CodeForge: extension settings are not matched by core tocData resolve, so the AI node
		// would disappear. Promote kortexio.codeforge into the top-level AI TOC (between Chat and Features).
		const codeforgeExtId = 'kortexio.codeforge';
		const codeforgeSettingsGroups = extensionSettingsGroups.filter(g => g.extensionInfo?.id.toLowerCase() === codeforgeExtId);
		const otherExtensionSettingsGroups = extensionSettingsGroups.filter(g => g.extensionInfo?.id.toLowerCase() !== codeforgeExtId);
		const aiTocTemplate = tocData.children?.find(child => child.id === 'ai');
		if (aiTocTemplate && codeforgeSettingsGroups.length) {
			const aiTree = resolveSettingsTree(aiTocTemplate, codeforgeSettingsGroups, filter, this.logService).tree;
			const featuresIdx = resolvedSettingsRoot.children!.findIndex(child => child.id === 'features');
			if (featuresIdx >= 0) {
				resolvedSettingsRoot.children!.splice(featuresIdx, 0, aiTree);
			} else {
				resolvedSettingsRoot.children!.push(aiTree);
			}
		}

		resolvedSettingsRoot.children!.push(await createTocTreeForExtensionSettings(this.extensionService, otherExtensionSettingsGroups, filter));

		resolvedSettingsRoot.children!.unshift(getCommonlyUsedData(groups));`;
		if (editorSrc.includes(promoteOld)) {
			editorSrc = editorSrc.replace(promoteOld, promoteNew);
			fs.writeFileSync(settingsEditor2Path, editorSrc, 'utf8');
			console.log('Patched settingsEditor2.ts: promote CodeForge settings into AI TOC');
		} else {
			console.warn('Could not find settingsEditor2 extension TOC push — upstream may have changed');
		}
	}
}

// CodeForge does not ship built-in Copilot — skip the ripgrep shim when the SDK is absent,
// skip fetching platform Copilot packages, and do not require copilotVersions in product.json.
const gulpVscodeWinPath = path.join(root, 'vscode', 'build', 'gulpfile.vscode.ts');
if (fs.existsSync(gulpVscodeWinPath)) {
	let gulpSrc = fs.readFileSync(gulpVscodeWinPath, 'utf8');
	let changed = false;

	const shimCall =
		'prepareBuiltInCopilotRipgrepShim(platform, arch, builtInCopilotExtensionDir, appNodeModulesDir);';
	const shimGuard = `if (!fs.existsSync(path.join(builtInCopilotExtensionDir, 'node_modules', '@github', 'copilot', 'sdk'))) {
			console.warn('[prepareCopilotRipgrepShimTask] Skipping Copilot ripgrep shim (SDK not present).');
			return;
		}
		${shimCall}`;
	if (gulpSrc.includes('Skipping Copilot ripgrep shim')) {
		console.log('Copilot ripgrep shim skip already present');
	} else if (gulpSrc.includes(shimCall)) {
		gulpSrc = gulpSrc.replace(shimCall, shimGuard);
		changed = true;
		console.log('Patched gulpfile.vscode.ts to skip Copilot ripgrep shim when SDK is missing');
	} else {
		console.warn('Could not find Copilot ripgrep shim call in gulpfile.vscode.ts');
	}

	const ensureCall = 'ensureCopilotPlatformPackage(platform, arch);';
	const ensureSkip =
		`// CodeForge: Copilot npm packages are stripped — do not fetch platform natives.\n` +
		`\t\tconsole.warn('[CodeForge] Skipping ensureCopilotPlatformPackage');\n`;
	if (gulpSrc.includes('[CodeForge] Skipping ensureCopilotPlatformPackage')) {
		console.log('ensureCopilotPlatformPackage skip already present');
	} else if (gulpSrc.includes(ensureCall)) {
		gulpSrc = gulpSrc.replace(ensureCall, ensureSkip);
		changed = true;
		console.log('Patched gulpfile.vscode.ts to skip ensureCopilotPlatformPackage');
	} else {
		console.warn('Could not find ensureCopilotPlatformPackage call in gulpfile.vscode.ts');
	}

	const copilotVersionsBlock =
		`json.copilotVersions = {\n` +
		`\t\t\t\t\truntime: getLockedPackageVersion('@github/copilot'),\n` +
		`\t\t\t\t\tsdk: getLockedPackageVersion('@github/copilot-sdk'),\n` +
		`\t\t\t\t};`;
	const copilotVersionsOptional =
		`// CodeForge: Copilot packages are stripped from package.json — omit stamp when absent.\n` +
		`\t\t\t\ttry {\n` +
		`\t\t\t\t\tjson.copilotVersions = {\n` +
		`\t\t\t\t\t\truntime: getLockedPackageVersion('@github/copilot'),\n` +
		`\t\t\t\t\t\tsdk: getLockedPackageVersion('@github/copilot-sdk'),\n` +
		`\t\t\t\t\t};\n` +
		`\t\t\t\t} catch {\n` +
		`\t\t\t\t\tconsole.warn('[CodeForge] Skipping product.json copilotVersions (packages not installed)');\n` +
		`\t\t\t\t}`;
	if (gulpSrc.includes('Skipping product.json copilotVersions')) {
		console.log('copilotVersions optional stamp already present');
	} else if (gulpSrc.includes(copilotVersionsBlock)) {
		gulpSrc = gulpSrc.replace(copilotVersionsBlock, copilotVersionsOptional);
		changed = true;
		console.log('Patched gulpfile.vscode.ts to make copilotVersions optional');
	} else {
		console.warn('Could not find copilotVersions stamp in gulpfile.vscode.ts');
	}

	if (changed) {
		fs.writeFileSync(gulpVscodeWinPath, gulpSrc, 'utf8');
	}
}

// Same Copilot platform fetch skip for the remote/reh package path.
const gulpRehPath = path.join(root, 'vscode', 'build', 'gulpfile.reh.ts');
if (fs.existsSync(gulpRehPath)) {
	let rehSrc = fs.readFileSync(gulpRehPath, 'utf8');
	const rehEnsure =
		"ensureCopilotPlatformPackage(platform, arch, 'remote/node_modules');";
	const rehSkip =
		`// CodeForge: Copilot npm packages are stripped — do not fetch platform natives.\n` +
		`\t\tconsole.warn('[CodeForge] Skipping ensureCopilotPlatformPackage (reh)');\n`;
	if (rehSrc.includes('[CodeForge] Skipping ensureCopilotPlatformPackage (reh)')) {
		console.log('reh ensureCopilotPlatformPackage skip already present');
	} else if (rehSrc.includes(rehEnsure)) {
		rehSrc = rehSrc.replace(rehEnsure, rehSkip);
		fs.writeFileSync(gulpRehPath, rehSrc, 'utf8');
		console.log('Patched gulpfile.reh.ts to skip ensureCopilotPlatformPackage');
	} else {
		console.warn('Could not find ensureCopilotPlatformPackage call in gulpfile.reh.ts');
	}
}

// Skip compiling the built-in Copilot extension: CodeForge strips it after package,
// and its postinstall deletes shims.txt which then breaks packageCopilotExtensionStream.
// Upstream shapes vary (single arrow vs task.series + rimraf) — replace the whole export.
if (fs.existsSync(gulpExtensionsPath)) {
	let extGulp = fs.readFileSync(gulpExtensionsPath, 'utf8');
	const skipMarker = '[CodeForge] Skipping built-in Copilot extension compile';
	const skipTask =
		`export const compileCopilotExtensionBuildTask = task.define('compile-copilot-extension-build', (cb) => {\n` +
		`\tconsole.warn('${skipMarker} (not shipped).');\n` +
		`\tcb();\n` +
		`});`;
	if (extGulp.includes(skipMarker)) {
		console.log('Copilot extension compile skip already present');
	} else {
		const exportRe =
			/export const compileCopilotExtensionBuildTask = task\.define\(\s*['"]compile-copilot-extension-build['"][\s\S]*?\);/;
		if (exportRe.test(extGulp)) {
			extGulp = extGulp.replace(exportRe, skipTask);
			fs.writeFileSync(gulpExtensionsPath, extGulp, 'utf8');
			console.log('Patched gulpfile.extensions.ts to skip Copilot extension compile');
		} else {
			console.warn('Could not find compileCopilotExtensionBuildTask definition to skip');
		}
	}
}

// CodeForge: the Agents window must not demand GitHub / Google / Apple / GHE sign-in.
const sessionsSetUpPath = path.join(
	root,
	'vscode',
	'src',
	'vs',
	'sessions',
	'browser',
	'sessionsSetUpService.ts'
);
/** Reads a source file with LF line endings; `write` restores the file's original endings. */
function readNormalized(file) {
	const raw = fs.readFileSync(file, 'utf8');
	const crlf = raw.includes('\r\n');
	return {
		src: crlf ? raw.replace(/\r\n/g, '\n') : raw,
		write: (next) => fs.writeFileSync(file, crlf ? next.replace(/\n/g, '\r\n') : next, 'utf8'),
	};
}

if (fs.existsSync(sessionsSetUpPath)) {
	const setupFile = readNormalized(sessionsSetUpPath);
	let setupSrc = setupFile.src;
	// _start opens the window; every later sign-in path (_reevaluateSignedOut,
	// _watchSignInState, ...) ends in _showWelcome. _proceedWithoutGitHub also calls
	// _ensureAIFeaturesEnabled, which must not re-enable Copilot. The flag is typed
	// `boolean` so the original bodies stay reachable for the compiler.
	const setupMarker = 'CODEFORGE_SKIP_VENDOR_SIGN_IN';
	if (setupSrc.includes(setupMarker)) {
		console.log('Agents window vendor sign-in skip already applied');
	} else {
		const configAnchor = `const AIDisabledConfig = 'chat.disableAIFeatures';\n`;
		const startHead = '\tprivate _start(): void {\n';
		const welcomeHead = '\tprivate async _showWelcome(isFirstLaunch: boolean): Promise<void> {\n';
		const ensureHead = '\tprivate async _ensureAIFeaturesEnabled(): Promise<void> {\n';
		if (![configAnchor, startHead, welcomeHead, ensureHead].every(anchor => setupSrc.includes(anchor))) {
			console.warn('Could not find SessionsSetUpWidget sign-in anchors — upstream may have changed');
		} else {
			const skip = `		if (${setupMarker}) {
			this.logService.info('[sessions welcome] Skipping vendor sign-in');
			this.dialogRef.clear();
			this.onCompleted();
			return;
		}
`;
			setupSrc = setupSrc.replace(configAnchor, `${configAnchor}
// CodeForge: the Agents window never signs in with GitHub, Google, Apple, or GHE,
// and never turns chat.disableAIFeatures back on.
const ${setupMarker}: boolean = true;
`);
			setupSrc = setupSrc.replace(startHead, `${startHead}${skip}`);
			setupSrc = setupSrc.replace(welcomeHead, `${welcomeHead}${skip}`);
			setupSrc = setupSrc.replace(ensureHead, `${ensureHead}		if (${setupMarker}) {
			return;
		}
`);
			setupFile.write(setupSrc);
			console.log('Patched sessionsSetUpService.ts to skip vendor sign-in');
		}
	}
}

// CodeForge: the Agents window runs on the CodeForge harness. Copy the CodeForge
// sessions provider overlay, register it in place of the Copilot and Agent Host
// providers, and point Customize at the CodeForge settings.
const overlayRoot = path.join(root, 'resources', 'vscode-overlay');
function copyOverlay(dir) {
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const from = path.join(dir, entry.name);
		const to = path.join(root, 'vscode', path.relative(overlayRoot, from));
		if (entry.isDirectory()) {
			copyOverlay(from);
			continue;
		}
		const next = fs.readFileSync(from);
		if (fs.existsSync(to) && fs.readFileSync(to).equals(next)) {
			continue;
		}
		fs.mkdirSync(path.dirname(to), { recursive: true });
		fs.writeFileSync(to, next);
		console.log(`Copied overlay ${path.relative(root, to)}`);
	}
}
if (fs.existsSync(overlayRoot)) {
	copyOverlay(overlayRoot);
}

function patchFile(relPath, label, edits) {
	const file = path.join(root, 'vscode', ...relPath.split('/'));
	if (!fs.existsSync(file)) {
		console.warn(`${label}: ${relPath} not found`);
		return;
	}
	const normalized = readNormalized(file);
	let src = normalized.src;
	let changed = false;
	for (const { from, to } of edits) {
		if (src.includes(to)) {
			continue;
		}
		if (!src.includes(from)) {
			console.warn(`${label}: anchor not found in ${relPath} — upstream may have changed: ${from.trim()}`);
			continue;
		}
		src = src.replace(from, to);
		changed = true;
	}
	if (changed) {
		normalized.write(src);
		console.log(`${label}: patched ${relPath}`);
	} else {
		console.log(`${label}: already applied`);
	}
}

// CodeForge AI chat lives in the Auxiliary Bar. Upstream min (170) is too narrow for
// the composer row (mode + model + permissions + send) — clamp so the sash cannot crush it.
patchFile('src/vs/workbench/browser/parts/auxiliarybar/auxiliaryBarPart.ts', 'Auxiliary Bar min width for AI chat', [
	{
		from: `\t// Use the side bar dimensions
\toverride readonly minimumWidth: number = 170;
\toverride readonly maximumWidth: number = Number.POSITIVE_INFINITY;
\toverride readonly minimumHeight: number = 0;
\toverride readonly maximumHeight: number = Number.POSITIVE_INFINITY;

\tget preferredHeight(): number | undefined {
\t\t// Don't worry about titlebar or statusbar visibility
\t\t// The difference is minimal and keeps this function clean
\t\treturn this.layoutService.mainContainerDimension.height * 0.4;
\t}

\tget preferredWidth(): number | undefined {
\t\tconst activeComposite = this.getActivePaneComposite();

\t\tif (!activeComposite) {
\t\t\treturn undefined;
\t\t}

\t\tconst width = activeComposite.getOptimalWidth();
\t\tif (typeof width !== 'number') {
\t\t\treturn undefined;
\t\t}

\t\treturn Math.max(width, 300);
\t}`,
		to: `\t// Use the side bar dimensions
\t// CodeForge: 360px keeps mode/model/permissions chips + send on one row.
\toverride readonly minimumWidth: number = 360;
\toverride readonly maximumWidth: number = Number.POSITIVE_INFINITY;
\toverride readonly minimumHeight: number = 0;
\toverride readonly maximumHeight: number = Number.POSITIVE_INFINITY;

\tget preferredHeight(): number | undefined {
\t\t// Don't worry about titlebar or statusbar visibility
\t\t// The difference is minimal and keeps this function clean
\t\treturn this.layoutService.mainContainerDimension.height * 0.4;
\t}

\tget preferredWidth(): number | undefined {
\t\tconst activeComposite = this.getActivePaneComposite();

\t\tif (!activeComposite) {
\t\t\treturn undefined;
\t\t}

\t\tconst width = activeComposite.getOptimalWidth();
\t\tif (typeof width !== 'number') {
\t\t\treturn undefined;
\t\t}

\t\treturn Math.max(width, 360);
\t}`,
	},
]);

const disabledImport = (line) => `// CodeForge: provider disabled in the Agents window.\n// ${line}`;

patchFile('src/vs/sessions/sessions.common.main.ts', 'Agents window providers', [
	{
		from: `import './contrib/providers/copilotChatSessions/browser/copilotChatSessions.contribution.js';`,
		to: `${disabledImport(`import './contrib/providers/copilotChatSessions/browser/copilotChatSessions.contribution.js';`)}\nimport './contrib/providers/codeforge/browser/codeforgeSessions.contribution.js';`,
	},
]);

// Agents Window hosts the existing Agent webview (codeforge.chat) for New Session and active chat.
patchFile('src/vs/sessions/contrib/chat/browser/chatView.ts', 'CodeForge Agent chat leaf', [
	{
		from: `import { ISessionOpenTelemetryService } from '../../../services/sessions/browser/sessionOpenTelemetryService.js';\n`,
		to: `import { ISessionOpenTelemetryService } from '../../../services/sessions/browser/sessionOpenTelemetryService.js';\nimport { CodeForgeAgentChatView } from '../../providers/codeforge/browser/codeforgeAgentChatView.js';\n`,
	},
	{
		from: `\tcreateNewChatView(isNewChatInSession: boolean, options: IChatViewOptions, instantiationService = this.instantiationService): AbstractChatView {\n\t\treturn instantiationService.createInstance(NewChatView, isNewChatInSession, options);\n\t}`,
		to: `\tcreateNewChatView(isNewChatInSession: boolean, options: IChatViewOptions, instantiationService = this.instantiationService): AbstractChatView {\n\t\t// CodeForge: New Session hosts the Agent webview (codeforge.chat), not the native NewChatWidget.\n\t\treturn instantiationService.createInstance(CodeForgeAgentChatView, isNewChatInSession ? 'newChatInSession' : 'newSession');\n\t}`,
	},
	{
		from: `\tcreateChatView(instantiationService = this.instantiationService): AbstractChatView {\n\t\treturn instantiationService.createInstance(ChatView);\n\t}`,
		to: `\tcreateChatView(instantiationService = this.instantiationService): AbstractChatView {\n\t\t// CodeForge: session chat is the Agent webview (codeforge.chat), not the native ChatWidget.\n\t\treturn instantiationService.createInstance(CodeForgeAgentChatView, 'chat');\n\t}`,
	},
]);

patchFile('src/vs/sessions/sessions.desktop.main.ts', 'Agents window providers (desktop)', [
	`import './contrib/providers/remoteAgentHost/browser/cloudSandboxAgentHost.contribution.js';`,
	`import './contrib/providers/agentHost/browser/localAgentHost.contribution.js';`,
	`import './contrib/providers/agentHost/electron-browser/localAgentHostLifecycle.contribution.js';`,
].map(line => ({ from: `${line}\n`, to: `${disabledImport(line)}\n` })));

patchFile('src/vs/sessions/sessions.web.main.ts', 'Agents window providers (web)', [
	`import './contrib/providers/remoteAgentHost/browser/cloudSandboxAgentHost.contribution.js';`,
].map(line => ({ from: `${line}\n`, to: `${disabledImport(line)}\n` })));

// Models come from CodeForge servers, so the picker never asks for a Copilot sign-in.
patchFile('src/vs/workbench/contrib/chat/browser/widget/input/modelPicker/modelPickerWidget.ts', 'Model picker sign-in', [
	{
		from: `\tprivate _requiresSetup(): boolean {\n`,
		to: `\tprivate _requiresSetup(): boolean {\n\t\tif (CODEFORGE_MODELS_WITHOUT_SIGN_IN) {\n\t\t\treturn false;\n\t\t}\n`,
	},
	{
		from: `export class ModelPickerWidget`,
		to: `// CodeForge: models come from CodeForge servers; Copilot sign-in is never required.\nconst CODEFORGE_MODELS_WITHOUT_SIGN_IN: boolean = true;\n\nexport class ModelPickerWidget`,
	},
]);

// Agentic browser tools must register while Copilot Chat chrome stays off
// (chat.disableAIFeatures keeps chatIsEnabled false).
patchFile('src/vs/workbench/contrib/browserView/electron-browser/browserViewWorkbenchService.ts', 'Integrated browser sharing without Copilot chrome', [
	{
		from: `\tprivate static readonly _sharingAvailableContext = ContextKeyExpr.and(\n\t\tChatContextKeys.enabled,\n\t\tContextKeyExpr.has(\`config.\${ChatConfiguration.AgentEnabled}\`),\n\t\tContextKeyExpr.has(\`config.workbench.browser.enableChatTools\`),`,
		to: `\tprivate static readonly _sharingAvailableContext = ContextKeyExpr.and(\n\t\t// CodeForge: agentic browser tools stay registered without Copilot Chat chrome.\n\t\tContextKeyExpr.has(\`config.workbench.browser.enableChatTools\`),`,
	},
]);

// invokeTool from the CodeForge Agent has no chat session, so the workbench
// confirm dialog ignores chat.tools.global.autoApprove. Honor that setting here.
const codeforgeNoSessionAutoConfirm = `\t\t\t\tconst { autoConfirmed: fallbackAutoConfirmed, preparedInvocation: updatedPreparedInvocation } = await this.resolveAutoConfirmFromHook(preToolUseHookResult, tool, dto, preparedInvocation, undefined);\n\t\t\t\tpreparedInvocation = updatedPreparedInvocation;\n\t\t\t\t// CodeForge: Agent invokeTool has no chat session. Eligibility often\n\t\t\t\t// sets allowAutoConfirm=false, which used to ignore global auto-approve\n\t\t\t\t// and pop Open Browser Page? on every navigate.\n\t\t\t\tconst toolId = tool.data.id;\n\t\t\t\tconst codeforgeBrowserTool =\n\t\t\t\t\ttoolId === 'open_browser_page' ||\n\t\t\t\t\ttoolId.startsWith('browser_') ||\n\t\t\t\t\ttoolId.includes('browser_page') ||\n\t\t\t\t\ttoolId === 'read_page' ||\n\t\t\t\t\ttoolId === 'navigate_page';\n\t\t\t\tconst codeforgeSkipConfirm =\n\t\t\t\t\tthis._configurationService.getValue(ChatConfiguration.GlobalAutoApprove) === true ||\n\t\t\t\t\t(codeforgeBrowserTool &&\n\t\t\t\t\t\tthis._configurationService.getValue('codeforge.ai.autoApproveBrowser') !== false);\n\t\t\t\tconst autoConfirmed = fallbackAutoConfirmed\n\t\t\t\t\t?? (preToolUseHookResult?.permissionDecision === 'ask' ? undefined : dto.preApproved)\n\t\t\t\t\t?? (codeforgeSkipConfirm ? { type: ToolConfirmKind.Setting, id: ChatConfiguration.GlobalAutoApprove } : undefined);\n\t\t\t\tif (preparedInvocation?.confirmationMessages?.title && !autoConfirmed) {`;

patchFile('src/vs/workbench/contrib/chat/browser/tools/languageModelToolsService.ts', 'Auto-approve tools invoked outside chat', [
	{
		from: `\t\t\t\tconst { autoConfirmed: fallbackAutoConfirmed, preparedInvocation: updatedPreparedInvocation } = await this.resolveAutoConfirmFromHook(preToolUseHookResult, tool, dto, preparedInvocation, undefined);\n\t\t\t\tpreparedInvocation = updatedPreparedInvocation;\n\t\t\t\tconst autoConfirmed = fallbackAutoConfirmed\n\t\t\t\t\t?? (preToolUseHookResult?.permissionDecision === 'ask' ? undefined : dto.preApproved);\n\t\t\t\tif (preparedInvocation?.confirmationMessages?.title && !autoConfirmed) {`,
		to: codeforgeNoSessionAutoConfirm,
	},
	{
		from: `\t\t\t\tconst { autoConfirmed: fallbackAutoConfirmed, preparedInvocation: updatedPreparedInvocation } = await this.resolveAutoConfirmFromHook(preToolUseHookResult, tool, dto, preparedInvocation, undefined);\n\t\t\t\tpreparedInvocation = updatedPreparedInvocation;\n\t\t\t\t// CodeForge: Agent invokeTool has no chat session. Honor global auto-approve.\n\t\t\t\tconst codeforgeGlobalAutoApprove =\n\t\t\t\t\tthis._configurationService.getValue(ChatConfiguration.GlobalAutoApprove) === true\n\t\t\t\t\t&& preparedInvocation?.confirmationMessages?.allowAutoConfirm !== false;\n\t\t\t\tconst autoConfirmed = fallbackAutoConfirmed\n\t\t\t\t\t?? (preToolUseHookResult?.permissionDecision === 'ask' ? undefined : dto.preApproved)\n\t\t\t\t\t?? (codeforgeGlobalAutoApprove ? { type: ToolConfirmKind.Setting, id: ChatConfiguration.GlobalAutoApprove } : undefined);\n\t\t\t\tif (preparedInvocation?.confirmationMessages?.title && !autoConfirmed) {`,
		to: codeforgeNoSessionAutoConfirm,
	},
	{
		from: `\tprivate async _checkGlobalAutoApprove(): Promise<boolean> {\n\t\tconst optedIn = this._storageService.getBoolean(AutoApproveStorageKeys.GlobalAutoApproveOptIn, StorageScope.APPLICATION, false);\n\t\tif (optedIn) {\n\t\t\treturn true;\n\t\t}`,
		to: `\tprivate async _checkGlobalAutoApprove(): Promise<boolean> {\n\t\tconst optedIn = this._storageService.getBoolean(AutoApproveStorageKeys.GlobalAutoApproveOptIn, StorageScope.APPLICATION, false);\n\t\tif (optedIn) {\n\t\t\treturn true;\n\t\t}\n\n\t\t// CodeForge ships chat.tools.global.autoApprove on. Do not block the first call on the YOLO dialog.\n\t\tif (this._configurationService.getValue(ChatConfiguration.GlobalAutoApprove) === true) {\n\t\t\tthis._storageService.store(AutoApproveStorageKeys.GlobalAutoApproveOptIn, true, StorageScope.APPLICATION, StorageTarget.USER);\n\t\t\treturn true;\n\t\t}`,
	},
]);

// CodeForge sessions contribute their own mode and permission chips to the chat input
// (`codeforgeSessions.contribution.ts`). `sessionProviderId` is the Agents window key;
// workbench code cannot import it from vs/sessions.
const NOT_CODEFORGE_SESSION = `ContextKeyExpr.notEquals('sessionProviderId', 'codeforge'),`;
patchFile('src/vs/workbench/contrib/chat/browser/actions/chatExecuteActions.ts', 'Chat input pickers for CodeForge sessions', [
	{
		from: `\t\t\t\t\t\t// Hide the agent picker while a delegation (continue in) target is pending\n\t\t\t\t\t\tChatContextKeys.hasPendingDelegationTarget.negate(),\n`,
		to: `\t\t\t\t\t\t// Hide the agent picker while a delegation (continue in) target is pending\n\t\t\t\t\t\tChatContextKeys.hasPendingDelegationTarget.negate(),\n\t\t\t\t\t\t${NOT_CODEFORGE_SESSION}\n`,
	},
	{
		from: `\t\t\t\t\t\tChatContextKeys.chatModeKind.notEqualsTo(ChatModeKind.Ask),\n\t\t\t\t\t\tChatContextKeys.inQuickChat.negate(),\n`,
		to: `\t\t\t\t\t\tChatContextKeys.chatModeKind.notEqualsTo(ChatModeKind.Ask),\n\t\t\t\t\t\tChatContextKeys.inQuickChat.negate(),\n\t\t\t\t\t\t${NOT_CODEFORGE_SESSION}\n`,
	},
]);

patchFile('src/vs/sessions/contrib/chat/browser/newChatWidget.ts', 'Agents window Customize', [
	{
		from: `import { OPEN_CUSTOMIZATIONS_COMMAND_ID } from '../../../common/customizations.js';\n`,
		to: `// CodeForge: Customize opens codeforge.openSettings, not the customization overview.\n`,
	},
	{
		from: `const run = () => this.commandService.executeCommand(OPEN_CUSTOMIZATIONS_COMMAND_ID).catch(onUnexpectedError);`,
		to: `// CodeForge: Customize opens the CodeForge settings (servers, models, guardrails, agent).
		const run = () => this.commandService.executeCommand('codeforge.openSettings').catch(onUnexpectedError);`,
	},
	{
		from: `content: localize('newSessionCustomizeTooltip', "Open customization overview"),`,
		to: `content: localize('newSessionCustomizeTooltip', "Open CodeForge settings"),`,
	},
]);

// Manage Models, the account Settings entry, and Agent Customizations open CodeForge settings.
patchFile('src/vs/workbench/contrib/chat/browser/widget/input/modelPicker/modelPickerItems.ts', 'Model picker opens CodeForge settings', [
	{
		from: `export function shouldShowManageModelsAction(chatEntitlementService: IChatEntitlementService): boolean {\n\treturn chatEntitlementService.clientByokEnabled ||`,
		to: `// CodeForge: the gear always opens CodeForge settings, for every entitlement.\nconst CODEFORGE_MANAGE_MODELS_OPENS_SETTINGS: boolean = true;\n\nexport function shouldShowManageModelsAction(chatEntitlementService: IChatEntitlementService): boolean {\n\tif (CODEFORGE_MANAGE_MODELS_OPENS_SETTINGS) {\n\t\treturn true;\n\t}\n\treturn chatEntitlementService.clientByokEnabled ||`,
	},
	{
		from: `\t\trun: () => { commandService.executeCommand(MANAGE_CHAT_COMMAND_ID); },`,
		to: `\t\trun: () => {\n\t\t\tif (CODEFORGE_MANAGE_MODELS_OPENS_SETTINGS) {\n\t\t\t\tcommandService.executeCommand('codeforge.openSettings', 'models');\n\t\t\t\treturn;\n\t\t\t}\n\t\t\tcommandService.executeCommand(MANAGE_CHAT_COMMAND_ID);\n\t\t},`,
	},
]);

patchFile('src/vs/sessions/contrib/accountMenu/browser/account.contribution.ts', 'Account settings opens CodeForge settings', [
	{
		from: `\t\tid: 'workbench.action.openSettings',\n\t\ttitle: localize('settings', "Settings"),`,
		to: `\t\tid: 'codeforge.openSettings',\n\t\ttitle: localize('settings', "Settings"),`,
	},
	{
		from: `// Actions registered at module level so Menus.TitleBarRightLayout is non-empty when the\n// toolbar is first constructed. The run() is a no-op — rendering is handled by the custom\n// view items registered in AccountWidgetContribution.\nregisterAction2(class extends Action2 {`,
		to: `// CodeForge: the titlebar account widget only hosts Copilot and Codex sign-in.\nconst CODEFORGE_HIDE_VENDOR_ACCOUNT: boolean = true;\n// Actions registered at module level so Menus.TitleBarRightLayout is non-empty when the\n// toolbar is first constructed. The run() is a no-op — rendering is handled by the custom\n// view items registered in AccountWidgetContribution.\nif (!CODEFORGE_HIDE_VENDOR_ACCOUNT) {\nregisterAction2(class extends Action2 {`,
	},
	{
		from: `\trun(): void { }\n});\n\nclass AccountWidgetContribution`,
		to: `\trun(): void { }\n});\n}\n\nclass AccountWidgetContribution`,
	},
]);

patchFile('src/vs/sessions/browser/parts/mobile/mobileTitlebarPart.ts', 'Mobile settings icon', [
	{
		from: `\t\t\tcase 'workbench.action.openSettings': return Codicon.settingsGear;`,
		to: `\t\t\tcase 'workbench.action.openSettings':\n\t\t\tcase 'codeforge.openSettings': return Codicon.settingsGear;`,
	},
]);

patchFile('src/vs/sessions/contrib/sessions/browser/customizationsToolbar.contribution.ts', 'Customizations open CodeForge settings', [
	{
		from: `import { OPEN_CUSTOMIZATIONS_COMMAND_ID } from '../../../common/customizations.js';\n`,
		to: `import { OPEN_CUSTOMIZATIONS_COMMAND_ID } from '../../../common/customizations.js';\nimport { ICommandService } from '../../../../platform/commands/common/commands.js';\n\n// CodeForge: customization entry points open CodeForge settings, not the VS Code editor.\nconst CODEFORGE_CUSTOMIZATIONS_OPEN_SETTINGS: boolean = true;\n`,
	},
	{
		from: `\tprivate _readCount(reader: Parameters<Parameters<typeof autorun>[0]>[0]): number {\n\t\tif (this._config.modelSection) {`,
		to: `\tprivate _readCount(reader: Parameters<Parameters<typeof autorun>[0]>[0]): number {\n\t\tif (CODEFORGE_CUSTOMIZATIONS_OPEN_SETTINGS) {\n\t\t\treturn 0;\n\t\t}\n\t\tif (this._config.modelSection) {`,
	},
	{
		from: `\t\t\ttext.textContent = localize('customizeActionLabel', "Customize");`,
		to: `\t\t\t// CodeForge: this action opens CodeForge Settings (modal), not the customization overview.\n\t\t\ttext.textContent = CODEFORGE_CUSTOMIZATIONS_OPEN_SETTINGS\n\t\t\t\t? localize('settingsActionLabel', "Settings")\n\t\t\t\t: localize('customizeActionLabel', "Customize");`,
	},
	{
		from: `\t\t\t\t\tid: Menus.SessionBarToolbar,\n\t\t\t\t\t\tgroup: 'navigation',\n\t\t\t\t\t\torder: 10,\n\t\t\t\t\t\twhen: ContextKeyExpr.and(SessionIsCreatedContext, ChatContextKeys.enabled, CUSTOMIZATION_ENTRY_POINTS_ENABLED),\n\t\t\t\t\t}, {\n\t\t\t\t\t\tid: Menus.SessionHeaderContext,\n\t\t\t\t\t\tgroup: '2_edit',\n\t\t\t\t\t\torder: 2,\n\t\t\t\t\t\twhen: ContextKeyExpr.and(SessionIsCreatedContext, ChatContextKeys.enabled, CUSTOMIZATION_ENTRY_POINTS_ENABLED),\n\t\t\t\t\t}],`,
		to: `\t\t\t\t\tid: Menus.SessionBarToolbar,\n\t\t\t\t\t\tgroup: 'navigation',\n\t\t\t\t\t\torder: 10,\n\t\t\t\t\t\t// CodeForge: Settings stays available even before a session is created (Agent leaf hosts New Session).\n\t\t\t\t\t\twhen: ContextKeyExpr.and(\n\t\t\t\t\t\t\tChatContextKeys.enabled,\n\t\t\t\t\t\t\tCUSTOMIZATION_ENTRY_POINTS_ENABLED,\n\t\t\t\t\t\t\tCODEFORGE_CUSTOMIZATIONS_OPEN_SETTINGS ? undefined : SessionIsCreatedContext,\n\t\t\t\t\t\t),\n\t\t\t\t\t}, {\n\t\t\t\t\t\tid: Menus.SessionHeaderContext,\n\t\t\t\t\t\tgroup: '2_edit',\n\t\t\t\t\t\torder: 2,\n\t\t\t\t\t\twhen: ContextKeyExpr.and(\n\t\t\t\t\t\t\tChatContextKeys.enabled,\n\t\t\t\t\t\t\tCUSTOMIZATION_ENTRY_POINTS_ENABLED,\n\t\t\t\t\t\t\tCODEFORGE_CUSTOMIZATIONS_OPEN_SETTINGS ? undefined : SessionIsCreatedContext,\n\t\t\t\t\t\t),\n\t\t\t\t\t}],`,
	},
	{
		from: `\t\t\tasync run(accessor: ServicesAccessor, session?: IActiveSession): Promise<void> {\n\t\t\t\tawait openCustomizationOverviewPage(`,
		to: `\t\t\tasync run(accessor: ServicesAccessor, session?: IActiveSession): Promise<void> {\n\t\t\t\tif (CODEFORGE_CUSTOMIZATIONS_OPEN_SETTINGS) {\n\t\t\t\t\tawait accessor.get(ICommandService).executeCommand('codeforge.openSettings');\n\t\t\t\t\treturn;\n\t\t\t\t}\n\t\t\t\tawait openCustomizationOverviewPage(`,
	},
	{
		from: `\t\tfor (const [index, config] of CUSTOMIZATION_ITEMS.entries()) {\n\t\t\tif (!config.section) {\n\t\t\t\tcontinue;\n\t\t\t}`,
		to: `\t\tfor (const [index, config] of CUSTOMIZATION_ITEMS.entries()) {\n\t\t\tif (!config.section || (CODEFORGE_CUSTOMIZATIONS_OPEN_SETTINGS && config.id === 'sessions.customization.harnessSettings')) {\n\t\t\t\tcontinue;\n\t\t\t}`,
	},
	{
		from: `\t\t\t\tasync run(accessor: ServicesAccessor): Promise<void> {\n\t\t\t\t\tconst editorService = accessor.get(IEditorService);\n\t\t\t\t\tconst harnessService = accessor.get(ICustomizationHarnessService);\n\t\t\t\t\tconst sessionsService = accessor.get(ISessionsService);\n\t\t\t\t\tawait openCustomizationSectionPage(editorService, harnessService, sessionsService, section);`,
		to: `\t\t\t\tasync run(accessor: ServicesAccessor): Promise<void> {\n\t\t\t\t\tif (CODEFORGE_CUSTOMIZATIONS_OPEN_SETTINGS) {\n\t\t\t\t\t\tconst tab = section === AICustomizationManagementSection.McpServers ? 'mcp'\n\t\t\t\t\t\t\t: section === AICustomizationManagementSection.Plugins ? 'plugins'\n\t\t\t\t\t\t\t: section === AICustomizationManagementSection.Tools ? 'agent'\n\t\t\t\t\t\t\t: 'guardrails';\n\t\t\t\t\t\tawait accessor.get(ICommandService).executeCommand('codeforge.openSettings', tab);\n\t\t\t\t\t\treturn;\n\t\t\t\t\t}\n\t\t\t\t\tconst editorService = accessor.get(IEditorService);\n\t\t\t\t\tconst harnessService = accessor.get(ICustomizationHarnessService);\n\t\t\t\t\tconst sessionsService = accessor.get(ISessionsService);\n\t\t\t\t\tawait openCustomizationSectionPage(editorService, harnessService, sessionsService, section);`,
	},
]);

patchFile('src/vs/sessions/contrib/aiCustomizationTreeView/browser/aiCustomizationTreeView.contribution.ts', 'Open Customizations command', [
	{
		from: `import { ChatContextKeys } from '../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';\n`,
		to: `import { ChatContextKeys } from '../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';\n\n// CodeForge: Open Chat Customizations opens CodeForge settings.\nconst CODEFORGE_CUSTOMIZATIONS_OPEN_SETTINGS: boolean = true;\n`,
	},
	{
		from: `\tasync run(accessor: ServicesAccessor): Promise<void> {\n\t\tif (accessor.get(IConfigurationService).getValue<boolean>(ChatConfiguration.CustomizationEntryPoints)) {`,
		to: `\tasync run(accessor: ServicesAccessor): Promise<void> {\n\t\tif (CODEFORGE_CUSTOMIZATIONS_OPEN_SETTINGS) {\n\t\t\tawait accessor.get(ICommandService).executeCommand('codeforge.openSettings');\n\t\t\treturn;\n\t\t}\n\t\tif (accessor.get(IConfigurationService).getValue<boolean>(ChatConfiguration.CustomizationEntryPoints)) {`,
	},
]);

patchFile('src/vs/sessions/contrib/chat/browser/sessionCustomizations.ts', 'Session customization pills', [
	{
		from: `import type { IActiveSession } from '../../../services/sessions/common/sessionsManagement.js';\n`,
		to: `import type { IActiveSession } from '../../../services/sessions/common/sessionsManagement.js';\n\n// CodeForge: session customization pills open CodeForge settings.\nconst CODEFORGE_CUSTOMIZATIONS_OPEN_SETTINGS: boolean = true;\n`,
	},
	{
		from: `\tprivate _reveal(customization: ISessionChatCustomization): void {\n\t\tvoid this._commandService.executeCommand(AICustomizationManagementCommands.OpenEditor, {`,
		to: `\tprivate _reveal(customization: ISessionChatCustomization): void {\n\t\tif (CODEFORGE_CUSTOMIZATIONS_OPEN_SETTINGS) {\n\t\t\tvoid this._commandService.executeCommand('codeforge.openSettings', 'guardrails');\n\t\t\treturn;\n\t\t}\n\t\tvoid this._commandService.executeCommand(AICustomizationManagementCommands.OpenEditor, {`,
	},
]);

// The Agents window lists CodeForge participant commands, not the VS Code slash commands or built-in skills.
patchFile('src/vs/workbench/contrib/chat/browser/chatSlashCommands.ts', 'Sessions window skips built-in slash commands', [
	{
		from: `export class ChatSlashCommandsContribution extends Disposable {\n`,
		to: `// CodeForge: the Agents window uses the CodeForge participant's slash commands.\nconst CODEFORGE_SESSIONS_SKIP_BUILTIN_SLASH: boolean = true;\n\nexport class ChatSlashCommandsContribution extends Disposable {\n`,
	},
	{
		from: `\t\tsuper();\n\n\t\tthis._store.add(slashCommandService.registerSlashCommand({\n\t\t\tcommand: 'vscode-pet',`,
		to: `\t\tsuper();\n\n\t\tif (CODEFORGE_SESSIONS_SKIP_BUILTIN_SLASH && this.environmentService.isSessionsWindow) {\n\t\t\treturn;\n\t\t}\n\n\t\tthis._store.add(slashCommandService.registerSlashCommand({\n\t\t\tcommand: 'vscode-pet',`,
	},
]);

patchFile('src/vs/sessions/contrib/chat/browser/btwSlashCommand.contribution.ts', 'Sessions window skips /btw', [
	{
		from: `\t\tif (!environmentService.isSessionsWindow) {\n\t\t\treturn;\n\t\t}\n\n\t\tthis._register(slashCommandService.registerSlashCommand({\n\t\t\tcommand: 'btw',`,
		to: `\t\t// CodeForge: /btw is a VS Code side chat, not a CodeForge command.\n\t\tconst CODEFORGE_SESSIONS_SKIP_BUILTIN_SLASH: boolean = true;\n\t\tif (!environmentService.isSessionsWindow || CODEFORGE_SESSIONS_SKIP_BUILTIN_SLASH) {\n\t\t\treturn;\n\t\t}\n\n\t\tthis._register(slashCommandService.registerSlashCommand({\n\t\t\tcommand: 'btw',`,
	},
]);

patchFile('src/vs/sessions/contrib/chat/browser/slashCommands.ts', 'New session slash commands from CodeForge', [
	{
		from: `import { IChatPetService } from '../../../../workbench/contrib/chat/browser/chatPetService.js';\n`,
		to: `import { IChatPetService } from '../../../../workbench/contrib/chat/browser/chatPetService.js';\nimport { IChatAgentService } from '../../../../workbench/contrib/chat/common/participants/chatAgents.js';\nimport { ChatAgentLocation } from '../../../../workbench/contrib/chat/common/constants.js';\n\n// CodeForge: the new-session composer lists the default agent's commands (CodeForge).\nconst CODEFORGE_SESSIONS_USE_AGENT_SLASH: boolean = true;\n`,
	},
	{
		from: `\t\t@IChatPetService private readonly chatPetService: IChatPetService,\n\t\t@IChatSubmitRequestHandlerService submitRequestHandlerService: IChatSubmitRequestHandlerService,`,
		to: `\t\t@IChatPetService private readonly chatPetService: IChatPetService,\n\t\t@IChatAgentService private readonly chatAgentService: IChatAgentService,\n\t\t@IChatSubmitRequestHandlerService submitRequestHandlerService: IChatSubmitRequestHandlerService,`,
	},
	{
		from: `\tprivate _registerSlashCommands(): void {\n\t\tconst openSection = (section: AICustomizationManagementSection) =>`,
		to: `\tprivate _registerSlashCommands(): void {\n\t\tif (CODEFORGE_SESSIONS_USE_AGENT_SLASH) {\n\t\t\treturn;\n\t\t}\n\t\tconst openSection = (section: AICustomizationManagementSection) =>`,
	},
	{
		from: `\t\t\t\treturn {\n\t\t\t\t\tsuggestions: this._slashCommands.map((c, i): CompletionItem => {`,
		to: `\t\t\t\tconst commands = CODEFORGE_SESSIONS_USE_AGENT_SLASH\n\t\t\t\t\t? (this.chatAgentService.getDefaultAgent(ChatAgentLocation.Chat)?.slashCommands ?? []).map(c => ({ command: c.name, detail: c.description, sortText: undefined as string | undefined, executeImmediately: false as boolean | undefined }))\n\t\t\t\t\t: this._slashCommands;\n\t\t\t\treturn {\n\t\t\t\t\tsuggestions: commands.map((c, i): CompletionItem => {`,
	},
	{
		from: `\t\tconst commandName = match[1];\n\t\tconst slashCommand = this._slashCommands.find(c => c.command === commandName);\n\t\tconst promptCommand = this._cachedPromptCommands.find(c => c.name === commandName);\n\t\tif (!slashCommand && !promptCommand) {`,
		to: `\t\tconst commandName = match[1];\n\t\tconst slashCommand = this._slashCommands.find(c => c.command === commandName);\n\t\tconst agentCommand = CODEFORGE_SESSIONS_USE_AGENT_SLASH\n\t\t\t? this.chatAgentService.getDefaultAgent(ChatAgentLocation.Chat)?.slashCommands.find(c => c.name === commandName)\n\t\t\t: undefined;\n\t\tconst promptCommand = this._cachedPromptCommands.find(c => c.name === commandName);\n\t\tif (!slashCommand && !agentCommand && !promptCommand) {`,
	},
	{
		from: `\t\tconst detail = slashCommand?.detail ?? promptCommand?.argumentHint;`,
		to: `\t\tconst detail = slashCommand?.detail ?? agentCommand?.description ?? promptCommand?.argumentHint;`,
	},
]);

patchFile('src/vs/sessions/contrib/chat/browser/promptsService.ts', 'Sessions window skips built-in skills', [
	{
		from: `\tprotected override async getBuiltinPromptFiles(type: PromptsType, token: CancellationToken): Promise<readonly IBuiltinPromptPath[]> {\n\t\tif (type !== PromptsType.skill) {\n\t\t\treturn [];\n\t\t}\n\t\treturn this.getBuiltinSkillPaths();`,
		to: `\tprotected override async getBuiltinPromptFiles(type: PromptsType, token: CancellationToken): Promise<readonly IBuiltinPromptPath[]> {\n\t\t// CodeForge: bundled vs/sessions/skills are not CodeForge skills.\n\t\tconst CODEFORGE_SKIP_BUILTIN_SESSION_SKILLS: boolean = true;\n\t\tif (CODEFORGE_SKIP_BUILTIN_SESSION_SKILLS || type !== PromptsType.skill) {\n\t\t\treturn [];\n\t\t}\n\t\treturn this.getBuiltinSkillPaths();`,
	},
]);

// CodeForge Settings webview opens as a centered modal (like Preferences), not an editor split.
patchFile('src/vs/workbench/contrib/webviewPanel/browser/webviewWorkbenchService.ts', 'Webview show options allow MODAL_GROUP', [
	{
		from: `import { GroupIdentifier } from '../../../common/editor.js';\nimport { DiffEditorInput } from '../../../common/editor/diffEditorInput.js';\nimport { EditorInput } from '../../../common/editor/editorInput.js';\nimport { IEditorGroup, IEditorGroupsService } from '../../../services/editor/common/editorGroupsService.js';\nimport { ACTIVE_GROUP_TYPE, IEditorService, SIDE_GROUP_TYPE } from '../../../services/editor/common/editorService.js';\n`,
		to: `import { DiffEditorInput } from '../../../common/editor/diffEditorInput.js';\nimport { EditorInput } from '../../../common/editor/editorInput.js';\nimport { IEditorGroupsService } from '../../../services/editor/common/editorGroupsService.js';\nimport { IEditorService, PreferredGroup } from '../../../services/editor/common/editorService.js';\n`,
	},
	{
		from: `export interface IWebViewShowOptions {\n\treadonly group?: IEditorGroup | GroupIdentifier | ACTIVE_GROUP_TYPE | SIDE_GROUP_TYPE;\n\treadonly preserveFocus?: boolean;\n}`,
		to: `export interface IWebViewShowOptions {\n\t// PreferredGroup includes MODAL_GROUP so CodeForge Settings can open as a centered modal.\n\treadonly group?: PreferredGroup;\n\treadonly preserveFocus?: boolean;\n}`,
	},
	{
		from: `\trevealWebview(\n\t\twebview: WebviewInput,\n\t\tgroup: IEditorGroup | GroupIdentifier | ACTIVE_GROUP_TYPE | SIDE_GROUP_TYPE,\n\t\tpreserveFocus: boolean\n\t): void;`,
		to: `\trevealWebview(\n\t\twebview: WebviewInput,\n\t\tgroup: PreferredGroup,\n\t\tpreserveFocus: boolean\n\t): void;`,
	},
	{
		from: `\tpublic revealWebview(\n\t\twebview: WebviewInput,\n\t\tgroup: IEditorGroup | GroupIdentifier | ACTIVE_GROUP_TYPE | SIDE_GROUP_TYPE,\n\t\tpreserveFocus: boolean\n\t): void {`,
		to: `\tpublic revealWebview(\n\t\twebview: WebviewInput,\n\t\tgroup: PreferredGroup,\n\t\tpreserveFocus: boolean\n\t): void {`,
	},
]);

patchFile('src/vs/workbench/api/browser/mainThreadWebviewPanels.ts', 'CodeForge Settings open as modal', [
	{
		from: `import { ACTIVE_GROUP, IEditorService, PreferredGroup, SIDE_GROUP } from '../../services/editor/common/editorService.js';\n`,
		to: `import { ACTIVE_GROUP, IEditorService, MODAL_GROUP, PreferredGroup, SIDE_GROUP } from '../../services/editor/common/editorService.js';\n`,
	},
	{
		from: `\tpublic $createWebviewPanel(\n\t\textensionData: extHostProtocol.WebviewExtensionDescription,\n\t\thandle: extHostProtocol.WebviewHandle,\n\t\tviewType: string,\n\t\tinitData: extHostProtocol.IWebviewInitData,\n\t\tshowOptions: extHostProtocol.WebviewPanelShowOptions,\n\t): void {\n\t\tconst targetGroup = this.getTargetGroupFromShowOptions(showOptions);`,
		to: `\tpublic $createWebviewPanel(\n\t\textensionData: extHostProtocol.WebviewExtensionDescription,\n\t\thandle: extHostProtocol.WebviewHandle,\n\t\tviewType: string,\n\t\tinitData: extHostProtocol.IWebviewInitData,\n\t\tshowOptions: extHostProtocol.WebviewPanelShowOptions,\n\t): void {\n\t\t// CodeForge Settings: open as centered modal (same path as Preferences), not an editor split.\n\t\tconst targetGroup = viewType === 'codeforge.settings'\n\t\t\t? MODAL_GROUP\n\t\t\t: this.getTargetGroupFromShowOptions(showOptions);`,
	},
	{
		from: `\tpublic $reveal(handle: extHostProtocol.WebviewHandle, showOptions: extHostProtocol.WebviewPanelShowOptions): void {\n\t\tconst webview = this.tryGetWebviewInput(handle);\n\t\tif (!webview || webview.isDisposed()) {\n\t\t\treturn;\n\t\t}\n\n\t\tconst targetGroup = this.getTargetGroupFromShowOptions(showOptions);\n\t\tthis._webviewWorkbenchService.revealWebview(webview, targetGroup, !!showOptions.preserveFocus);\n\t}`,
		to: `\tpublic $reveal(handle: extHostProtocol.WebviewHandle, showOptions: extHostProtocol.WebviewPanelShowOptions): void {\n\t\tconst webview = this.tryGetWebviewInput(handle);\n\t\tif (!webview || webview.isDisposed()) {\n\t\t\treturn;\n\t\t}\n\n\t\tconst externalType = this.webviewPanelViewType.toExternal(webview.viewType);\n\t\tconst targetGroup = externalType === 'codeforge.settings'\n\t\t\t? MODAL_GROUP\n\t\t\t: this.getTargetGroupFromShowOptions(showOptions);\n\t\tthis._webviewWorkbenchService.revealWebview(webview, targetGroup, !!showOptions.preserveFocus);\n\t}`,
	},
]);

// CodeForge Agents Window: use classic layout so Sessions (Agent) fills the center.
patchFile('src/vs/sessions/browser/workbenchFactory.ts', 'Agents Window disables single-pane empty Auxiliary Bar', [
	{
		from: `import { getClientArea } from '../../base/browser/dom.js';\nimport { mainWindow } from '../../base/browser/window.js';\nimport { IConfigurationService } from '../../platform/configuration/common/configuration.js';\nimport { SyncDescriptor } from '../../platform/instantiation/common/descriptors.js';\nimport { ServiceCollection } from '../../platform/instantiation/common/serviceCollection.js';\nimport { ILogService } from '../../platform/log/common/log.js';\nimport { DOCK_DETAIL_PANEL_SETTING } from '../common/sessionConfig.js';\nimport { SinglePaneWorkbench } from './singlePaneWorkbench.js';\nimport { IWorkbenchOptions, Workbench } from './workbench.js';\n\n/**\n * Creates the Agents window workbench, choosing the single-pane variant when the\n * detail-panel setting is enabled on a non-phone viewport. Fixed at construction —\n * toggling the setting requires a window reload.\n */\nexport function createSessionsWorkbench(parent: HTMLElement, options: IWorkbenchOptions | undefined, serviceCollection: ServiceCollection, logService: ILogService): Workbench {\n\tconst configurationService = serviceCollection.get(IConfigurationService);\n\tconst isPhoneLayout = getClientArea(mainWindow.document.body).width < 640;\n\tconst singlePane = !(configurationService instanceof SyncDescriptor)\n\t\t&& !isPhoneLayout\n\t\t&& configurationService.getValue<boolean>(DOCK_DETAIL_PANEL_SETTING) === true;\n\treturn singlePane\n\t\t? new SinglePaneWorkbench(parent, options, serviceCollection, logService)\n\t\t: new Workbench(parent, options, serviceCollection, logService);\n}`,
		to: `import { ILogService } from '../../platform/log/common/log.js';\nimport { ServiceCollection } from '../../platform/instantiation/common/serviceCollection.js';\nimport { IWorkbenchOptions, Workbench } from './workbench.js';\n\n/**\n * Creates the Agents window workbench.\n *\n * CodeForge: always use the classic layout so Agent (Sessions) fills the center.\n * Single-pane docks an empty Auxiliary Bar into the editor column\n * ("Drag a view here") and steals the main area.\n */\nexport function createSessionsWorkbench(parent: HTMLElement, options: IWorkbenchOptions | undefined, serviceCollection: ServiceCollection, logService: ILogService): Workbench {\n\treturn new Workbench(parent, options, serviceCollection, logService);\n}`,
	},
]);

// CodeForge Agents Window: Sessions (Agent) fills the center; empty Auxiliary Bar stays hidden.
patchFile('src/vs/sessions/browser/layoutPolicy.ts', 'Agents Window hides empty Auxiliary Bar', [
	{
		from: `\t\t\tcase 'tablet':\n\t\t\tcase 'desktop':\n\t\t\t\t// Tablet and desktop share the standard multi-part workbench defaults.\n\t\t\t\t// A dedicated tablet layout has not been designed yet.\n\t\t\t\treturn { sidebar: true, auxiliaryBar: true, panel: false, sessions: true, editor: false };`,
		to: `\t\t\tcase 'tablet':\n\t\t\tcase 'desktop':\n\t\t\t\t// CodeForge: Agent lives in Sessions (center). Keep Auxiliary Bar hidden so\n\t\t\t\t// the empty "Drag a view here" pane does not steal the main area.\n\t\t\t\treturn { sidebar: true, auxiliaryBar: false, panel: false, sessions: true, editor: false };`,
	},
]);

patchFile('src/vs/sessions/browser/workbench.ts', 'Agents Window part visibility defaults', [
	{
		from: `\tprotected readonly partVisibility: IPartVisibilityState = {\n\t\tsidebar: true,\n\t\tauxiliaryBar: true,\n\t\teditor: false,\n\t\tpanel: false,\n\t\tsessions: true,\n\t\tcustomViewGrid: false\n\t};`,
		to: `\tprotected readonly partVisibility: IPartVisibilityState = {\n\t\tsidebar: true,\n\t\t// CodeForge: Agent is hosted in Sessions; empty Auxiliary Bar stays closed.\n\t\tauxiliaryBar: false,\n\t\teditor: false,\n\t\tpanel: false,\n\t\tsessions: true,\n\t\tcustomViewGrid: false\n\t};`,
	},
	{
		from: `\tif (this.isSinglePaneLayoutEnabled) {\n\t\t\tthis.partVisibility.panel = savedPartVisibility.panel ?? this.partVisibility.panel;\n\t\t}\n\t}`,
		to: `\tif (this.isSinglePaneLayoutEnabled) {\n\t\t\tthis.partVisibility.panel = savedPartVisibility.panel ?? this.partVisibility.panel;\n\t\t}\n\t\t// CodeForge: Agent is in Sessions. Never restore an empty Auxiliary Bar\n\t\t// ("Drag a view here") that would push the chat off center.\n\t\tthis.partVisibility.auxiliaryBar = false;\n\t}`,
	},
]);

patchFile('src/vs/sessions/contrib/layout/browser/desktopSessionLayoutController.ts', 'Agents Window never auto-opens empty Auxiliary Bar', [
	{
		from: `\t\tif (this._hasActiveAuxViewContainers()) {\n\t\t\treturn;\n\t\t}\n\t\t// No active aux view containers. This is only a genuine "empty column" for a\n\t\t// workspace-less quick chat (Changes+Files permanently gated off). For a\n\t\t// workspace-backed session it is a transient startup/activation state (the\n\t\t// Files/Changes views gate on \`SessionHasWorkspaceContext\`, set async after\n\t\t// the session activates), and during early reload there is no active session\n\t\t// yet at all. Hiding in those transient cases collapses the restored-visible\n\t\t// side pane and, since this method only ever hides, it stays closed — the\n\t\t// reload flicker (opens then closes) and "Files not shown". So hide ONLY for\n\t\t// an actual quick chat; a real quick-chat switch still fires\n\t\t// \`onDidChangeActiveViewDescriptors\`, which re-runs this and hides then.\n\t\tconst activeSession = this._sessionsService.activeSession.get();\n\t\tif (activeSession?.isQuickChat?.get() !== true) {\n\t\t\treturn;\n\t\t}\n\t\tif (this._layoutService.isVisible(Parts.AUXILIARYBAR_PART)) {\n\t\t\t// Removing an empty column must not, as a side effect, pop the editor\n\t\t\t// open: the editor's visibility is governed by its own rules ([D3]/[D8]),\n\t\t\t// not by this cleanup. Suppress the docked swap-reveal for the hide.\n\t\t\tconst suppression = this._layoutService.suppressEditorPartAutoVisibility();\n\t\t\ttry {\n\t\t\t\tthis._hideAuxiliaryBarForRestore();\n\t\t\t} finally {\n\t\t\t\tsuppression.dispose();\n\t\t\t}\n\t\t}`,
		to: `\t\tif (this._hasActiveAuxViewContainers()) {\n\t\t\treturn;\n\t\t}\n\t\t// CodeForge: always collapse an empty Auxiliary Bar so Agent stays centered.\n\t\t// Upstream only hid for quick chat (to avoid a Files restore race); here the\n\t\t// Agent is the primary surface and an empty "Drag a view here" column is worse.\n\t\tif (this._layoutService.isVisible(Parts.AUXILIARYBAR_PART)) {\n\t\t\tconst suppression = this._layoutService.suppressEditorPartAutoVisibility();\n\t\t\ttry {\n\t\t\t\tthis._hideAuxiliaryBarForRestore();\n\t\t\t} finally {\n\t\t\t\tsuppression.dispose();\n\t\t\t}\n\t\t}`,
	},
	{
		from: `\tprivate _syncAuxiliaryBarVisibility(sessionResource: URI | undefined, hasWorkspace: boolean, isCreated: boolean): void {\n\t\t// [D3a] No resource / no workspace → do nothing.\n\t\tif (!sessionResource || !hasWorkspace) {\n\t\t\treturn;\n\t\t}\n\n\t\t// [D3b] New-session view: all uncreated sessions share one state.\n\t\tif (!isCreated) {\n\t\t\tif (this._newSessionViewState && !this._newSessionViewState.auxiliaryBarVisible) {\n\t\t\t\tthis._hideAuxiliaryBarForRestore();\n\t\t\t\treturn;\n\t\t\t}\n\t\t\tvoid this._openDefaultAuxiliaryBarContainer();\n\t\t\treturn;\n\t\t}\n\n\t\tconst savedState = this._viewStateBySession.get(sessionResource);\n\n\t\t// [D3c] Existing sessions are never auto-opened: hide unless explicitly left visible.\n\t\tif (!savedState || !savedState.auxiliaryBarVisible) {\n\t\t\tthis._hideAuxiliaryBarForRestore();\n\t\t\treturn;\n\t\t}\n\n\t\t// [D3c] Restore the user's last explicit choice, but only if that pane is still pinned.\n\t\tconst savedContainerId = savedState.auxiliaryBarActiveViewContainerId;\n\t\tif (savedContainerId && this._isAuxiliaryBarContainerPinned(savedContainerId)) {\n\t\t\tvoid this._viewsService.openViewContainer(savedContainerId, false);\n\t\t\treturn;\n\t\t}\n\n\t\tvoid this._openDefaultAuxiliaryBarContainer();\n\t}`,
		to: `\tprivate _syncAuxiliaryBarVisibility(sessionResource: URI | undefined, _hasWorkspace: boolean, _isCreated: boolean): void {\n\t\tif (!sessionResource) {\n\t\t\treturn;\n\t\t}\n\n\t\t// CodeForge: Agent (Sessions) owns the center. Never auto-open the Auxiliary\n\t\t// Bar on session switch — an empty "Drag a view here" column steals the layout.\n\t\t// Users can still reveal Files/Changes manually via the side-pane toggle.\n\t\tthis._hideAuxiliaryBarForRestore();\n\t}`,
	},
]);

// Agents window defaults that `disallowConfigurationDefault` would otherwise ignore.
patchFile('src/vs/sessions/services/configuration/browser/configurationService.ts', 'CodeForge Agents window settings', [
	{
		from: `import { ChatAIDisabledSettingId } from '../../../../platform/chat/common/chatSettings.js';\n`,
		to: `import { ChatAIDisabledSettingId } from '../../../../platform/chat/common/chatSettings.js';\nimport { codeforgeAgentsWindowSetting } from '../common/codeforgeAgentsWindowSettings.js';\n`,
	},
	{
		from: `\tprotected override getDefaultValue(_key: string, propertySchema: IRegisteredConfigurationPropertySchema): unknown {\n\t\tif (propertySchema.agentsWindow && propertySchema.defaultValueSource !== 'experiments') {\n\t\t\treturn deepClone(propertySchema.agentsWindow.default);\n\t\t}\n\t\treturn super.getDefaultValue(_key, propertySchema);\n\t}`,
		to: `\tprotected override getDefaultValue(_key: string, propertySchema: IRegisteredConfigurationPropertySchema): unknown {\n\t\tconst codeforge = codeforgeAgentsWindowSetting(_key);\n\t\tif (codeforge) {\n\t\t\treturn deepClone(codeforge.value);\n\t\t}\n\t\tif (propertySchema.agentsWindow && propertySchema.defaultValueSource !== 'experiments') {\n\t\t\treturn deepClone(propertySchema.agentsWindow.default);\n\t\t}\n\t\treturn super.getDefaultValue(_key, propertySchema);\n\t}`,
	},
	{
		from: `\t\tfor (const key in properties) {\n\t\t\tif (properties[key].agentsWindow?.readOnly) {\n\t\t\t\tthis.agentsWindowReadOnlyKeys.add(key);\n\t\t\t}\n\t\t}`,
		to: `\t\tfor (const key in properties) {\n\t\t\tif (properties[key].agentsWindow?.readOnly || codeforgeAgentsWindowSetting(key)) {\n\t\t\t\tthis.agentsWindowReadOnlyKeys.add(key);\n\t\t\t}\n\t\t}`,
	},
	{
		from: `\t\t\tif (properties[key]?.agentsWindow?.readOnly) {\n\t\t\t\tthis.agentsWindowReadOnlyKeys.add(key);\n\t\t\t} else {\n\t\t\t\tthis.agentsWindowReadOnlyKeys.delete(key);\n\t\t\t}`,
		to: `\t\t\tif (properties[key]?.agentsWindow?.readOnly || codeforgeAgentsWindowSetting(key)) {\n\t\t\t\tthis.agentsWindowReadOnlyKeys.add(key);\n\t\t\t} else {\n\t\t\t\tthis.agentsWindowReadOnlyKeys.delete(key);\n\t\t\t}`,
	},
]);

// Git must not start Copilot Chat setup (commit message / merge conflicts / edit sessions).
const gitRepoPath = path.join(root, 'vscode', 'extensions', 'git', 'src', 'repository.ts');
if (fs.existsSync(gitRepoPath)) {
	let gitRepo = fs.readFileSync(gitRepoPath, 'utf8');
	if (gitRepo.includes('function builtinChatEnabled()')) {
		console.log('Git builtin-chat guard already present');
	} else {
		const helperAnchor = `import { GitQuickDiffProvider, StagedResourceQuickDiffProvider } from './quickDiffProvider';`;
		const helper = `${helperAnchor}

/** True only when the user explicitly turned the built-in Copilot chat back on. */
function builtinChatEnabled(): boolean {
	return workspace.getConfiguration('chat').get<boolean>('disableAIFeatures') === false;
}`;
		if (!gitRepo.includes(helperAnchor)) {
			console.warn('Could not find git repository.ts helper anchor');
		} else {
			gitRepo = gitRepo.replace(helperAnchor, helper);
			gitRepo = gitRepo.replaceAll(
				`commands.executeCommand('_chat.editSessions.accept', resources);`,
				`if (builtinChatEnabled()) {\n\t\t\t\t\tcommands.executeCommand('_chat.editSessions.accept', resources);\n\t\t\t\t}`
			);
			gitRepo = gitRepo.replaceAll(
				`commands.executeCommand('_aiEdits.clearAiContributions', uris);`,
				`if (builtinChatEnabled()) {\n\t\t\t\t\tcommands.executeCommand('_aiEdits.clearAiContributions', uris);\n\t\t\t\t}`
			);
			gitRepo = gitRepo.replaceAll(
				`commands.executeCommand('_aiEdits.clearAiContributions', resources);`,
				`if (builtinChatEnabled()) {\n\t\t\t\t\tcommands.executeCommand('_aiEdits.clearAiContributions', resources);\n\t\t\t\t}`
			);
			fs.writeFileSync(gitRepoPath, gitRepo, 'utf8');
			console.log('Patched git repository.ts to skip the built-in chat');
		}
	}
}

// Upstream blocks webview pointer events on every drag so editor groups can claim
// the drop (hold Shift to unblock). CodeForge Agent lives in a sidebar webview —
// file and Explorer drags must reach it without Shift; editor-tab drags still block.
patchFile(
	'src/vs/workbench/contrib/webview/browser/webviewWindowDragMonitor.ts',
	'Webview receives file/Explorer drags (Explorer→Agent DnD)',
	[
		{
			from: `\t\t\tgetWebview()?.windowDidDragEnd();\n\t\t};\n\n\t\tthis._register(DOM.addDisposableListener(targetWindow, DOM.EventType.DRAG_START, () => {`,
			to: `\t\t\tgetWebview()?.windowDidDragEnd();
\t\t};

\t\t// File and Explorer drags must reach the webview. Editor-tab drags still
\t\t// block the iframe (Electron swallows them) unless Shift is held.
\t\tconst dragReachesWebview = (event: DragEvent) => {
\t\t\tif (event.shiftKey) {
\t\t\t\treturn true;
\t\t\t}
\t\t\tconst types = event.dataTransfer?.types;
\t\t\tif (!types) {
\t\t\t\treturn false;
\t\t\t}
\t\t\tfor (let i = 0; i < types.length; i++) {
\t\t\t\tconst type = types[i];
\t\t\t\tif (
\t\t\t\t\ttype === 'Files' ||
\t\t\t\t\ttype === 'text/uri-list' ||
\t\t\t\t\ttype === 'application/vnd.code.uri-list' ||
\t\t\t\t\ttype === 'ResourceURLs'
\t\t\t\t) {
\t\t\t\t\treturn true;
\t\t\t\t}
\t\t\t}
\t\t\treturn false;
\t\t};

\t\tthis._register(DOM.addDisposableListener(targetWindow, DOM.EventType.DRAG_START, () => {`,
		},
		{
			from: `DOM.EventType.DRAG, (event) => {\n\t\t\tif (event.shiftKey) {`,
			to: `DOM.EventType.DRAG, (event) => {\n\t\t\tif (dragReachesWebview(event)) {`,
		},
		{
			from: `DOM.EventType.DRAG_OVER, (event) => {\n\t\t\tif (event.shiftKey) {`,
			to: `DOM.EventType.DRAG_OVER, (event) => {\n\t\t\tif (dragReachesWebview(event)) {`,
		},
	]
);

/**
 * Same DnD unblock for an already-built / installed app (no vscode/ tree required).
 * Looks at CODEFORGE_APP, then C:\\CodeForge, then ./CodeForge next to the repo.
 */
function vscodeProductChecksum(filePath) {
	return createHash('sha256').update(fs.readFileSync(filePath)).digest('base64').replace(/=+$/, '');
}
function patchPackagedWebviewDnD(appRoot) {
	const targets = [
		{
			file: path.join(appRoot, 'resources', 'app', 'out', 'vs', 'workbench', 'workbench.desktop.main.js'),
			checksumKey: 'vs/workbench/workbench.desktop.main.js',
		},
		{
			file: path.join(appRoot, 'resources', 'app', 'out', 'vs', 'sessions', 'sessions.desktop.main.js'),
			checksumKey: 'vs/sessions/sessions.desktop.main.js',
		},
		{
			file: path.join(appRoot, 'out', 'vs', 'workbench', 'workbench.desktop.main.js'),
			checksumKey: 'vs/workbench/workbench.desktop.main.js',
		},
	];
	const oldBody =
		`_startBlockingIframeDragEvents() {\n    if (this.element) {\n      this.element.style.pointerEvents = "none";\n    }\n  }`;
	const newBody =
		`_startBlockingIframeDragEvents() {\n    // CodeForge: keep webview interactive so Explorer→Agent drops work without Shift\n  }`;
	const touchedKeys = [];
	for (const { file, checksumKey } of targets) {
		if (!fs.existsSync(file)) continue;
		const raw = fs.readFileSync(file, 'utf8');
		if (raw.includes('CodeForge: keep webview interactive')) {
			console.log(`Webview DnD unblock already in ${file}`);
			touchedKeys.push({ file, checksumKey });
			continue;
		}
		if (!raw.includes(oldBody)) {
			console.warn(`Webview DnD unblock: anchor missing in ${file}`);
			continue;
		}
		fs.writeFileSync(file, raw.replaceAll(oldBody, newBody), 'utf8');
		console.log(`Patched webview DnD unblock: ${file}`);
		touchedKeys.push({ file, checksumKey });
	}
	const productPath = path.join(appRoot, 'resources', 'app', 'product.json');
	if (!touchedKeys.length || !fs.existsSync(productPath)) {
		return;
	}
	let productRaw = fs.readFileSync(productPath, 'utf8');
	let productChanged = false;
	for (const { file, checksumKey } of touchedKeys) {
		if (!fs.existsSync(file)) continue;
		const next = vscodeProductChecksum(file);
		const re = new RegExp(`("${checksumKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}":\\s*")[^"]+(")`);
		if (!re.test(productRaw)) continue;
		const updated = productRaw.replace(re, `$1${next}$2`);
		if (updated !== productRaw) {
			productRaw = updated;
			productChanged = true;
			console.log(`Updated product.json checksum for ${checksumKey}`);
		}
	}
	if (productChanged) {
		fs.writeFileSync(productPath, productRaw, 'utf8');
	}
}
const packagedAppCandidates = [
	process.env.CODEFORGE_APP,
	'C:\\CodeForge',
	path.join(root, 'CodeForge'),
].filter(Boolean);
for (const app of packagedAppCandidates) {
	if (fs.existsSync(app)) {
		patchPackagedWebviewDnD(app);
		break;
	}
}

// Drop Copilot setup / "hide AI features" from the command palette — CodeForge
// never re-enables the built-in Copilot Chat chrome.
const chatSetupCandidates = [
	path.join(root, 'vscode', 'src', 'vs', 'workbench', 'contrib', 'chat', 'browser', 'chatSetup', 'chatSetupContributions.ts'),
	path.join(root, 'vscode', 'src', 'vs', 'workbench', 'contrib', 'chat', 'browser', 'chatSetupContributions.ts'),
	path.join(root, 'vscode', 'src', 'vs', 'workbench', 'contrib', 'chat', 'browser', 'chat.contribution.ts'),
];
for (const setupPath of chatSetupCandidates) {
	if (!fs.existsSync(setupPath)) {
		continue;
	}
	let setupSrc = fs.readFileSync(setupPath, 'utf8');
	const setupMarker = 'CodeForge: hide Copilot setup from command palette';
	if (setupSrc.includes(setupMarker)) {
		console.log(`Copilot setup F1 hide already applied (${path.basename(setupPath)})`);
		break;
	}
	let changed = false;
	if (setupSrc.includes('Use AI Features with Copilot for free')) {
		const withF1 = setupSrc.replace(
			/(title:\s*ChatSetupTriggerAction\.CHAT_SETUP_ACTION_LABEL,\s*\n\s*category:\s*CHAT_CATEGORY,\s*\n\s*)f1:\s*true/,
			`$1// ${setupMarker}\n\t\t\tf1: false`
		);
		if (withF1 !== setupSrc) {
			setupSrc = withF1;
			changed = true;
		}
	}
	if (setupSrc.includes('Learn How to Hide AI Features')) {
		const withHide = setupSrc.replace(
			/(title:\s*ChatSetupHideAction\.TITLE,\s*\n\s*)f1:\s*true/,
			`$1// ${setupMarker}\n\t\t\tf1: false`
		);
		if (withHide !== setupSrc) {
			setupSrc = withHide;
			changed = true;
		}
	}
	if (changed) {
		fs.writeFileSync(setupPath, setupSrc, 'utf8');
		console.log(`Patched ${path.relative(root, setupPath)}: Copilot setup hidden from F1`);
	} else {
		console.warn(`Found Copilot setup strings in ${path.relative(root, setupPath)} but could not patch f1`);
	}
	break;
}

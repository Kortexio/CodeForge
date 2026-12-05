/**
 * Strip Copilot, Copilot Chat and the Agent Host from the frozen Code-OSS tree (vscode/).
 *
 * Run once, to produce the commit that removes them. Do not run it from setup,
 * package or release scripts: the tree it works on is versioned in this repository.
 *
 * What it does, in order:
 *  1. Deletes the folders and files in DELETE_PATHS.
 *  2. Deletes test files that import a deleted module (transitively), because the
 *     feature they test is gone. Test fixtures under test/ follow the same rule.
 *  3. Removes import/export statements that point at a deleted module in the
 *     remaining source files. Symbols still used afterwards are reported by tsc and
 *     fixed by EDITS below.
 *  4. Applies EDITS: anchored text replacements and line removals.
 *
 * Idempotent: a second run finds nothing to delete and nothing to remove, and an
 * edit whose replacement text is already present is skipped.
 *
 * Exit code 1 when an edit is still needed but its anchor text is missing. That
 * means upstream changed and the edit has to be re-derived; it is never skipped silently.
 *
 * Usage: node scripts/strip-vendor.mjs [--root <path-to-vscode>]
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** Paths removed outright, relative to the vscode root. */
export const DELETE_PATHS = [
	// Agent Host runtime. The protocol types in platform/agentHost/common stay for now: the MCP,
	// customization and feedback UIs import them. Removing them is a separate, later change.
	'src/vs/platform/agentHost/node',
	'src/vs/platform/agentHost/electron-main',
	'src/vs/platform/agentHost/electron-browser',
	'src/vs/platform/agentHost/browser',
	'src/vs/platform/agentHost/test',
	'src/vs/platform/agentHost/AGENTS.md',
	'src/vs/platform/agentHost/LOCAL_ENDPOINT.md',
	'src/vs/platform/agentHost/OTEL.md',
	'src/vs/workbench/services/agentHost',
	'src/vs/sessions/services/agentHost',
	'src/vs/sessions/services/agentHostFilter',
	'src/vs/sessions/contrib/providers/agentHost',
	'src/vs/sessions/contrib/providers/remoteAgentHost',
	'src/vs/sessions/contrib/tunnelHost',
	// Remote-host connection UI. It only drives Agent Host providers. The workspace
	// picker and the read-only banner in the chat group stay.
	'src/vs/sessions/browser/parts/sessionRemoteConnection.ts',
	'src/vs/sessions/browser/parts/remoteHostUnavailableEmptyState.ts',
	'src/vs/sessions/browser/parts/media/remoteHostUnavailableEmptyState.css',
	'src/vs/sessions/contrib/chat/browser/agentHostDelegation.ts',
	'src/vs/sessions/contrib/onboardingTours/browser/agentHostReadinessContext.ts',
	'src/vs/server/node/agentHostChannel.ts',
	'src/vs/workbench/contrib/chat/browser/agentSessions/agentHost',
	'src/vs/workbench/contrib/chat/browser/agentHostCompletionAction.ts',
	'src/vs/workbench/contrib/chat/browser/actions/exportAgentHostDebugLogsAction.ts',
	'src/vs/workbench/contrib/chat/browser/actions/openAgentHostStateFileAction.ts',
	'src/vs/workbench/contrib/chat/browser/chatDebug/agentHostChatDebugProvider.ts',
	'src/vs/workbench/contrib/chat/browser/chatDebug/agentHostLogSources.ts',
	'src/vs/workbench/contrib/chat/browser/chatDebug/agentHostUsageSidecar.ts',
	'src/vs/workbench/contrib/chat/browser/widget/input/editor/agentHostInputCompletions.ts',
	'src/vs/workbench/contrib/chat/common/agentHostConfigPolicy.ts',
	'src/vs/sessions/contrib/chat/browser/agentHostInputCompletions.ts',
	'src/vs/sessions/common/agentHostSessionsProvider.ts',
	'src/vs/sessions/common/agentHostSessionWorkspace.ts',
	'src/vs/sessions/common/devContainerAgentHostService.ts',
	'src/vs/sessions/contrib/terminal/browser/agentHostSessionTaskRunner.ts',
	'src/vs/server/node/serverAgentHostManager.ts',
	'src/vs/sessions/contrib/chat/browser/copilotConfigSlashSubmitHandler.ts',
	'src/vs/workbench/contrib/chat/browser/copilotCliEventsUri.ts',
	'src/vs/workbench/contrib/terminal/browser/ahpTerminalCommandSource.ts',
	'src/vs/workbench/contrib/chat/electron-browser/actions/debugAgentHostAction.ts',
	'src/vs/workbench/contrib/chat/electron-browser/actions/exportAgentHostDebugLogsService.ts',
	'src/vs/workbench/contrib/chat/electron-browser/actions/profileAgentHostAction.ts',
	'src/vs/workbench/contrib/chat/electron-browser/actions/restartAgentHostAction.ts',
	'src/vs/workbench/contrib/chat/electron-browser/tunnelHost.contribution.ts',
	'src/vs/workbench/contrib/terminal/browser/agentHostOutputChannel.ts',
	'src/vs/workbench/contrib/terminal/browser/agentHostPty.ts',
	'src/vs/workbench/contrib/terminal/browser/agentHostTerminalService.ts',
	'src/vs/workbench/contrib/terminalContrib/chatAgentTools/browser/agentHostSandboxForwarder.ts',
	'src/vs/workbench/contrib/editTelemetry/browser/telemetry/agentHostEditMarkerService.ts',
	// Copilot Chat: setup/sign-in flow, Copilot voice, Copilot sessions provider, Copilot policy.
	'src/vs/workbench/contrib/chat/browser/chatSetup',
	'src/vs/workbench/contrib/agentsVoice',
	'src/vs/sessions/contrib/providers/copilotChatSessions',
	// Copilot extension and its build-only helpers.
	'extensions/copilot',
	'build/lib/copilot.ts',
	'build/codex',
	'build/agent-sdk',
];

/** Test or fixture files whose names say they belong to a removed feature. */
const REMOVED_TEST_NAME = /agentHost|AgentHost|copilotChatSessions|chatSetup|agentsVoice|copilotManagedSettings|ChatSetup|AgentsVoice/;

const SOURCE_FILE = /\.(ts|tsx)$/;

/**
 * Import/export statements. Bodies cannot contain `;` or quotes, so a match never
 * spans two statements.
 */
const IMPORT_STATEMENT = /^[ \t]*import\s+(?:type\s+)?(?:[^;'"]*?\s+from\s+)?'([^']+)';[^\r\n]*(?:\r?\n|$)/gm;
const EXPORT_FROM_STATEMENT = /^[ \t]*export\s+(?:type\s+)?(?:\*(?:\s+as\s+\w+)?|\{[^;'"]*?\})\s+from\s+'([^']+)';[^\r\n]*(?:\r?\n|$)/gm;

/**
 * Edits to files that stay. `from` must exist unless `to` already does (applied).
 * An empty `to` removes `from`; if `from` is already gone, the removal is a no-op.
 * Filled in while the tree is compiled: each entry names the exact text that remained
 * after the deletions above.
 */
export const EDITS = [];

function toPosix(p) {
	return p.split(path.sep).join('/');
}

function walk(dir, out = []) {
	if (!fs.existsSync(dir)) return out;
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		if (entry.name === 'node_modules' || entry.name === '.build') continue;
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			walk(full, out);
		} else if (SOURCE_FILE.test(entry.name) || entry.name.endsWith('.js') || entry.name.endsWith('.mjs')) {
			out.push(full);
		}
	}
	return out;
}

function isUnder(file, target) {
	return file === target || file.startsWith(target + path.sep);
}

/**
 * @param {string} root absolute path to the vscode/ tree
 * @param {Array<{file: string, from: string, to: string}>} [edits]
 * @returns {{deleted: string[], importsRemoved: number, editsApplied: string[], errors: string[]}}
 */
export function stripVendor(root, edits = EDITS) {
	const result = { deleted: [], importsRemoved: 0, editsApplied: [], errors: [] };

	const removedRoots = DELETE_PATHS.map((p) => path.join(root, p));
	const deletedFiles = new Set();

	function isRemoved(absNoExt) {
		if (removedRoots.some((r) => isUnder(absNoExt, r))) return true;
		return deletedFiles.has(absNoExt);
	}

	// 1. Delete the listed paths.
	for (const rel of DELETE_PATHS) {
		const abs = path.join(root, rel);
		if (!fs.existsSync(abs)) continue;
		const stat = fs.statSync(abs);
		if (stat.isDirectory()) {
			for (const f of walk(abs)) deletedFiles.add(f.replace(/\.(ts|tsx|js|mjs)$/, ''));
		} else {
			deletedFiles.add(abs.replace(/\.(ts|tsx|js|mjs)$/, ''));
		}
		fs.rmSync(abs, { recursive: true, force: true });
		result.deleted.push(rel);
	}

	const resolveSpec = (fromFile, spec) => {
		if (!spec.startsWith('.')) return null;
		return path.resolve(path.dirname(fromFile), spec.replace(/\.(js|ts)$/, ''));
	};

	const isImportOfRemoved = (fromFile, spec) => {
		const target = resolveSpec(fromFile, spec);
		return target !== null && isRemoved(target);
	};

	const filesNow = () => walk(root).filter((f) => !isUnder(f, path.join(root, 'extensions', 'copilot')));

	// 2. Propagate deletions through test/fixture files until nothing changes.
	let changed = true;
	while (changed) {
		changed = false;
		for (const file of filesNow()) {
			const rel = toPosix(path.relative(root, file));
			if (!rel.startsWith('src/') || !SOURCE_FILE.test(file)) continue;
			const isTest = /\/test\//.test(rel) || /\.test\.ts$/.test(rel);
			if (!isTest) continue;
			const base = path.basename(file);
			const byName = REMOVED_TEST_NAME.test(base) || /(^|\/)(agentHost|copilot|chatSetup|agentsVoice)[^/]*\//i.test(rel);
			let deleteIt = byName;
			if (!deleteIt) {
				const src = fs.readFileSync(file, 'utf8');
				for (const re of [IMPORT_STATEMENT, EXPORT_FROM_STATEMENT]) {
					re.lastIndex = 0;
					let m;
					while ((m = re.exec(src))) {
						if (isImportOfRemoved(file, m[1])) {
							deleteIt = true;
							break;
						}
					}
					if (deleteIt) break;
				}
			}
			if (deleteIt) {
				deletedFiles.add(file.replace(/\.(ts|tsx)$/, ''));
				fs.rmSync(file, { force: true });
				result.deleted.push(rel);
				changed = true;
			}
		}
	}

	// 3. Remove import/export statements that point at removed modules.
	for (const file of filesNow()) {
		if (!SOURCE_FILE.test(file)) continue;
		let src = fs.readFileSync(file, 'utf8');
		let removed = 0;
		for (const re of [IMPORT_STATEMENT, EXPORT_FROM_STATEMENT]) {
			re.lastIndex = 0;
			src = src.replace(re, (whole, spec) => {
				if (isImportOfRemoved(file, spec)) {
					removed++;
					return '';
				}
				return whole;
			});
		}
		if (removed > 0) {
			fs.writeFileSync(file, src, 'utf8');
			result.importsRemoved += removed;
		}
	}

	// 4. Anchored edits.
	for (const edit of edits) {
		const file = path.join(root, edit.file);
		if (!fs.existsSync(file)) {
			// Target folder was deleted in step 1: the edit has nothing left to change.
			continue;
		}
		const src = fs.readFileSync(file, 'utf8');
		// Working copies on Windows are CRLF; the anchors are written with LF.
		const eol = src.includes('\r\n') ? '\r\n' : '\n';
		const from = edit.from.replace(/\r?\n/g, eol);
		const to = edit.to.replace(/\r?\n/g, eol);
		if (to && src.includes(to)) continue;
		if (!src.includes(from)) {
			if (edit.to === '') continue;
			result.errors.push(`${edit.file}: anchor not found: ${JSON.stringify(edit.from.slice(0, 120))}`);
			continue;
		}
		fs.writeFileSync(file, src.replace(from, to), 'utf8');
		result.editsApplied.push(edit.file);
	}

	return result;
}

function main() {
	const argIndex = process.argv.indexOf('--root');
	const root = argIndex >= 0
		? path.resolve(process.argv[argIndex + 1])
		: path.resolve(__dirname, '..', 'vscode');
	if (!fs.existsSync(root)) {
		console.error(`strip-vendor: root not found: ${root}`);
		process.exit(1);
	}
	const result = stripVendor(root);
	console.log(`strip-vendor: deleted ${result.deleted.length} paths, removed ${result.importsRemoved} imports, applied ${result.editsApplied.length} edits`);
	for (const err of result.errors) console.error(`strip-vendor: ${err}`);
	if (result.errors.length > 0) process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
	main();
}

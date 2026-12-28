/**
 * CodeForge AI Extension
 *
 * Agent sidebar + Settings + Sessions + MCP + Trace + Tasks.
 */

import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { ChatViewProvider } from './views/chatView';
import { registerAgentsBridge } from './agents/agentsBridge';
import { registerLanguageModelProvider } from './agents/languageModelProvider';
import { SessionsTreeProvider } from './views/sessionsTree';
import { TasksTreeProvider } from './views/tasksTree';
import { ApprovalDialog } from './ui/approvalDialog';
import { DiffPreview } from './ui/diffPreview';
import { VSCodeAIBridge } from './bridge/vscodeBridge';
import { TabEngine } from './tab/tabEngine';
import { runInlineEdit } from './editor/inlineEdit';
import { editSelection, explainSelection, fixSelection } from './editor/selectionCommands';
import { AiSettingsStore } from './settings/aiSettingsStore';
import { migrateAiPrefsFromProfile, readAiPref, writeAiPrefs } from './settings/agentPrefs';
import { loadEmbeddingApiKey } from './settings/aiSecrets';
import { listNotes, upsertNote } from './memory/notepad';
import { AiSettingsPanel } from './settings/aiSettingsPanel';
import { showModelQuickPick } from './settings/modelQuickPick';
import { promptAndRunCalibration, promptAndRunHarnessRevision } from './settings/modelProfileCalibrate';
import { initApprovalPolicy, getApprovalPolicy } from './policy/approvalPolicy';
import { initEditJournal, OriginalContentProvider } from './agent/editJournal';
import { SessionStore } from './sessions/sessionStore';
import { initTrace } from './trace/traceService';
import { initMcp } from './mcp/mcpClient';
import {
	codeforgeMcpJsonFile,
	ensureCodeforgeMcpJson,
	loadCursorMcpJsonFile,
	mcpServersMissingFromList,
} from './mcp/mcpJsonFile';
import { fingerprintMap, sameServerFingerprints } from './mcp/mcpContract';
import { getSkillsRules } from './skills/skillsRulesLoader';
import { refreshLlamaSlots } from './agent/llamaSlots';
import { initGovernanceStore } from './governance/governanceStore';
import { ensureHomeLayout } from './storage/paths';
import { initProjectWiki } from './memory/projectWiki';
import {
	NativeWikiMemoryProvider,
	registerNativeMemoryScopes,
	setMemoryProvider,
} from './memory';
import { setEmbeddingsSettingsStore } from './intelligence/embeddings';
import { startOutboundMcp, stopOutboundMcp } from './mcp/outbound';
import type { McpServerConfig } from './settings/aiSettingsStore';
import { indexEmbeddings } from './intelligence/workspaceIndex';
import { startWorkspaceIndexWatcher } from './intelligence/indexWatcher';
import { createCodeForgeApi, setApiHost, setOpenWithPromptHandler, type CodeForgeApi } from './api';
import { getContextProviderRegistry } from './context/providers';
import { checkForAppUpdate, scheduleStartupUpdateCheck } from './platform/releaseCheck';
import { getAgentModeRegistry } from './agent/agentModes';
import { EXPLORE_MODE } from './agent/exploreMode';
import { PRODUCT_MODE } from './agent/productMode';
import { warnIfPlaywrightMissing } from './browser/agent';
import { migrateWeakModelModeToContractClass } from './agent/contractClassMigration';
import { startAutomationScheduler } from './automations/automationRunner';

let chatViewProvider: ChatViewProvider;
let sessionsTreeProvider: SessionsTreeProvider;
let tasksTreeProvider: TasksTreeProvider;
let bridge: VSCodeAIBridge;
let outputChannel: vscode.OutputChannel;
let settingsStore: AiSettingsStore;
let sessionStore: SessionStore;
let tabEngine: TabEngine;

export async function activate(context: vscode.ExtensionContext): Promise<CodeForgeApi> {
    outputChannel = vscode.window.createOutputChannel('CodeForge AI');
    await ensureHomeLayout();
    await migrateLegacyOpencodeideSettings();
    await migrateAiPrefsFromProfile();
    await loadEmbeddingApiKey(context);
    bridge = new VSCodeAIBridge(outputChannel);
    settingsStore = new AiSettingsStore(context);
    setEmbeddingsSettingsStore(settingsStore);
    await settingsStore.bootstrapSecrets();
    await settingsStore.unifyProfiles(line => outputChannel.appendLine(line));
    migrateWeakModelModeToContractClass(
        context,
        settingsStore.getState().servers.map(s => ({ id: s.id, models: s.models }))
    );
    sessionStore = new SessionStore(context);
    void sessionStore.whenReady().then(async () => {
        const { resumeWorkerState } = await import('./worker/localWorker');
        const { workersDir, readWorkerRecord } = await import('./worker/workerRecord');
        const fs = await import('fs');
        if (!fs.existsSync(workersDir())) return;
        for (const name of fs.readdirSync(workersDir())) {
            if (!name.endsWith('.json')) continue;
            const sessionId = name.slice(0, -5);
            const state = resumeWorkerState(sessionId);
            const record = readWorkerRecord(sessionId);
            if (!record) continue;
            if (state === 'running') {
                await sessionStore.updateState(sessionId, 'running');
            } else if (state === 'completed' || state === 'failed') {
                await sessionStore.updateState(sessionId, state);
            }
            const goal = sessionStore.get(sessionId)?.goal;
            if (goal?.status === 'blocked') {
                outputChannel.appendLine(`Worker session ${sessionId}: goal blocked`);
            }
        }
    });
    initApprovalPolicy(context);
    const editJournal = initEditJournal();
    const originalProvider = new OriginalContentProvider(editJournal);
    context.subscriptions.push(
        vscode.workspace.registerTextDocumentContentProvider(OriginalContentProvider.scheme, originalProvider)
    );
    const governance = initGovernanceStore(context);
    const trace = initTrace(outputChannel);
    const mcp = initMcp(outputChannel);

    // Extension Development Host often starts with no folder — relative tools then fail.
    // Never auto-open a folder in packaged installs (that would open resources/app or the install root).
    if (
        context.extensionMode === vscode.ExtensionMode.Development &&
        !vscode.workspace.workspaceFolders?.length
    ) {
        const guess = path.resolve(context.extensionPath, '..', '..');
        if (fs.existsSync(path.join(guess, 'package.json')) || fs.existsSync(path.join(guess, '.git'))) {
            bridge.setFallbackWorkspaceRoot(guess);
            try {
                vscode.workspace.updateWorkspaceFolders(0, 0, {
                    uri: vscode.Uri.file(guess),
                    name: path.basename(guess),
                });
            } catch (err) {
                outputChannel.appendLine(
                    `Workspace auto-open skipped: ${err instanceof Error ? err.message : String(err)}`
                );
            }
        }
    }

    const ws = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? bridge.getWorkspaceRoot();
    await initProjectWiki(ws);
    registerNativeMemoryScopes(ws);
    setMemoryProvider(new NativeWikiMemoryProvider(ws));
    context.subscriptions.push(
        vscode.workspace.onDidChangeWorkspaceFolders(async () => {
            const next = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
            await initProjectWiki(next);
            registerNativeMemoryScopes(next);
            setMemoryProvider(new NativeWikiMemoryProvider(next));
        })
    );

    outputChannel.appendLine('CodeForge AI extension activated (Code-OSS bridge ready)');
    outputChannel.appendLine(`Workspace: ${bridge.getWorkspaceRoot() ?? '(none)'}`);
    void sessionStore.whenReady().then(() => {
        outputChannel.appendLine(`Sessions loaded: ${sessionStore.list().length}`);
    }).catch(err => {
        outputChannel.appendLine(
            `Sessions failed to load: ${err instanceof Error ? err.message : String(err)}`
        );
    });

    startWorkspaceIndexWatcher(context);
    try {
        getAgentModeRegistry().register(EXPLORE_MODE);
        getAgentModeRegistry().register(PRODUCT_MODE);
        void warnIfPlaywrightMissing();
    } catch {
        /* already registered */
    }

    chatViewProvider = new ChatViewProvider(
        context.extensionUri,
        bridge,
        outputChannel,
        settingsStore,
        sessionStore,
        context
    );
    setApiHost({
        store: settingsStore,
        attachExternal: session => chatViewProvider.attachExternal(session),
    });
    sessionsTreeProvider = new SessionsTreeProvider(sessionStore);
    tasksTreeProvider = new TasksTreeProvider();

    chatViewProvider.setTaskUpdateHandler((update) => {
        tasksTreeProvider.upsertTask({
            id: update.id,
            name: update.name,
            status: update.status,
            model: update.model,
            elapsed: update.elapsed,
            result: update.result,
            subtasks: update.subtasks,
        });
    });

    context.subscriptions.push(
        vscode.window.registerWebviewViewProvider('codeforge.chat', chatViewProvider, {
            webviewOptions: { retainContextWhenHidden: true },
        })
    );
    registerLanguageModelProvider(context, settingsStore);
    registerAgentsBridge(context, chatViewProvider, settingsStore);
    context.subscriptions.push(
        vscode.window.registerTreeDataProvider('codeforge.sessions', sessionsTreeProvider)
    );
    context.subscriptions.push(
        vscode.window.registerTreeDataProvider('codeforge.tasks', tasksTreeProvider)
    );

    tabEngine = new TabEngine();
    tabEngine.setSettingsStore(settingsStore);
    context.subscriptions.push(
        vscode.languages.registerInlineCompletionItemProvider({ pattern: '**' }, tabEngine)
    );

    // Skills / rules (disk) + governance (editable). MCP connects after activate:
    // defer inbound refresh so the Extension Host handshake is not starved by npx/stdio.
    const skills = getSkillsRules();
    await skills.reload(context.extensionPath);
    outputChannel.appendLine(
      `Governance: ${governance.getState().skills.filter(s => s.enabled).length} skills, ` +
        `${governance.getState().rules.filter(r => r.enabled).length} rules, ` +
        `${governance.getState().guardrails.filter(g => g.enabled).length} guardrails enabled`
    );

    await ensureCodeforgeMcpJson();
    const effectiveMcpServers = (): McpServerConfig[] => settingsStore.getState().mcpServers;
    const USER_MCP_IMPORT_KEY = 'codeforge.mcp.userCatalogImported.v1';
    const importUserCatalogIntoList = async (): Promise<number> => {
        const fromFile = loadCursorMcpJsonFile(codeforgeMcpJsonFile());
        const state = settingsStore.getState();
        const missing = mcpServersMissingFromList(state.mcpServers, fromFile);
        if (!missing.length) return 0;
        state.mcpServers = [...state.mcpServers, ...missing];
        await settingsStore.save(state);
        outputChannel.appendLine(
            `[mcp] copied ${missing.length} server(s) from ~/.CodeForge/mcp.json into the settings list`
        );
        return missing.length;
    };

    let appliedMcpFingerprints = new Map<string, string>();
    const syncMcp = (force: boolean) => {
        const servers = effectiveMcpServers();
        const next = fingerprintMap(servers);
        if (!force && sameServerFingerprints(next, appliedMcpFingerprints)) return;
        appliedMcpFingerprints = next;
        void mcp.refresh(servers, { force }).catch(err => {
            outputChannel.appendLine(
                `MCP refresh failed: ${err instanceof Error ? err.message : String(err)}`
            );
        });
    };

    const MCP_CONNECT_DELAY_MS = 3000;
    outputChannel.appendLine(`MCP: will connect inbound servers in ${MCP_CONNECT_DELAY_MS}ms…`);
    const mcpConnectTimer = setTimeout(() => {
        void (async () => {
            if (context.globalState.get(USER_MCP_IMPORT_KEY) !== true) {
                try {
                    await importUserCatalogIntoList();
                    await context.globalState.update(USER_MCP_IMPORT_KEY, true);
                } catch (err) {
                    outputChannel.appendLine(
                        `[mcp] import from mcp.json failed: ${err instanceof Error ? err.message : String(err)}`
                    );
                }
            }
            syncMcp(true);
        })();
    }, MCP_CONNECT_DELAY_MS);
    context.subscriptions.push({
        dispose: () => clearTimeout(mcpConnectTimer),
    });

    let probeInFlight: Promise<void> | undefined;
    let lastProbeKey = '';
    const probeLlamaSlots = () => {
        const { server, model } = settingsStore.getActiveSelection();
        if (!server || !model || !server.baseUrl) return;
        // Skip repeat probes for the same active model when numCtx is already set.
        const key = `${server.id}::${model}::${server.numCtx ?? ''}`;
        if (key === lastProbeKey && server.numCtx && server.numCtx >= 2048) return;
        if (probeInFlight) return;
        probeInFlight = refreshLlamaSlots({
            serverId: server.id,
            model,
            baseUrl: server.baseUrl,
            apiKey: server.apiKey,
            configuredCtx: server.numCtx,
            log: line => outputChannel.appendLine(line),
        })
            .then(async caps => {
                if (caps && caps.slotContext >= 2048) {
                    await settingsStore.applyServerNumCtx(server.id, caps.slotContext);
                }
                lastProbeKey = `${server.id}::${model}::${settingsStore.getActiveSelection().server?.numCtx ?? ''}`;
                chatViewProvider.refreshConfig();
            })
            .catch(err => {
                outputChannel.appendLine(
                    `Llama slots probe failed: ${err instanceof Error ? err.message : String(err)}`
                );
            })
            .finally(() => {
                probeInFlight = undefined;
            });
    };
    probeLlamaSlots();

    context.subscriptions.push(
        settingsStore.onDidChange(() => {
            chatViewProvider.refreshConfig();
            syncMcp(false);
            probeLlamaSlots();
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('codeforge.clearCompletedTasks', () => {
            tasksTreeProvider.clearCompleted();
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('codeforge.revokePermissions', async () => {
            await getApprovalPolicy().revokeAllPermissions();
            void vscode.window.showInformationMessage(
                'CodeForge: revoked Allow all, auto-approve tools, and auto-approve edits.'
            );
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('codeforge.toggleAutoApproveEdits', async () => {
            const current = readAiPref<boolean>('autoApproveEdits', false) === true;
            const next = !current;
            await writeAiPrefs({ autoApproveEdits: next });
            if (next) {
                await getApprovalPolicy().allowAllEdits('always');
                void vscode.window.showInformationMessage(
                    'CodeForge: auto-approve file edits ON (write/rename/delete without asking)'
                );
            } else {
                await getApprovalPolicy().revokeAllEditsAlways();
                void vscode.window.showInformationMessage(
                    'CodeForge: auto-approve file edits OFF'
                );
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('codeforge.focusChat', async () => {
            await chatViewProvider.focus();
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('codeforge.openAgentsWindow', async () => {
            const hasFolder = !!vscode.workspace.workspaceFolders?.[0];
            const ids = hasFolder
                ? [
                    'workbench.action.openWorkspaceInAgentsWindow',
                    'workbench.action.openAgentsWindow',
                ]
                : ['workbench.action.openAgentsWindow'];
            let lastErr: unknown;
            for (const id of ids) {
                try {
                    await vscode.commands.executeCommand(id);
                    return;
                } catch (err) {
                    lastErr = err;
                }
            }
            void vscode.window.showWarningMessage(
                lastErr instanceof Error
                    ? lastErr.message
                    : 'Could not open the Agents Window.'
            );
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('codeforge.openWorkspaceFolder', async () => {
            await vscode.commands.executeCommand('vscode.openFolder');
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('codeforge.newChat', () => chatViewProvider.newChat())
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('codeforge.chatHistory', () => {
            chatViewProvider.pickSessionHistory();
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('codeforge.aiAttributionReport', async () => {
            const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
            if (!root) {
                outputChannel.appendLine('AI attribution: no workspace folder.');
                outputChannel.show();
                return;
            }
            try {
                const { scoreRecentCommits } = await import('./agent/attribution');
                const rows = await scoreRecentCommits(root, 20);
                outputChannel.appendLine(`AI attribution for ${root}`);
                if (!rows.length) outputChannel.appendLine('No commits to score.');
                for (const row of rows) {
                    outputChannel.appendLine(
                        `${row.sha.slice(0, 10)}  ${row.pct}% AI  (${row.aiLines} AI / ${row.humanLines} human / ${row.linesAdded} added)`
                    );
                }
            } catch (err) {
                outputChannel.appendLine(
                    `AI attribution failed: ${err instanceof Error ? err.message : String(err)}`
                );
            }
            outputChannel.show();
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('codeforge.openSettings', (tab?: string) => {
            const allowed = new Set([
                'models',
                'mcp',
                'guardrails',
                'agent',
                'tools',
                'index',
                'updates',
                'profile',
                'benchmark',
                'plugins',
            ]);
            const initial = allowed.has(String(tab))
                ? (tab as
                        | 'models'
                        | 'mcp'
                        | 'guardrails'
                        | 'agent'
                        | 'tools'
                        | 'index'
                        | 'updates'
                        | 'profile'
                        | 'benchmark'
                        | 'plugins')
                : 'models';
            AiSettingsPanel.show(context, settingsStore, governance, initial);
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('codeforge.refreshChatConfig', () => {
            chatViewProvider.refreshConfig();
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('codeforge.switchModel', async () => {
            await showModelQuickPick(settingsStore);
            chatViewProvider.refreshConfig();
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('codeforge.configureProvider', () => {
            AiSettingsPanel.show(context, settingsStore, governance);
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('codeforge.calibrateModelProfiles', async () => {
            await promptAndRunCalibration(settingsStore, context.extensionPath, outputChannel);
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('codeforge.reviseHarness', async () => {
            await promptAndRunHarnessRevision(settingsStore, context.extensionPath, outputChannel);
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('codeforge.resumeSession', async (sessionId: string) => {
            if (!sessionId) return;
            await chatViewProvider.loadSession(sessionId);
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('codeforge.deleteSession', async (item?: { id?: string }) => {
            const id = item?.id;
            if (!id) return;
            const confirm = await vscode.window.showWarningMessage(
                'Delete this session?',
                { modal: true },
                'Delete'
            );
            if (confirm === 'Delete') {
                await sessionStore.remove(id);
                if (chatViewProvider.getCurrentSessionId() === id) {
                    chatViewProvider.newChat();
                }
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('codeforge.clearSessions', async () => {
            const confirm = await vscode.window.showWarningMessage(
                'Clear all AI sessions?',
                { modal: true },
                'Clear'
            );
            if (confirm === 'Clear') {
                await sessionStore.clear();
                chatViewProvider.newChat();
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('codeforge.exportSession', async (item?: { id?: string }) => {
            const id = item?.id ?? chatViewProvider.getCurrentSessionId() ?? undefined;
            if (!id) {
                void vscode.window.showWarningMessage('No session to export');
                return;
            }
            const out = await sessionStore.exportSession(id);
            if (out) {
                void vscode.window.showInformationMessage(`Session exported to ${out}`);
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('codeforge.importSession', async () => {
            const picked = await vscode.window.showOpenDialog({
                canSelectMany: false,
                filters: { JSON: ['json'] },
            });
            if (!picked?.[0]) return;
            const session = await sessionStore.importSession(picked[0].fsPath);
            if (session) {
                await chatViewProvider.loadSession(session.id);
                void vscode.window.showInformationMessage('Session imported');
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('codeforge.runTask', async () => {
            const task = await vscode.window.showInputBox({
                prompt: 'Enter task description',
                placeHolder: 'e.g., List files in src/ or Add input validation',
            });
            if (task) {
                await chatViewProvider.runTask(task);
            }
        })
    );

    const openPromptWithMode = async (
        prompt: string,
        attachments?: import('./views/attachments').PendingAttachment[],
        mode?: 'ask' | 'agent' | 'plan' | 'explore'
    ) => {
        await chatViewProvider.focus();
        if (attachments?.length) {
            chatViewProvider.addPendingAttachments(attachments);
        }
        await chatViewProvider.runTask(prompt, mode);
    };

    context.subscriptions.push(
        vscode.commands.registerCommand('codeforge.inlineEdit', () => runInlineEdit(settingsStore)),
        vscode.commands.registerCommand('codeforge.editSelection', () => editSelection(settingsStore)),
        vscode.commands.registerCommand('codeforge.explainSelection', () =>
            explainSelection(openPromptWithMode)
        ),
        vscode.commands.registerCommand('codeforge.fixSelection', () => fixSelection(openPromptWithMode)),
        vscode.commands.registerCommand('codeforge.openNotepad', async () => {
            const root = bridge.getWorkspaceRoot();
            if (!root) {
                void vscode.window.showWarningMessage('Open a folder to use the notepad.');
                return;
            }
            const notes = await listNotes(root);
            const pick = await vscode.window.showQuickPick(
                [
                    { label: '$(add) New note', id: 'new' as const },
                    ...notes.map(n => ({
                        label: n.title,
                        description: n.updatedAt.slice(0, 10),
                        detail: n.body.slice(0, 120),
                        id: n.id,
                    })),
                ],
                { title: 'CodeForge Notepad (@note)' }
            );
            if (!pick) return;
            if (pick.id === 'new') {
                const title = await vscode.window.showInputBox({
                    prompt: 'Note title',
                    placeHolder: 'e.g. API conventions',
                });
                if (!title?.trim()) return;
                const body = await vscode.window.showInputBox({
                    prompt: 'Note body',
                    placeHolder: 'Persistent local memory for @note',
                    ignoreFocusOut: true,
                });
                if (body == null) return;
                const note = await upsertNote({ title: title.trim(), body }, root);
                chatViewProvider.refreshConfig();
                void vscode.window.showInformationMessage(
                    `Saved note "${note.title}". Mention it with @note in the composer.`
                );
                return;
            }
            const existing = notes.find(n => n.id === pick.id);
            if (!existing) return;
            const body = await vscode.window.showInputBox({
                prompt: `Edit note: ${existing.title}`,
                value: existing.body,
                ignoreFocusOut: true,
            });
            if (body == null) return;
            await upsertNote({ id: existing.id, title: existing.title, body }, root);
            chatViewProvider.refreshConfig();
            void vscode.window.showInformationMessage(`Updated note "${existing.title}".`);
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('codeforge.cancelTask', () => chatViewProvider.cancelTask())
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('codeforge.showTrace', () => {
            trace.showSummary();
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('codeforge.reloadSkills', async () => {
            await skills.reload(context.extensionPath);
            void vscode.window.showInformationMessage(
                `Skills: ${skills.listSkills().length}, Rules: ${skills.listRules().length}`
            );
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('codeforge.refreshMcp', async () => {
            const servers = effectiveMcpServers();
            appliedMcpFingerprints = fingerprintMap(servers);
            await mcp.refresh(servers, { force: true });
            void vscode.window.showInformationMessage(`MCP tools: ${mcp.listTools().length}`);
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('codeforge.showApproval', async (request: ApprovalRequest) => {
            return ApprovalDialog.show(request);
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('codeforge.showDiff', async (changes: FileChange[]) => {
            await DiffPreview.show(changes);
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('codeforge.inspectWorkspace', async () => {
            const root = bridge.getWorkspaceRoot();
            if (!root) {
                void vscode.window.showWarningMessage('Open a folder to inspect the workspace');
                return;
            }
            const result = await bridge.execute({
                id: 'inspect',
                name: 'list',
                arguments: { path: '.', recursive: false },
            });
            outputChannel.appendLine(result.output);
            outputChannel.show();
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('codeforge.indexEmbeddings', async () => {
            try {
                const n = await indexEmbeddings(3000, true);
                void vscode.window.showInformationMessage(
                    n ? `Indexed ${n} embedding chunks` : 'No embeddings indexed (check provider /embeddings)'
                );
            } catch (err) {
                void vscode.window.showErrorMessage(
                    `Embedding index failed: ${err instanceof Error ? err.message : String(err)}`
                );
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('codeforge.generateInstructions', async () => {
            await chatViewProvider.runGenerateInstructions();
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('codeforge.checkForUpdates', async () => {
            await checkForAppUpdate({ context, interactive: true });
        })
    );
    scheduleStartupUpdateCheck(context);

    context.subscriptions.push(outputChannel);
    context.subscriptions.push({
        dispose: () => {
            void mcp.dispose();
            void stopOutboundMcp();
        },
    });

    // Always open the AI secondary sidebar on startup (user layout state can hide it).
    await ensureAiSidebarOpen(outputChannel);
    const retryTimers = [400, 1200, 2500].map(ms =>
        setTimeout(() => {
            void ensureAiSidebarOpen(outputChannel);
        }, ms)
    );
    context.subscriptions.push({
        dispose: () => {
            for (const t of retryTimers) {
                clearTimeout(t);
            }
        },
    });

    setOpenWithPromptHandler(async (prompt, attachments) => {
        await chatViewProvider.focus();
        if (attachments?.length) {
            chatViewProvider.addPendingAttachments(attachments);
        }
        await chatViewProvider.runTask(prompt);
    });
    context.subscriptions.push({
        dispose: () => setOpenWithPromptHandler(undefined),
    });

    // Outbound MCP after views/commands — never block activate / EH handshake.
    void startOutboundMcp(3847)
        .then(status => {
            outputChannel.appendLine(`MCP outbound: ${status.url ?? 'failed'}`);
        })
        .catch(err => {
            outputChannel.appendLine(
                `MCP outbound not started: ${err instanceof Error ? err.message : String(err)}`
            );
        });

    startAutomationScheduler(context, outputChannel);

    const api = createCodeForgeApi();
    void getContextProviderRegistry();
    return api;
}

async function ensureAiSidebarOpen(log?: vscode.OutputChannel): Promise<void> {
    try {
        await vscode.commands.executeCommand('workbench.action.focusAuxiliaryBar');
        await vscode.commands.executeCommand('codeforge.chat.focus');
    } catch (err) {
        log?.appendLine(
            `Could not open AI sidebar: ${err instanceof Error ? err.message : String(err)}`
        );
    }
}

export function deactivate() {
    outputChannel?.appendLine('CodeForge AI extension deactivated');
}

/** One-time copy of settings.json keys from opencodeide.ai → codeforge.ai */
async function migrateLegacyOpencodeideSettings(): Promise<void> {
    const legacy = vscode.workspace.getConfiguration('opencodeide.ai');
    const next = vscode.workspace.getConfiguration('codeforge.ai');
    const keys = [
        'provider',
        'apiKey',
        'model',
        'baseUrl',
        'mode',
        'autoApprove',
        'autoApproveEdits',
        'previewEdits',
        'traceLevel',
        'tabCompletion',
        'agentCheckpointSteps',
        'agentHardCap',
        'contextBudget',
    ] as const;
    for (const key of keys) {
        const inspected = next.inspect(key);
        const already =
            inspected?.globalValue !== undefined ||
            inspected?.workspaceValue !== undefined ||
            inspected?.workspaceFolderValue !== undefined;
        if (already) continue;
        const legacyInspected = legacy.inspect(key);
        const value =
            legacyInspected?.globalValue ??
            legacyInspected?.workspaceValue ??
            legacyInspected?.workspaceFolderValue;
        if (value === undefined) continue;
        if (key === 'mode') {
            try {
                await next.update(key, value, vscode.ConfigurationTarget.Global);
            } catch {
                /* registered key — skip only if the host refuses */
            }
            continue;
        }
        await writeAiPrefs({ [key]: value });
    }
}

interface ApprovalRequest {
    tool: string;
    arguments: Record<string, unknown>;
    risk: 'low' | 'medium' | 'high' | 'critical';
    reason: string;
}

interface FileChange {
    path: string;
    type: 'create' | 'modify' | 'delete' | 'rename';
    oldContent?: string;
    newContent?: string;
}

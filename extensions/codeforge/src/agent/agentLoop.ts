/**
 * Agent tool-calling loop — OpenAI-compatible chat.completions + VSCodeAIBridge.
 */

import * as path from 'path';
import * as vscode from 'vscode';
import { readAiPref } from '../settings/agentPrefs';
import { inspectFlagRefusal } from '../bridge/shellPrep';
import { VSCodeAIBridge } from '../bridge/vscodeBridge';
import { createScratchDir, isInsideScratch, removeScratchDir } from '../bridge/scratchDir';
import { resolveWorkspaceAbsolute } from '../bridge/workspaceWriteGate';
import { ApprovalDialog } from '../ui/approvalDialog';
import { DiffPreview } from '../ui/diffPreview';
import { getApprovalPolicy } from '../policy/approvalPolicy';
import { getTrace } from '../trace/traceService';
import { getMcp } from '../mcp/mcpClient';
import { mcpCallSkipsApproval } from '../mcp/mcpContract';
import { mcpCatalogRefusal } from '../mcp/mcpCatalogGate';
import {
	approvalLevelForRisk,
	getToolRegistry,
	toolNeedsApproval,
	type ToolDefinition,
	type ToolRisk,
} from './toolRegistry';
import { getAgentModeRegistry, toolVisibleInMode, type AgentModeDefinition } from './agentModes';
import { SessionStore } from '../sessions/sessionStore';
import { buildPriorAgentTranscript, isHarnessAckEcho } from './priorContext';
import {
	calibratedTokens,
	isContextOverflowError,
	parseOverflowTokens,
	updateTokenCalibration,
} from './contextOverflow';
import { buildToolSystemContract, toolDescription } from './toolContracts';
import {
	markThinkingSupported,
	resolveContractClass,
	resolveProfileForRun,
	type ContractClass,
	type ModelProfile,
} from './modelProfile';
import { promptPartBreakdown } from './promptParts';
import { applyHarnessKnobs, learnedHarnessBlock, loadHarnessArtifact } from './harnessRevision';
import { stampForProfile } from './harnessFingerprint';
import { createThinkingEscalation } from './thinkingEscalation';
import { withModelSlot } from './modelSlots';
import { withBrowserOwner } from '../browser/owner';
import { withWorkspaceBuildLock } from './workspaceBuildLock';
import { cachedLlamaSlots } from './llamaSlots';
import { normalizeToolCall, type JsonSchemaLike } from './toolCallNormalizer';
import { looksLikeXmlToolMarkup, parseXmlToolCalls } from './xmlToolCalls';
import {
	filterAnthropicToolResults,
	formatReadLedger,
	midCompactMessages,
	normalizeToolProtocolHistory,
	recentToolsForCompaction,
	softCompactToolResults,
	toWireToolArguments,
} from './toolHistory';
import {
	assembleProtocolHistory,
	fitHistoryToPromptBudget,
	textHistoryForCompaction,
	tracesForPriorContext,
	type ProtocolHistoryMessage,
} from './protocolHistory';
import { foldLegacySteerMessages, remapLegacyTurns } from '../sessions/legacySteer';
import {
	llmSamplingOptions,
	shouldDisableThinking,
	shouldEnableThinking,
	splitThinkContent,
	stripThinkBlocks,
	toolAwareMaxTokens,
	visibleToolRoundText,
	type ThinkingRoundInput,
} from './llmThinking';
// Plano A (multi-model harness, `feature/harness-multi-model`): per-family grammar recovery,
// Ajv schema repair, phantom-tool-use retry and format-aware thinking fields — ported from
// `@msf/agent-harness`. Additive: every call site below keeps its original Qwen/Hermes-shaped
// path as the fallback when a model name matches no family in `universal/defaults.json`.
import {
	batchRunsInParallel,
	finishAgentTurn,
	combineAbortSignals,
	prepareAgentRound,
	shouldRetryTransientLlm,
	steerInterruptedRound,
} from './agentLoopHooks';
import { recoverToolCalls as universalRecoverToolCalls } from './universal/families/registry';
import { repairToolCallAgainstSchema } from './universal/schemaRepair';
import {
	detectPhantomToolUse,
	shouldRetryPhantomToolUse,
	buildPhantomRetryPrompt,
	DEFAULT_PHANTOM_RETRY_CAP,
} from './universal/phantomToolUse';
import { resolveModelFamilyProfile, type ModelFamilyProfile } from './universal/modelFamily';
import { thinkingFields as universalThinkingFields } from './universal/thinkingFields';
import { StreamBuffer } from './universal/streamBuffer';
import * as lsp from '../intelligence/lspBridge';
import * as git from '../intelligence/gitTools';
import {
	StableFacts,
	emptyStableFacts,
	extractFactsFromTool,
	formatStableFactsBlock,
	mergeStableFacts,
	normalizeFacts,
} from './stableFacts';
import { buildContextPacket } from './contextPacket';
import { buildLeanContextPacket } from './leanBootstrap';
import { loadAgentsMdForPrompt } from './projectInstructions';
import {
	checksNotRunRefusal,
	checksStillGreenRefusal,
	envReadRefusal,
	evaluateGateActivation,
	invalidateStartTestsCache,
	isEnvSecretPath,
	lockedCheckCommand,
	productionWriteRefusal,
} from './acceptanceGate';
import { assistedDecision } from '../policy/assistedApproval';
import { isBlockedCommand } from '../sandbox/runtime';
import { runReviewPipeline } from './reviewPipeline';
import { retrieveSnippets, formatRetrievedBlock, ensureWorkspaceIndex } from '../intelligence/workspaceIndex';
import { getGovernanceStore } from '../governance/governanceStore';
import { GuardrailSession } from '../governance/guardrailEngine';
import { decideGates, enabledGates, getGateRegistry, type GateSession } from '../governance/gateRegistry';
import { getSkillsRules, skillsMatchingHints } from '../skills/skillsRulesLoader';
import { formatAlwaysApplyDiskRules } from '../settings/appliedCatalog';
import { applyGoalToTask } from '../sessions/sessionGoal';
import { findCustomAgent } from './customAgents';
import { buildForcedSkillSection, formatSkillCatalogForTool, resolveSkillBody } from '../skills/skillCatalog';
import { runAgentHooks } from '../hooks/hooksRunner';
import { getSessionWikiStore } from '../memory/sessionWiki';
import { learnFromShellFailure, learnFromShellSuccess, isShellNoiseFailure } from '../memory/extendedMemory';
import { getProjectWikiStore } from '../memory/projectWiki';
import {
	discoverStatusRefs,
	finishTurn,
	parseRepoSnapshot,
	retainStatusFiles,
	saveProjectStatus,
	type StatusOutcome,
} from './projectStatus';
import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);
import { getArtifactStore } from '../storage/artifacts';
import { AgentStateMachine } from './stateMachine';
import { DEFAULT_BUDGET } from '../context/engine';
import * as browser from '../browser/agent';
import { blockingRuntimeIssueLines, collectIssueLinesFromSummary } from '../browser/observe';
import { consumePendingVision } from '../browser/visionHandoff';
import * as computer from '../computer/desktop';
import {
	clearComputerGrant,
	computerInputBlockedReason,
	computerTurnGranted,
	computerUnavailableReason,
	grantComputerTurn,
	isComputerTool,
} from '../computer/guard';
import { describeSystemCall, isSystemTool, isWindowsAdminTool, systemToolApproval } from '../system/actions';
import { runSystemTool } from '../system/systemTools';
import { webDownload } from '../system/download';
import { buildKnowledgeMarkdown, knowledgePrefetchEnabled, retrieveQueryForTask } from './knowledgePrefetch';
import { toolActivityPath, toolActivityTarget } from './activityUi';
import {
	NO_VERIFICATION_NOTE,
	STALE_NONE_NOTE,
	DIAG_ONLY_FINISH_NOTE,
	planKeepGoingNote,
	todoKeepGoingNote,
	ACK_ECHO_NOTE,
	EMPTY_TURN_NOTE,
	finalReplyNote,
	LENGTH_CAP_SUMMARY_NOTE,
	lengthCapNote,
	oracleRejectNote,
	parseBlockedClaim,
	isCanvasScreenshotPunt,
	CANVAS_SCREENSHOT_BLOCKED_NOTE,
	CANVAS_SCREENSHOT_REQUIRED_NOTE,
	isUserInputPunt,
	CANVAS_INPUT_NOTE,
	luminanceGrid,
	unsupportedEvidenceNote,
	runtimeVerifyNote,
	specSelfCheckNote,
	truncatedToolJsonNote,
	CLOSED_EXPLORE_EFFECT_NOTE,
	IDENTICAL_STALL_RECOVERY,
	repeatedExploreRefusal,
	LENGTH_EXHAUSTED_PROMPT,
	MAX_STEPS_PROMPT,
	stuckWrapPrompt,
	COMPLETION_TOOL_REMINDER,
	submitUnverifiedNote,
} from './nudges';
import {
	countsAsRuntimeObserve,
	decideSubmitAndExit,
	isRuntimeObserveTool,
	isEffectfulTool,
	shouldRefuseCompletionFinish,
	shouldRefuseDiagFinish,
	shouldRefusePlanFinish,
	shouldRefuseTodoFinish,
	resolveEffectfulTools,
	shouldRequestRuntimeVerify,
	shouldRequestSpecSelfCheck,
	type SubmitExitDecision,
} from './finishGate';
import {
	applyEditPreview,
	assertionEditRefusal,
	existedBeforeTurn,
	existingTestMutationRefusal,
	listExistingTestPaths,
	missingAssertions,
	missingTestPaths,
	removedIdentifiers,
	shellRemovedTestsRefusal,
	specCheckMutationRefusal,
	type ChangedFile,
} from './mutationGuard';
import { isTestFilePath } from '../governance/guardrailEngine';
import {
	advancePlanAfterWrites,
	createInternalPlan,
	ensureScaffoldPlan,
	formatPlanForPrompt,
	looksLikeScaffoldTask,
	parseScaffoldPlanJson,
	planListsPath,
	readCurrentPlan,
	resolveCurrentPlan,
	upsertTaskPlan,
	type InternalPlan,
} from './internalPlans';
import { clipData, clipToolOutput } from './clip';
import {
	buildCompactionPrompt,
	formatVerificationLedger,
	looksLikeStructuredSummary,
	stripCheckpointForChat,
	tldrFromSummary,
	type VerificationLedger,
} from './structuredCompaction';
import { formatWorkRecordsForPrompt, recordDigest, saveWorkRecord } from './workRecords';
import { appendTranscript, transcriptPath, transcriptUsageBlock } from './transcriptLog';
import {
	formatEditorTurnContext,
	formatEnvironmentForPrompt,
	formatMcpHint,
	mcpDescriptorsDir,
	type EditorTurnContext,
} from './environmentContext';
import { searchSessions, setSessionTldr, stateDbEnabled } from '../storage/stateDb';
import { fitMemoryBlocks, memoryBlocksCharBudget } from './memoryBudget';
import { cleanupToolOutputSpill, clipWithSpill } from './toolOutputSpill';
import {
	ALREADY_READ_REFUSAL,
	canonicalizePathKey,
	invalidatePaths,
	normalizeReadRange,
	parseReadCoverage,
	rangeAlreadyReadRefusal,
	rangeStillInContext,
	readAliasesFor,
	readCoversWholeFile,
	wholeReadIntactFor,
} from './readMemory';
import { applyReadGateRemedy, createReadGateState, decideEditReadGate, decideWriteReadGate } from './readGate';
import {
	commandNotFound,
	detectOracle,
	exitCodeOf,
	formatOracleResult,
	nodeOracleFs,
	ORACLE_FILE,
	parseOracleConfig,
	runOracle,
	serializeOracleConfig,
	type OracleResult,
} from './oracle';
import { appendKindLine } from './toolFailureKind';
import { createExploreCap, EXPLORE_CAP_REFUSAL, exploreCapEnabled } from './exploreCap';
import { compactTokenThreshold, completionCapForBudget } from './compactThresholds';
import { readPromptCacheUsage, formatPromptCacheTrace } from './promptCacheUsage';
import { anthropicSystemBlocks, anthropicToolsWithCache, openAiCompatCacheHints } from './cacheHints';
import {
	asProtocolHistory,
	compactTailStart,
	formatVariableTail,
	historyWithoutSystem,
	prefixMatches,
	prefixMode,
	promptHistoryFromUnknown,
	rebuildAfterCompact,
	stampThinkTagOnLastUser,
	stripThinkSwitchTag,
	type SessionPromptPrefix,
} from './sessionPrefix';
import {
	outboundMessages,
	outboundPrefixContinues,
	snapshotOutboundPrefix,
	type OutboundPrefixSnapshot,
} from './outboundPrefix';
import { createSearchRepeatState, SEARCH_PATH_REPEAT_REFUSAL } from './searchRepeat';
import { exploreStepBudget, formatSubagentReport } from './exploreMode';
import { detectWorkspaceStacks, filterToolsForStacks, workspaceHasBuildMarkers } from './stackMarkers';
import {
	ASK_ALLOWED_TOOLS,
	buildDotnetCommand,
	currentPhase,
	DOTNET_TOOL,
	EXPLORE_ALLOWED_TOOLS,
	isPartialRewrite,
	isStatusQuestion,
	PLAN_ALLOWED_TOOLS,
	profileForTurn,
	toolNamesFor,
	type AgentPhase,
} from './toolsets';
import { agentToolGroups, filterToolsByProfile } from './toolPermissions';
import {
	createLoopDetector,
	hashResult,
	isExploreToolName,
	isNoEffectRound,
	resolveConsecutiveMistakeLimit,
	resolveStallThreshold,
	dropExploreTools,
	shouldRecoverIdenticalStall,
	shouldRecoverNoEffect,
	shouldStopNoEffect,
} from './loopDetector';
import {
	applyCoachReply,
	appendRoundResult,
	coachTaskPrompt,
	collectLockablePaths,
	denyExperimentMutation,
	isLockableCheckPath,
	pathsTouchedByTool,
	experimentSystemHint,
	featureKeyFromLock,
	lockedScorePaths,
	readChecksLock,
	readHabitsFile,
	readRoundResults,
	shouldRunCoach,
	writeChecksLock,
	type ChecksLock,
} from './experimentLoop';
import { formatLessonItem, getExtendedLessons, lessonsForCommand } from '../memory/extendedMemory';
import { EditJournal, createSubRunJournal, getEditJournal } from './editJournal';
import { decideGoalClose, judgeRequestsReopen } from './goalEvidence';
import { releasePathLeases } from './pathLease';
import { beginAgentTurn, endAgentTurn } from '../intelligence/embeddingGate';
import { webFetch, webSearch } from './webTools';
import { formatTodos, getTodos, writeTodos } from './todoStore';
import { awaitBgShell, formatBgStart, getBgJob, startBgShell } from './bgShell';
import { editNotebook } from './notebookTool';
import { canvasWrite, generateImage, voiceStatus } from './mediaTools';

/** Oracle result plus the cookbook fix for each error code present (only those). */
export function oracleNote(result: OracleResult, reason: string): string {
	const hints = result.ok
		? []
		: getSkillsRules()
				.cookbookHints(result.errors.map(e => e.code))
				.slice(0, 6);
	return (
		formatOracleResult(result, reason) +
		(hints.length ? `\n\nKnown fixes:\n${hints.map(h => `- ${h}`).join('\n')}` : '')
	);
}
import { applyEdit, bestSimilarScore, closestWindow, numberedExcerpt, readLinePrefixStripped } from './editTool';
import { applyPatchHunk, mutationSurface, parsePatch, pathsRequiringRead, type MutationSurface } from './applyPatch';

function dotnetCommandLine(args: Record<string, unknown>): string {
	const built = buildDotnetCommand(args);
	return 'command' in built ? built.command : '';
}

// Note: subagent is inlined via recursive runAgentWithTools — no separate import (avoids cycles).

const MUTATING = new Set([
	'write',
	'edit',
	'apply_patch',
	'dotnet',
	'delete',
	'rename',
	'shell',
	'wiki_write',
	'wiki_fact',
	'browser_navigate',
	'browser_click',
	'browser_type',
	'browser_hover',
	'browser_key',
	'browser_mouse',
	'browser_tabs',
	'computer_screenshot',
	'computer_click',
	'computer_type',
	'computer_key',
	'computer_scroll',
	'computer_move',
	'computer_drag',
	'computer_hotkey',
	'computer_ocr',
	'computer_find_image',
	'web_download',
	'git_add',
	'git_commit',
	'git_push',
	'gh_pr_create',
	'edit_notebook',
	'generate_image',
	'canvas_write',
]);

/** Name-only view (parallel batching). The per-call system approval uses the action. */
function agentToolNeedsUserApproval(name: string): boolean {
	if (MUTATING.has(name)) return true;
	if (isSystemTool(name)) return true;
	const reg = getToolRegistry().get(name);
	if (reg && toolNeedsApproval(reg)) return true;
	if (name === 'mcp_call') {
		const pseudo: Pick<ToolDefinition, 'risk' | 'requiresApproval'> = {
			risk: riskForAgentTool(name),
		};
		return toolNeedsApproval(pseudo);
	}
	return false;
}

const READONLY_TOOLS = new Set([
	'read',
	'list',
	'search',
	'search_history',
	'retrieve',
	'diagnostics',
	'symbols',
	'references',
	'definition',
	'git_status',
	'git_diff',
	'git_log',
	'git_commit_msg',
	'git_blame',
	'git_conflicts',
	'open',
	'wiki_read',
	'wiki_search',
	'wiki_facts',
	'browser_snapshot',
	'skill',
	'web_search',
	'web_fetch',
	'await_shell',
	'todo_write',
	'submit_and_exit',
	'voice_status',
]);

function normalizeShellCommand(cmd: string): string {
	return cmd.replace(/\r\n/g, '\n').replace(/\\/g, '/').replace(/\s+/g, ' ').trim().toLowerCase();
}

/** Strip Unix pipes that break on Windows cmd.exe; return cleaned command + note. */
export function stripUnixPipes(command: string): { command: string; note?: string } {
	const cleaned = command.replace(/\s*\|\s*(tail|head|grep)\b[^|&;]*/gi, '').trim();
	if (cleaned === command.trim()) return { command: command.trim() };
	return {
		command: cleaned,
		note: 'Removed Unix pipe (tail/head/grep) — shell is cmd.exe on Windows.',
	};
}

function annotateRetrieveWithReadMemory(
	output: string,
	readPathsSeen: Set<string>,
	readMaxEnd: Map<string, number>
): string {
	if (!output.startsWith('### RETRIEVED') || !readPathsSeen.size) return output;
	return output.replace(/^####\s+(\S+):(\d+)/gm, (full, filePath: string, _line: string) => {
		const key = canonicalizePathKey(filePath);
		const alt = key.startsWith('docs/') ? key.slice(5) : `docs/${key}`;
		const seen = readPathsSeen.has(key) || readPathsSeen.has(alt);
		if (!seen) return full;
		const end = readMaxEnd.get(key) ?? readMaxEnd.get(alt);
		return `${full} (already read${end ? ` ~L${end}` : ''} — prefer acting)`;
	});
}

function simpleHash(text: string): string {
	let h = 0;
	for (let i = 0; i < text.length; i++) {
		h = (h * 31 + text.charCodeAt(i)) | 0;
	}
	return (h >>> 0).toString(36);
}

function toolFingerprint(name: string, args: Record<string, unknown>): string {
	const normalized: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(args)) {
		if (typeof v === 'string' && (k === 'path' || k === 'oldPath' || k === 'newPath')) {
			normalized[k] = v.replace(/\\/g, '/').replace(/\/+/g, '/').toLowerCase();
		} else if (name === 'shell' && k === 'command' && typeof v === 'string') {
			normalized[k] = normalizeShellCommand(v);
		} else if (k === 'content' && typeof v === 'string') {
			// Avoid fingerprinting full file bodies — path + size/hash is enough for repeats.
			normalized[k] = `len:${v.length}:h:${simpleHash(v)}`;
		} else {
			normalized[k] = v;
		}
	}
	return `${name}:${JSON.stringify(normalized)}`;
}

/** Target context window (tokens). Prefer the live server value passed as numCtx. */
function getContextBudget(override?: number): number {
	if (typeof override === 'number' && override >= 2048) {
		return Math.floor(override);
	}
	const n = readAiPref<number>('contextBudget', 32768);
	return n && n >= 2048 ? n : 32768;
}

/** Reserve completion headroom so prompt + max_tokens cannot exceed numCtx. */
function outputTokenReserve(budget: number, maxTokens = 8192): number {
	return Math.max(Math.floor(budget * 0.25), Math.min(maxTokens, Math.floor(budget * 0.4)));
}

/** Effective prompt budget after reserving space for the completion. */
export function promptTokenBudget(budget: number, maxTokens = 8192): number {
	return Math.max(2048, budget - outputTokenReserve(budget, maxTokens));
}

function completionMaxTokens(budget: number): number {
	return completionCapForBudget(budget);
}

export function toolResultCharCap(budget: number, leanExplore = false): number {
	const usable = promptTokenBudget(budget);
	const soft = Math.floor(usable * 0.16);
	const ceiling = leanExplore ? 3500 : budget >= 32000 ? 8000 : budget >= 16000 ? 5500 : 3500;
	return Math.min(ceiling, Math.max(leanExplore ? 1500 : 2000, soft));
}

/** Chars for prior-turn continuity — keep light (Cursor-style), not a second repo dump. */
function activeTranscriptFile(opts: AgentLoopOptions): string | undefined {
	const id = opts.transcriptKey || opts.sessionId;
	if (!opts.workspaceRoot || !id) return undefined;
	return transcriptPath(opts.workspaceRoot, id);
}

function priorTranscriptCharBudget(budget: number): number {
	const target = Math.floor(budget * 0.2);
	const ceiling = budget >= 32000 ? 4500 : budget >= 16000 ? 3200 : 2000;
	return Math.min(ceiling, Math.max(1200, target));
}

/** Soft cap for CONTEXT PACKET assembly (tokens). Full num_ctx is for the live chat, not one dump. */
function contextPacketTokenBudget(budget: number): number {
	return Math.min(4_000, Math.max(2000, Math.floor(promptTokenBudget(budget) * 0.18)));
}

/** Extra fields for Ollama-compatible gateways (ignored if unsupported). */
function llmContextOptions(budget: number): Record<string, unknown> {
	return {
		options: { num_ctx: budget },
		num_ctx: budget,
	};
}

function requestCacheHints(opts: AgentLoopOptions): Record<string, unknown> {
	const slots = opts.serverId && opts.model ? cachedLlamaSlots(opts.serverId, opts.model) : undefined;
	return openAiCompatCacheHints({
		provider: opts.provider,
		baseUrl: opts.baseUrl,
		sessionId: opts.sessionId ?? undefined,
		model: opts.model,
		llamaSlotsKnown: !!slots,
		llamaParallel: slots?.parallel,
	});
}

/** OpenAI-compat JSON mode — ignored by servers that do not support it. */
function llmJsonOptions(forceJson?: boolean): Record<string, unknown> {
	if (!forceJson) return {};
	return {
		response_format: { type: 'json_object' },
	};
}

export const AGENT_TOOLS = [
	{
		type: 'function' as const,
		function: {
			name: 'read',
			description: toolDescription('read'),
			parameters: {
				type: 'object',
				properties: {
					path: { type: 'string' },
					startLine: {
						type: 'number',
						description: '1-based start line (default 1)',
					},
					limit: {
						type: 'number',
						description:
							'Line count for one range (minimum 80). Omit to read the whole file. A smaller limit is ignored. Use only after the tool says the file exceeds the character cap.',
					},
					offset: {
						type: 'number',
						description: 'Alias for startLine',
					},
					endLine: {
						type: 'number',
						description: 'Optional inclusive end line (alternative to limit)',
					},
				},
				required: ['path'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'write',
			description: toolDescription('write'),
			parameters: {
				type: 'object',
				properties: {
					path: { type: 'string' },
					content: {
						type: 'string',
						description: 'Complete file body.',
					},
				},
				required: ['path', 'content'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'edit',
			description: toolDescription('edit'),
			parameters: {
				type: 'object',
				properties: {
					path: { type: 'string', description: 'Workspace-relative path' },
					old_string: {
						type: 'string',
						description:
							'Exact text currently on disk, copied from a read this turn — omit numbered prefixes like "  12|"',
					},
					new_string: {
						type: 'string',
						description: 'Replacement text (must differ from old_string)',
					},
					replace_all: {
						type: 'boolean',
						description: 'Replace every occurrence (default false)',
					},
				},
				required: ['path', 'old_string', 'new_string'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'apply_patch',
			description: toolDescription('apply_patch'),
			parameters: {
				type: 'object',
				properties: {
					path: {
						type: 'string',
						description: 'Optional single-file path when the patch body omits *** Update File',
					},
					patch: {
						type: 'string',
						description: 'Full patch text (*** Begin Patch … *** End Patch)',
					},
					patchText: {
						type: 'string',
						description: 'Alias for patch',
					},
				},
				required: ['patch'],
			},
		},
	},
	DOTNET_TOOL,
	{
		type: 'function' as const,
		function: {
			name: 'set_verify_command',
			description: toolDescription('set_verify_command'),
			parameters: {
				type: 'object',
				properties: {
					commands: {
						type: 'array',
						items: { type: 'string' },
						description: 'Shell commands run in order from the workspace root (e.g. build, then test).',
					},
					none: {
						type: 'string',
						description: 'Instead of commands: why this project has no automated build or test.',
					},
				},
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'list',
			description: toolDescription('list'),
			parameters: {
				type: 'object',
				properties: {
					path: { type: 'string' },
					recursive: {
						type: 'boolean',
						description: 'Optional shallow recursion (capped).',
					},
				},
				required: ['path'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'search',
			description: toolDescription('search'),
			parameters: {
				type: 'object',
				properties: {
					pattern: { type: 'string' },
					path: { type: 'string' },
				},
				required: ['pattern'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'search_history',
			description: toolDescription('search_history'),
			parameters: {
				type: 'object',
				properties: {
					query: { type: 'string' },
					limit: { type: 'number' },
				},
				required: ['query'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'retrieve',
			description: toolDescription('retrieve'),
			parameters: {
				type: 'object',
				properties: {
					query: { type: 'string' },
					k: { type: 'number', description: 'Max snippets (default 6)' },
				},
				required: ['query'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'delete',
			description: toolDescription('delete'),
			parameters: {
				type: 'object',
				properties: { path: { type: 'string' } },
				required: ['path'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'rename',
			description: toolDescription('rename'),
			parameters: {
				type: 'object',
				properties: {
					oldPath: { type: 'string' },
					newPath: { type: 'string' },
				},
				required: ['oldPath', 'newPath'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'open',
			description: toolDescription('open'),
			parameters: {
				type: 'object',
				properties: { path: { type: 'string' } },
				required: ['path'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'shell',
			description: toolDescription('shell'),
			parameters: {
				type: 'object',
				properties: {
					command: { type: 'string', description: 'Command to run' },
					description: {
						type: 'string',
						description: 'Short sentence of what this command does, shown on the chat card',
					},
					background: {
						type: 'boolean',
						description: 'If true, start in background and return a job id',
					},
					block_until_ms: {
						type: 'number',
						description: 'Optional max wait before treating as background (ms)',
					},
				},
				required: ['command'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'await_shell',
			description: toolDescription('await_shell'),
			parameters: {
				type: 'object',
				properties: {
					id: { type: 'string' },
					pattern: { type: 'string', description: 'Regex matched against stdout/stderr' },
					block_until_ms: { type: 'number', description: 'Max wait ms (default 30000)' },
				},
				required: ['id'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'web_search',
			description: toolDescription('web_search'),
			parameters: {
				type: 'object',
				properties: {
					query: { type: 'string' },
					max_results: { type: 'number' },
				},
				required: ['query'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'web_fetch',
			description: toolDescription('web_fetch'),
			parameters: {
				type: 'object',
				properties: {
					url: { type: 'string' },
					max_chars: { type: 'number' },
				},
				required: ['url'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'todo_write',
			description: toolDescription('todo_write'),
			parameters: {
				type: 'object',
				properties: {
					todos: {
						type: 'array',
						items: {
							type: 'object',
							properties: {
								id: { type: 'string' },
								content: { type: 'string' },
								status: {
									type: 'string',
									description: 'pending | in_progress | completed | cancelled',
								},
							},
							required: ['content'],
						},
					},
					merge: {
						type: 'boolean',
						description: 'Merge into existing todos (default true)',
					},
				},
				required: ['todos'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'submit_and_exit',
			description: toolDescription('submit_and_exit'),
			parameters: {
				type: 'object',
				properties: {
					summary: {
						type: 'string',
						description: 'Short summary of what was done',
					},
					verified: {
						type: 'boolean',
						description:
							'true only when tool output shows requirements are met (oracle green or recorded none, and the last local After-state has no console/page errors)',
					},
				},
				required: ['summary', 'verified'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'git_add',
			description: toolDescription('git_add'),
			parameters: {
				type: 'object',
				properties: {
					paths: { type: 'array', items: { type: 'string' } },
				},
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'git_commit',
			description: toolDescription('git_commit'),
			parameters: {
				type: 'object',
				properties: { message: { type: 'string' } },
				required: ['message'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'git_push',
			description: toolDescription('git_push'),
			parameters: {
				type: 'object',
				properties: {
					set_upstream: { type: 'boolean' },
					remote: { type: 'string' },
					branch: { type: 'string' },
				},
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'gh_pr_create',
			description: toolDescription('gh_pr_create'),
			parameters: {
				type: 'object',
				properties: {
					title: { type: 'string' },
					body: { type: 'string' },
					base: { type: 'string' },
					draft: { type: 'boolean' },
				},
				required: ['title', 'body'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'edit_notebook',
			description: toolDescription('edit_notebook'),
			parameters: {
				type: 'object',
				properties: {
					path: { type: 'string' },
					cell_index: { type: 'number' },
					new_source: { type: 'string' },
					cell_language: { type: 'string' },
					is_new_cell: { type: 'boolean' },
				},
				required: ['path', 'cell_index', 'new_source'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'generate_image',
			description: toolDescription('generate_image'),
			parameters: {
				type: 'object',
				properties: {
					prompt: { type: 'string' },
					filename: { type: 'string' },
				},
				required: ['prompt'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'canvas_write',
			description: toolDescription('canvas_write'),
			parameters: {
				type: 'object',
				properties: {
					id: { type: 'string' },
					title: { type: 'string' },
					content: { type: 'string' },
					format: { type: 'string', description: 'md | html' },
				},
				required: ['id', 'title', 'content'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'voice_status',
			description: toolDescription('voice_status'),
			parameters: { type: 'object', properties: {} },
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'diagnostics',
			description: toolDescription('diagnostics'),
			parameters: {
				type: 'object',
				properties: { path: { type: 'string' } },
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'symbols',
			description: toolDescription('symbols'),
			parameters: {
				type: 'object',
				properties: {
					path: { type: 'string', description: 'File path for document symbols' },
					query: { type: 'string', description: 'Workspace symbol query' },
				},
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'references',
			description: toolDescription('references'),
			parameters: {
				type: 'object',
				properties: {
					path: { type: 'string' },
					line: { type: 'number' },
					character: { type: 'number' },
				},
				required: ['path', 'line'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'definition',
			description: toolDescription('definition'),
			parameters: {
				type: 'object',
				properties: {
					path: { type: 'string' },
					line: { type: 'number' },
					character: { type: 'number' },
				},
				required: ['path', 'line'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'git_status',
			description: toolDescription('git_status'),
			parameters: { type: 'object', properties: {} },
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'git_diff',
			description: toolDescription('git_diff'),
			parameters: {
				type: 'object',
				properties: { path: { type: 'string' } },
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'git_log',
			description: toolDescription('git_log'),
			parameters: {
				type: 'object',
				properties: { count: { type: 'number' } },
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'git_commit_msg',
			description: toolDescription('git_commit_msg'),
			parameters: { type: 'object', properties: {} },
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'git_blame',
			description: toolDescription('git_blame'),
			parameters: {
				type: 'object',
				properties: {
					path: { type: 'string' },
					startLine: { type: 'number' },
					endLine: { type: 'number' },
				},
				required: ['path'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'git_conflicts',
			description: toolDescription('git_conflicts'),
			parameters: {
				type: 'object',
				properties: { path: { type: 'string' } },
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'wiki_read',
			description: toolDescription('wiki_read'),
			parameters: {
				type: 'object',
				properties: { id: { type: 'string' } },
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'wiki_write',
			description: toolDescription('wiki_write'),
			parameters: {
				type: 'object',
				properties: {
					id: { type: 'string' },
					title: { type: 'string' },
					content: { type: 'string' },
					category: { type: 'string' },
				},
				required: ['id', 'title', 'content'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'wiki_search',
			description: toolDescription('wiki_search'),
			parameters: {
				type: 'object',
				properties: { query: { type: 'string' } },
				required: ['query'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'wiki_fact',
			description: toolDescription('wiki_fact'),
			parameters: {
				type: 'object',
				properties: {
					key: { type: 'string' },
					value: { type: 'string' },
					reason: { type: 'string' },
				},
				required: ['key', 'value'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'wiki_facts',
			description: toolDescription('wiki_facts'),
			parameters: { type: 'object', properties: {} },
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'update_status',
			description: toolDescription('update_status'),
			parameters: {
				type: 'object',
				properties: {
					objective: { type: 'string', description: 'What the current work is trying to do' },
					stoppedAt: { type: 'string', description: 'Where the work stopped, in one or two sentences' },
					next: { type: 'string', description: 'The next concrete step' },
					blockers: { type: 'string', description: 'What is blocking progress, if anything' },
					files: {
						type: 'array',
						items: { type: 'string' },
						description: 'Paths touched or still relevant',
					},
				},
				required: ['objective', 'stoppedAt', 'next'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'think',
			description: toolDescription('think'),
			parameters: {
				type: 'object',
				properties: {
					thought: {
						type: 'string',
						description: 'Reasoning about the next action. No side effects.',
					},
				},
				required: ['thought'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'browser_navigate',
			description: toolDescription('browser_navigate'),
			parameters: {
				type: 'object',
				properties: { url: { type: 'string' } },
				required: ['url'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'browser_snapshot',
			description: toolDescription('browser_snapshot'),
			parameters: { type: 'object', properties: {} },
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'browser_click',
			description: toolDescription('browser_click'),
			parameters: {
				type: 'object',
				properties: { selector: { type: 'string' } },
				required: ['selector'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'browser_type',
			description: toolDescription('browser_type'),
			parameters: {
				type: 'object',
				properties: {
					selector: { type: 'string' },
					text: { type: 'string' },
				},
				required: ['selector', 'text'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'browser_screenshot',
			description: toolDescription('browser_screenshot'),
			parameters: { type: 'object', properties: {} },
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'browser_hover',
			description: toolDescription('browser_hover'),
			parameters: {
				type: 'object',
				properties: { selector: { type: 'string' } },
				required: ['selector'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'browser_key',
			description: toolDescription('browser_key'),
			parameters: {
				type: 'object',
				properties: {
					key: { type: 'string', description: 'Enter, Space, Escape, ArrowUp, or a character such as w' },
					action: { type: 'string', description: 'press | down | up | hold' },
					times: { type: 'number', description: 'Repeat press. Max 30.' },
					hold_ms: {
						type: 'number',
						description: 'Hold duration when action is hold. Default 200, max 3000.',
					},
				},
				required: ['key'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'browser_mouse',
			description: toolDescription('browser_mouse'),
			parameters: {
				type: 'object',
				properties: {
					action: { type: 'string', description: 'click | move | down | up | drag | wheel' },
					x: { type: 'number' },
					y: { type: 'number' },
					to_x: { type: 'number' },
					to_y: { type: 'number' },
					button: { type: 'string', description: 'left | right | middle' },
					dx: { type: 'number' },
					dy: { type: 'number' },
				},
				required: ['action', 'x', 'y'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'browser_tabs',
			description: toolDescription('browser_tabs'),
			parameters: {
				type: 'object',
				properties: {
					action: { type: 'string', description: 'list | new | switch | close' },
					id: { type: 'string' },
				},
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'computer_screenshot',
			description: toolDescription('computer_screenshot'),
			parameters: { type: 'object', properties: {} },
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'computer_click',
			description: toolDescription('computer_click'),
			parameters: {
				type: 'object',
				properties: {
					x: { type: 'number' },
					y: { type: 'number' },
					button: { type: 'string', enum: ['left', 'right', 'middle'] },
					double: { type: 'boolean', description: 'Double-click' },
				},
				required: ['x', 'y'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'computer_drag',
			description: toolDescription('computer_drag'),
			parameters: {
				type: 'object',
				properties: {
					x1: { type: 'number' },
					y1: { type: 'number' },
					x2: { type: 'number' },
					y2: { type: 'number' },
					button: { type: 'string', enum: ['left', 'right', 'middle'] },
				},
				required: ['x1', 'y1', 'x2', 'y2'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'computer_hotkey',
			description: toolDescription('computer_hotkey'),
			parameters: {
				type: 'object',
				properties: { keys: { type: 'string', description: 'Chord such as ctrl+shift+esc or win+r' } },
				required: ['keys'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'computer_find_image',
			description: toolDescription('computer_find_image'),
			parameters: {
				type: 'object',
				properties: {
					path: { type: 'string', description: 'PNG, BMP or JPG of the element to find' },
					x: { type: 'number' },
					y: { type: 'number' },
					width: { type: 'number' },
					height: { type: 'number' },
					min_score: { type: 'number', description: '0-1, default 0.9. Below this the result is No match.' },
				},
				required: ['path'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'computer_ocr',
			description: toolDescription('computer_ocr'),
			parameters: {
				type: 'object',
				properties: {
					x: { type: 'number' },
					y: { type: 'number' },
					width: { type: 'number' },
					height: { type: 'number' },
					find: { type: 'string', description: 'Return only lines containing this text, with click points' },
				},
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'computer_move',
			description: toolDescription('computer_move'),
			parameters: {
				type: 'object',
				properties: { x: { type: 'number' }, y: { type: 'number' } },
				required: ['x', 'y'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'computer_type',
			description: toolDescription('computer_type'),
			parameters: {
				type: 'object',
				properties: { text: { type: 'string' } },
				required: ['text'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'computer_key',
			description: toolDescription('computer_key'),
			parameters: {
				type: 'object',
				properties: { key: { type: 'string', description: 'SendKeys token, e.g. {ENTER}' } },
				required: ['key'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'computer_scroll',
			description: toolDescription('computer_scroll'),
			parameters: {
				type: 'object',
				properties: { dy: { type: 'number', description: 'Wheel notches. Positive is up.' } },
				required: ['dy'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'web_download',
			description: toolDescription('web_download'),
			parameters: {
				type: 'object',
				properties: {
					url: { type: 'string' },
					path: { type: 'string', description: 'Workspace-relative target file' },
					max_mb: { type: 'number' },
					overwrite: { type: 'boolean' },
				},
				required: ['url', 'path'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'process',
			description: toolDescription('process'),
			parameters: {
				type: 'object',
				properties: {
					action: { type: 'string', enum: ['list', 'kill', 'set_priority'] },
					name: { type: 'string', description: 'Process name (without .exe)' },
					pid: { type: 'number' },
					all: { type: 'boolean', description: 'kill every process matching name' },
					priority: { type: 'string', enum: ['Idle', 'BelowNormal', 'Normal', 'AboveNormal', 'High'] },
					sort: { type: 'string', enum: ['memory', 'cpu'] },
					limit: { type: 'number' },
				},
				required: ['action'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'system_monitor',
			description: toolDescription('system_monitor'),
			parameters: {
				type: 'object',
				properties: {
					action: { type: 'string', enum: ['snapshot', 'event_log'] },
					samples: { type: 'number' },
					interval_ms: { type: 'number' },
					log: { type: 'string' },
					level: {
						type: 'string',
						description: 'critical | error | warning | information (comma-separated for several)',
					},
					since_minutes: { type: 'number' },
					provider: { type: 'string' },
					max: { type: 'number' },
				},
				required: ['action'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'clipboard',
			description: toolDescription('clipboard'),
			parameters: {
				type: 'object',
				properties: {
					action: { type: 'string', enum: ['read', 'write'] },
					text: { type: 'string' },
				},
				required: ['action'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'notify_user',
			description: toolDescription('notify_user'),
			parameters: {
				type: 'object',
				properties: {
					message: { type: 'string' },
					title: { type: 'string' },
					level: { type: 'string', enum: ['info', 'warning', 'error'] },
					tray: { type: 'boolean' },
				},
				required: ['message'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'ask_user',
			description: toolDescription('ask_user'),
			parameters: {
				type: 'object',
				properties: {
					question: { type: 'string' },
					options: { type: 'array', items: { type: 'string' } },
					multiple: { type: 'boolean' },
					allow_free_text: { type: 'boolean' },
				},
				required: ['question'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'registry',
			description: toolDescription('registry'),
			parameters: {
				type: 'object',
				properties: {
					action: {
						type: 'string',
						enum: ['read', 'list', 'write', 'create_key', 'delete_value', 'delete_key'],
					},
					path: { type: 'string', description: 'e.g. HKCU\\Software\\MyApp' },
					name: { type: 'string', description: 'Value name; "(default)" for the default value' },
					value: {
						type: 'string',
						description:
							'Value as text: number for DWord/QWord, newline-separated for MultiString, hex ("01 ab") for Binary',
					},
					type: {
						type: 'string',
						enum: ['String', 'ExpandString', 'DWord', 'QWord', 'MultiString', 'Binary'],
					},
				},
				required: ['action', 'path'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'service',
			description: toolDescription('service'),
			parameters: {
				type: 'object',
				properties: {
					action: {
						type: 'string',
						enum: ['list', 'status', 'start', 'stop', 'restart', 'set_startup'],
					},
					name: { type: 'string', description: 'Service name (not display name)' },
					filter: { type: 'string' },
					status: { type: 'string', enum: ['running', 'stopped'] },
					startup_type: { type: 'string', enum: ['Automatic', 'Manual', 'Disabled'] },
					force: { type: 'boolean' },
					limit: { type: 'number' },
				},
				required: ['action'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'scheduled_task',
			description: toolDescription('scheduled_task'),
			parameters: {
				type: 'object',
				properties: {
					action: {
						type: 'string',
						enum: ['list', 'get', 'create', 'delete', 'run', 'enable', 'disable'],
					},
					name: { type: 'string' },
					path: { type: 'string', description: 'Task folder, default \\' },
					filter: { type: 'string' },
					include_microsoft: { type: 'boolean' },
					command: { type: 'string' },
					arguments: { type: 'string' },
					working_directory: { type: 'string' },
					description: { type: 'string' },
					trigger: { type: 'string', enum: ['once', 'daily', 'weekly', 'logon', 'startup'] },
					at: { type: 'string', description: '"HH:mm" or "YYYY-MM-DDTHH:mm"' },
					days_of_week: { type: 'array', items: { type: 'string' } },
					run_level: { type: 'string', enum: ['limited', 'highest'] },
					replace: { type: 'boolean' },
				},
				required: ['action'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'package',
			description: toolDescription('package'),
			parameters: {
				type: 'object',
				properties: {
					action: {
						type: 'string',
						enum: ['search', 'list', 'show', 'list_upgrades', 'install', 'uninstall', 'upgrade'],
					},
					manager: { type: 'string', enum: ['winget', 'choco', 'msi'] },
					id: {
						type: 'string',
						description: 'winget id (Git.Git), Chocolatey id, or MSI product code {GUID}',
					},
					query: { type: 'string' },
					path: { type: 'string', description: 'msi: path to the .msi file' },
					properties: {
						type: 'array',
						items: { type: 'string' },
						description: 'msi public properties, each NAME=VALUE',
					},
					version: { type: 'string' },
					scope: { type: 'string', enum: ['user', 'machine'] },
					source: { type: 'string' },
				},
				required: ['action'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'windows_account',
			description: toolDescription('windows_account'),
			parameters: {
				type: 'object',
				properties: {
					action: {
						type: 'string',
						enum: [
							'list_users',
							'list_groups',
							'group_members',
							'create_user',
							'delete_user',
							'enable_user',
							'disable_user',
							'add_to_group',
							'remove_from_group',
						],
					},
					user: { type: 'string' },
					group: { type: 'string' },
					full_name: { type: 'string' },
					description: { type: 'string' },
				},
				required: ['action'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'run_elevated',
			description: toolDescription('run_elevated'),
			parameters: {
				type: 'object',
				properties: {
					command: { type: 'string' },
					cwd: { type: 'string' },
					timeout_ms: { type: 'number' },
				},
				required: ['command'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'delegate_task',
			description: toolDescription('delegate_task'),
			parameters: {
				type: 'object',
				properties: {
					task: { type: 'string' },
					context: { type: 'string' },
					mode: {
						type: 'string',
						description:
							'explore | general | plan | bugbot | security-review | custom agent name (default general)',
					},
					thoroughness: {
						type: 'string',
						description: 'explore only: quick | medium | very thorough (default medium)',
					},
				},
				required: ['task'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'mcp_call',
			description: toolDescription('mcp_call'),
			parameters: {
				type: 'object',
				properties: {
					tool: { type: 'string' },
					arguments: { type: 'object' },
				},
				required: ['tool'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'create_goal',
			description: toolDescription('create_goal'),
			parameters: {
				type: 'object',
				properties: {
					text: { type: 'string' },
				},
				required: ['text'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'update_goal',
			description: toolDescription('update_goal'),
			parameters: {
				type: 'object',
				properties: {
					action: { type: 'string', description: 'done | replace' },
					text: { type: 'string' },
				},
				required: ['action'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'rename_chat',
			description: toolDescription('rename_chat'),
			parameters: {
				type: 'object',
				properties: {
					title: { type: 'string' },
				},
				required: ['title'],
			},
		},
	},
	{
		type: 'function' as const,
		function: {
			name: 'skill',
			description: toolDescription('skill'),
			parameters: {
				type: 'object',
				properties: {
					name: {
						type: 'string',
						description: 'Skill id or title from the catalog',
					},
				},
				required: ['name'],
			},
		},
	},
];

const AGENT_TOOL_NAMES = new Set(AGENT_TOOLS.map(t => t.function.name));

function allAgentToolNames(mode: AgentModeDefinition | undefined, stacks: ReadonlySet<string>): string[] {
	const registry = getToolRegistry();
	const ext = registry
		.list()
		.filter(t => toolVisibleInMode(t, mode))
		.map(t => t.name);
	return filterToolsForStacks([...new Set([...AGENT_TOOL_NAMES, ...ext])], stacks);
}

function toolsForRound(
	activeToolNames: Set<string>,
	mode?: AgentModeDefinition,
	modelId?: string,
	/** Frozen at run start so the tools array stays byte-identical across rounds. */
	skillCatalog?: string,
	shellCmdExeHints = true,
	/** The run's workspace: search_history reads this workspace's sessions only. */
	_historyRoot?: string,
	contractClass: ContractClass = 'weak',
	surface: MutationSurface = 'edit-write'
): typeof AGENT_TOOLS {
	const registry = getToolRegistry();
	const catalog = skillCatalog ?? formatSkillCatalogForTool();
	const patchOnly = surface === 'patch-only';
	const hidePatch = surface === 'edit-write';
	const descKnobs = { shellCmdExeHints, contractClass };
	const native = AGENT_TOOLS.filter(t => {
		if (!activeToolNames.has(t.function.name)) return false;
		// patch-only (gpt): apply_patch, hide edit/write. edit-write: hide patch. edit-write-patch: all three.
		if (patchOnly && (t.function.name === 'edit' || t.function.name === 'write')) return false;
		if (hidePatch && t.function.name === 'apply_patch') return false;
		return true;
	}).map(t => {
		if (t.function.name === 'shell') {
			return {
				...t,
				function: {
					...t.function,
					description: toolDescription('shell', descKnobs),
				},
			} as (typeof AGENT_TOOLS)[number];
		}
		if (t.function.name === 'read' || t.function.name === 'write' || t.function.name === 'edit') {
			return {
				...t,
				function: {
					...t.function,
					description: toolDescription(t.function.name, descKnobs),
				},
			} as (typeof AGENT_TOOLS)[number];
		}
		if (t.function.name !== 'skill') return t;
		return {
			type: 'function' as const,
			function: {
				name: 'skill',
				description: [
					'Load a playbook/skill by id or title when you need domain conventions or a workflow.',
					'Available skills:',
					catalog,
				].join('\n'),
				parameters: {
					type: 'object',
					properties: {
						name: {
							type: 'string',
							description: 'Skill id or title from the catalog',
						},
					},
					required: ['name'],
				},
			},
		} as (typeof AGENT_TOOLS)[number];
	});
	const ext = registry.toOpenAiTools().filter(t => {
		if (!activeToolNames.has(t.function.name) || AGENT_TOOL_NAMES.has(t.function.name)) return false;
		const def = registry.get(t.function.name);
		return def ? toolVisibleInMode(def, mode) : false;
	});
	return [...native, ...(ext as unknown as typeof AGENT_TOOLS)];
}

function riskForAgentTool(name: string): ToolRisk {
	const ext = getToolRegistry().get(name);
	if (ext && !AGENT_TOOL_NAMES.has(name)) return ext.risk;
	if (READONLY_TOOLS.has(name) || name === 'update_status') return 'read';
	if (name === 'shell' || name === 'dotnet' || name === 'set_verify_command') return 'shell';
	if (isWindowsAdminTool(name) || name === 'process') return 'shell';
	if (name === 'clipboard') return 'local-write';
	if (isSystemTool(name)) return 'read';
	if (name === 'mcp_call') return 'remote-write';
	if (MUTATING.has(name)) return 'local-write';
	return 'read';
}

type ContentPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };

type ChatMessage = {
	role: 'system' | 'user' | 'assistant' | 'tool';
	content: string | ContentPart[];
	tool_call_id?: string;
	name?: string;
	tool_calls?: ToolCall[];
	/** Kept only for the current turn when the profile thinks on tool rounds. */
	reasoning_content?: string;
};

interface ToolCall {
	id: string;
	type: 'function';
	function: { name: string; arguments: string };
}

export interface AgentActivityEvent {
	kind: 'thinking' | 'tool' | 'compact' | 'checkpoint' | 'thought' | 'context' | 'protocol' | 'prose';
	label: string;
	detail?: string;
	tool?: string;
	success?: boolean;
	/** Correlate running → done for tool cards in the chat stream. */
	toolCallId?: string;
	toolStatus?: 'running' | 'ok' | 'failed';
	/** Basename / pattern / command token for the chat row (UI only). */
	target?: string;
	/** Workspace-relative path for openPath (UI only). */
	path?: string;
	/** Human sentence for a shell card (UI only). */
	description?: string;
	/** Wall time of the model call that produced this thought (UI only). */
	durationMs?: number;
	/** A checkpoint the person must see (oracle red, model error, truncation stop); never folded. */
	attention?: boolean;
}

export interface AgentHistoryMessage {
	role: 'user' | 'assistant' | 'tool';
	content: string;
	tool_call_id?: string;
	name?: string;
	tool_calls?: ToolCall[];
}

export type AgentSamplingOptions = {
	temperature?: number;
	top_p?: number;
	top_k?: number;
	presence_penalty?: number;
	repeat_penalty?: number;
	min_p?: number;
	dry_multiplier?: number;
};

/** Isolated loops in this process. Each `runAgentWithTools` takes the next id. */
let prefixRunSeq = 0;

/** One model call as seen by the benchmark harness (see `AgentLoopOptions.onModelCall`). */
export interface ModelCallRecord {
	/** 1-based position of the call in this run. */
	index: number;
	/** Request start, ms after the turn start. */
	requestStartMs: number;
	/** First streamed token, ms after the turn start. Undefined without streaming. */
	firstTokenMs?: number;
	/** First streamed token, ms after this request started. Undefined without streaming. */
	requestToFirstTokenMs?: number;
	/** Tool calls the model emitted in this reply (every one counts, including refused ones). */
	toolCalls: Array<{ id: string; name: string }>;
	/**
	 * Isolated loop that made this call. A new sub-run, card, or coach pass gets a new id,
	 * so the bench does not compare prefixes across those boundaries.
	 */
	prefixRun?: number;
	/** SHA-256 of the outbound messages and tools of this request. */
	prefixDigest?: string;
	/** Outbound message count of this request. */
	prefixMessageCount?: number;
	/**
	 * True when this request starts with the previous request of the same `prefixRun`.
	 * Absent on the first call of that run.
	 */
	prefixEqualsPrevious?: boolean;
	/** Prompt tokens the server reported. Absent when the server sent none. */
	promptTokens?: number;
	/** True when the server reported cache read or write tokens. False when it stayed silent. */
	cacheKnown?: boolean;
	/** Cache-read tokens. Absent when the server did not report them. */
	cachedTokens?: number;
	/** Cache-write tokens. Absent when the server did not report them. */
	cacheWriteTokens?: number;
}

export interface AgentLoopOptions {
	bridge: VSCodeAIBridge;
	provider: string;
	apiKey: string;
	model: string;
	baseUrl: string;
	workspaceRoot?: string;
	task: string;
	/** Optional per-server sampling overrides (applied over llmSamplingOptions). */
	sampling?: AgentSamplingOptions;
	/** Server id for ModelProfile load (defaults to "default"). */
	serverId?: string;
	/** Pre-resolved profile; when omitted, loaded from disk for serverId+model. */
	modelProfile?: ModelProfile;
	/** Optional vision parts (data URLs) attached to the user turn. */
	images?: Array<{ mime: string; dataUrl: string; label?: string }>;
	/** When true, browser/desktop screenshots are attached as image_url on the next message. */
	visionCapable?: boolean;
	history?: AgentHistoryMessage[];
	cancelled: () => boolean;
	abortSignal?: AbortSignal;
	onStatus?: (text: string, visibility?: 'chat' | 'log') => void;
	/** Live assistant prose for this round. A tool round commits it to the timeline, then clears the bubble. */
	onStreamingText?: (textSoFar: string) => void;
	onActivity?: (event: AgentActivityEvent) => void;
	/** How the tool loop ended (budget / stuck / length / done). Used for Continue UI. */
	onLoopExit?: (exit: 'budget' | 'stuck' | 'length' | 'done' | 'cancelled' | 'error') => void;
	/**
	 * One record per model call of this run, emitted once the reply is parsed. Times are ms from
	 * the turn start (`firstTokenMs`) or from this request (`requestToFirstTokenMs`). Undefined
	 * when the server did not stream. Benchmarks read this; the chat UI does not.
	 */
	onModelCall?: (call: ModelCallRecord) => void;
	onContextBadge?: (badge: { indexed: number; inContext: number }) => void;
	/** Prompt tokens used vs context window limit (for the composer ring). */
	onContextUsage?: (usage: {
		used: number;
		limit: number;
		cacheKnown?: boolean;
		cachedTokens?: number;
		cacheWriteTokens?: number;
	}) => void;
	/** Aggregated LLM timings for the turn (prompt of last call + sum of completion/duration). */
	onTurnMetrics?: (metrics: {
		promptTokens?: number;
		completionTokens?: number;
		durationMs?: number;
		tokensPerSecond?: number;
		reasoning?: string;
	}) => void;
	/** Plano B: steering notes typed during this turn. Drained once per model round. */
	drainSteering?: () => string[];
	/** True while a steer is waiting to be drained into the next model request. */
	steeringPending?: () => boolean;
	/** New signal for this model request. Aborting it drops the in-flight reply so the steer can enter. */
	beginSteerRound?: () => AbortSignal;
	/** User-turn index for tool traces (0-based). */
	turnIndex?: number;
	onTaskUpdate?: (update: {
		id: string;
		name: string;
		status: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';
		model?: string;
		elapsed?: number;
		result?: string;
		subtasks?: Array<{
			id: string;
			name: string;
			status: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';
		}>;
	}) => void;
	sessionStore?: SessionStore;
	sessionId?: string | null;
	/** Optional transcript judge. It may reopen a goal turn. It cannot mark the goal done. */
	goalJudge?: (input: { goal: string; oracleGreen: boolean }) => Promise<string>;
	/** Filled by the parent turn so update_goal can ask the harness to close on evidence. */
	goalRun?: {
		closeRequested: boolean;
		applyClose: (reason: string) => Promise<string>;
	};
	/** Title of the chat session, shown in approval prompts so two runs can be told apart. */
	sessionTitle?: string;
	/** Transcript file id when this run is a sub-agent (`<parent>.sub-<n>`). */
	transcriptKey?: string;
	/** Open and recently viewed files for this turn. Supplied by the chat view. */
	editorContext?: EditorTurnContext;
	/** Override context window (tokens). Live server n_ctx from chat/settings. */
	numCtx?: number;
	/** Prefer JSON responses (response_format=json_object) for this server. */
	forceJson?: boolean;
	/**
	 * When true, do not send native `tools` — local/gateway models that reject tools
	 * must emit tool_calls as JSON in content (parsed by parseProseToolCalls).
	 */
	proseToolsOnly?: boolean;
	/** Initial checkpoint size (default 30). Extended on positive reviews. */
	maxSteps?: number;
	/** Absolute hard cap (default 100). */
	hardCap?: number;
	depth?: number;
	/** Sub-runs started by this turn's delegate_task calls, settled when their wave ends. Set by the turn. */
	subRuns?: SubRunRecord[];
	/**
	 * @deprecated Prefer forceContractClass / profile.contractClass.
	 * When true without forceContractClass, forces the weak I/O class.
	 */
	weakProfile?: boolean;
	/** Override effective contract class (smoke / calibrate arms). */
	forceContractClass?: ContractClass;
	/** Override mutate tool surface (smoke measures edit+write without apply_patch). */
	forceMutationSurface?: MutationSurface;
	/**
	 * Plan mode: allow explore + wiki tools only (no production writes/shell mutators).
	 */
	planMode?: boolean;
	/**
	 * Method coach: path-gated writes to how-to-work only (experiment loop).
	 */
	coachMode?: boolean;
	/**
	 * Ask mode: read-only tools + web (no shell/writes).
	 */
	askMode?: boolean;
	/**
	 * Explore-only sub-run (delegate_task mode explore): read/search tools only.
	 */
	exploreOnly?: boolean;
	/**
	 * Clean context (orchestrator items): no chat history, no prior-session transcript or read memory.
	 * Stable facts and tool traces are still shared through the session.
	 */
	isolated?: boolean;
	/** Phase decided by the caller (orchestrator items) instead of inferred from the task text. */
	basePhase?: AgentPhase;
	/** IDE chat: a person sees the reply and sends the next turn. Headless runs leave this unset. */
	humanInLoop?: boolean;
	/** Filled by the loop: successful effectful tools (edit/write/shell/…) in this run. */
	runStats?: { effectful: number };
	/** Extension agent mode. When omitted, the registry's active mode is used. */
	agentModeId?: string;
}

const PLAN_MODE_TOOLS = new Set<string>(PLAN_ALLOWED_TOOLS);
const ASK_MODE_TOOLS = new Set<string>(ASK_ALLOWED_TOOLS);
const EXPLORE_MODE_TOOLS = new Set<string>(EXPLORE_ALLOWED_TOOLS);

/** Effective I/O class for this run. forceContractClass and the legacy weakProfile flag win. */
function contractClassOf(opts: AgentLoopOptions): ContractClass {
	if (opts.forceContractClass) return opts.forceContractClass;
	if (opts.weakProfile === true) return 'weak';
	if (opts.weakProfile === false) return 'strong';
	return opts.modelProfile ? resolveContractClass(opts.modelProfile) : 'weak';
}

export async function runAgentWithTools(opts: AgentLoopOptions): Promise<string> {
	if ((opts.depth ?? 0) === 0 && opts.sessionId && opts.sessionStore) {
		opts.task = applyGoalToTask(opts.task, opts.sessionStore.get(opts.sessionId)?.goal);
	}
	const checkpointSize = opts.maxSteps ?? 30;
	const hardCap = opts.hardCap ?? 100;
	const depth = opts.depth ?? 0;
	const transcriptId = opts.transcriptKey || opts.sessionId || '';
	void appendTranscript(opts.workspaceRoot, transcriptId, {
		type: 'user',
		text: String(opts.task || '').slice(0, 8000),
		at: new Date().toISOString(),
	});
	const adaptive = depth === 0; // subagents keep fixed short budget
	let stepBudget = adaptive ? checkpointSize : Math.min(opts.maxSteps ?? 8, 8);
	let nextCheckpoint = stepBudget;
	const base = (opts.baseUrl || defaultBase(opts.provider)).replace(/\/$/, '');
	let turnPromptTokens: number | undefined;
	let turnCompletionTokens = 0;
	/** Wall-clock sum of LLM HTTP calls (includes prefill / queue). */
	let turnWallMs = 0;
	/** Decode-only sum (first token → end), when streaming measures it. */
	let turnGenerationMs = 0;
	/** Token-weighted sum of server-reported predicted_per_second (llama.cpp). */
	let turnServerTpsNum = 0;
	let turnServerTpsDen = 0;
	const turnReasoningParts: string[] = [];
	const emitTurnMetrics = () => {
		const hasTokens = turnPromptTokens !== undefined || turnCompletionTokens > 0 || turnWallMs > 0;
		const reasoning = turnReasoningParts.join('\n\n').trim() || undefined;
		if (!hasTokens && !reasoning) return;
		// Prefer server decode speed, then client first-token→end, never wall-clock÷tokens
		// (wall includes prefill and under-reports tok/s for long prompts).
		let tokensPerSecond: number | undefined;
		if (turnServerTpsDen > 0) {
			tokensPerSecond = turnServerTpsNum / turnServerTpsDen;
		} else if (turnCompletionTokens > 0 && turnGenerationMs > 0) {
			tokensPerSecond = turnCompletionTokens / (turnGenerationMs / 1000);
		}
		const durationMs = turnGenerationMs > 0 ? turnGenerationMs : turnWallMs > 0 ? turnWallMs : undefined;
		opts.onTurnMetrics?.({
			promptTokens: turnPromptTokens,
			completionTokens: turnCompletionTokens > 0 ? turnCompletionTokens : undefined,
			durationMs,
			tokensPerSecond,
			reasoning,
		});
	};
	const url = `${base}/chat/completions`;
	const trace = getTrace();
	const mcp = getMcp();
	const mcpTools = mcp?.listTools() ?? [];
	const governance = getGovernanceStore();
	const loadedProfile: ModelProfile =
		opts.modelProfile ?? resolveProfileForRun(opts.serverId || 'default', opts.model, opts.sampling);
	const harnessOverride = process.env.CODEFORGE_HARNESS_FILE?.trim();
	const learnedHarness = loadHarnessArtifact(opts.serverId || 'default', opts.model, harnessOverride || undefined);
	const runStamp = stampForProfile(
		loadedProfile,
		learnedHarness.revision,
		AGENT_TOOLS.map(t => ({
			name: t.function.name,
			parameters: t.function.parameters,
		}))
	);
	if (
		loadedProfile.calibration?.contract &&
		loadedProfile.calibration.contract !== runStamp.contract &&
		!loadedProfile.calibration.stale
	) {
		loadedProfile.calibration = { ...loadedProfile.calibration, stale: true };
	}
	const modelProfile = applyHarnessKnobs(loadedProfile, learnedHarness);
	opts.modelProfile = modelProfile;
	if (modelProfile.toolTransport === 'text' && opts.proseToolsOnly !== false) {
		opts.proseToolsOnly = true;
	}
	const contractClass = contractClassOf(opts);
	const mutateSurface: MutationSurface = opts.forceMutationSurface ?? mutationSurface(opts.model, contractClass);
	const weakProfile = contractClass === 'weak';
	const largeFileLines = modelProfile.mutations.largeFileExistingLines;
	const writeMaxLines = modelProfile.mutations.writeMaxContentLines;
	const gates = new GuardrailSession(governance.runtimeConfig({ weakProfile }));
	if (weakProfile) {
		gates.cfg.maxWritesWithoutBuild = Math.min(
			gates.cfg.maxWritesWithoutBuild,
			modelProfile.weak.maxWritesWithoutBuild
		);
	}
	const agentMode = opts.agentModeId ? getAgentModeRegistry().get(opts.agentModeId) : getAgentModeRegistry().active();
	const extGateSession: GateSession = {
		workspaceRoot: opts.workspaceRoot,
		sessionId: opts.sessionId ?? undefined,
		task: opts.task,
		notes: [],
	};

	const hintedSkillIds = agentMode?.skillHints?.length
		? skillsMatchingHints(governance.getState().skills, agentMode.skillHints).map(s => s.id)
		: [];
	const forceSkills = [...(weakProfile ? ['skill.harness-weak-models'] : []), ...hintedSkillIds];
	const forcedSkillSection = buildForcedSkillSection(forceSkills);
	const mcpHint = formatMcpHint(mcpTools, mcpDescriptorsDir());
	const agentsMdSection = await loadAgentsMdForPrompt();
	const governanceSection = governance.buildPromptSection(opts.task, {
		charBudget: 1800,
		contractClass,
	});
	const diskRulesSection = formatAlwaysApplyDiskRules(getSkillsRules().listRules(), 1800);
	const devServerUrl = readAiPref<string>('devServerUrl', '').trim();

	const statusQuestion = isStatusQuestion(opts.task);
	if (statusQuestion) {
		stepBudget = 4;
		nextCheckpoint = hardCap;
	}
	let checksLock: ChecksLock | undefined = await readChecksLock(opts.workspaceRoot);
	let lockedPaths = checksLock ? lockedScorePaths(checksLock) : [];
	let experimentOn = !!checksLock && !opts.coachMode;
	const agentAcceptanceMode = !opts.planMode && !opts.askMode && !opts.exploreOnly && !opts.coachMode && depth === 0;
	// Start-test commands run off the host thread. The first model request must not wait.
	const gateStartPromise = evaluateGateActivation({
		workspaceRoot: opts.workspaceRoot,
		task: opts.task,
		agentMode: agentAcceptanceMode,
	});
	let acceptanceGateActive = false;
	let acceptanceGateReady = !agentAcceptanceMode;
	const ensureAcceptanceGate = async (): Promise<void> => {
		if (acceptanceGateReady) return;
		const gateStart = await gateStartPromise;
		acceptanceGateActive = gateStart.active;
		acceptanceGateReady = true;
	};
	const checksWrittenThisTurn = new Set<string>();
	const checkOriginals = new Map<string, string>();
	let freshReviewRounds = 0;
	let goalReopenCount = 0;
	const goalRun = {
		closeRequested: false,
		applyClose: (_reason: string): Promise<string> => Promise.resolve('Goal close is not ready.'),
	};
	opts.goalRun = goalRun;

	const configToolGroupsEarly = readAiPref<string[]>('toolGroups', []) ?? [];
	const modeToolGroupsEarly = agentMode?.toolGroups ?? [];
	const agentBuild = !opts.planMode && !opts.askMode && !opts.exploreOnly && !opts.coachMode && !statusQuestion;
	const enabledToolGroups = agentToolGroups([...configToolGroupsEarly, ...modeToolGroupsEarly], { agentBuild });
	const mcpAvailableEarly = mcpTools.length > 0;
	const workspaceStacks = await detectWorkspaceStacks(opts.workspaceRoot);
	const savedPlanTurn =
		!!opts.workspaceRoot && !opts.planMode && !opts.askMode && !opts.exploreOnly && !opts.isolated;
	/** A saved plan is ticked with wiki_write id=task-plan, so the tool comes with the plan. */
	const withPlanTool = (names: Set<string>, plan: InternalPlan | undefined): Set<string> => {
		if (plan && savedPlanTurn) names.add('wiki_write');
		return names;
	};
	const earlyPlan = savedPlanTurn
		? await resolveCurrentPlan(opts.workspaceRoot!, { task: opts.task, sessionId: opts.sessionId }).catch(
				() => undefined
			)
		: undefined;
	const sessionMode = prefixMode(opts);
	const storedPrefixSession =
		!opts.isolated && opts.sessionId && opts.sessionStore ? opts.sessionStore.get(opts.sessionId) : undefined;
	const reusedPrefix = prefixMatches(storedPrefixSession?.promptPrefix, sessionMode, opts.model)
		? storedPrefixSession?.promptPrefix
		: undefined;
	const sessionCatalog = (() => {
		if (reusedPrefix) return new Set(reusedPrefix.toolNames);
		const profile = opts.coachMode
			? 'coach'
			: opts.exploreOnly
				? 'explore'
				: opts.askMode
					? 'ask'
					: opts.planMode
						? 'plan'
						: 'build';
		const names = filterToolsByProfile(allAgentToolNames(agentMode, workspaceStacks.stacks), profile, {
			mcpAvailable: true,
			toolGroups: enabledToolGroups,
		});
		if (profile === 'build') names.add('wiki_write');
		if (weakProfile) names.delete('delegate_task');
		return names;
	})();
	const seedActiveTools = withPlanTool(sessionCatalog, earlyPlan);
	const toolContract = buildToolSystemContract(seedActiveTools, {
		renameSearchRule: modelProfile.prompt.renameSearchRule,
		shellCmdExeHints: modelProfile.prompt.shellCmdExeHints,
		contractClass,
	});
	const frozenShellHints = modelProfile.prompt.shellCmdExeHints;

	const planModeHint = opts.coachMode
		? [
				'### COACH MODE (active)',
				'Reply with one JSON object only (rounds + habit or NO_ENTRY). No file edits.',
				'The harness writes habits.json and regenerates how-to-work/SKILL.md.',
			].join('\n')
		: opts.exploreOnly
			? [
					'### EXPLORE MODE (active)',
					weakProfile
						? 'Find answers in the repo with retrieve, then one full read of each hit file. search is a follow-up for a known symbol.'
						: 'Find answers in the repo with retrieve, then one full read of each hit file. A file that fits comes back whole; do not page it. Batch independent reads of different paths in one step.',
					'Do not write, edit, delete, or run shell/dotnet.',
					'Return a short findings summary and cite paths as path:startLine-endLine.',
				].join('\n')
			: opts.askMode
				? [
						'### ASK MODE (active)',
						'Answer questions using read/search/retrieve tools. Do not edit files or run shell.',
						seedActiveTools.has('web_search') || seedActiveTools.has('web_fetch')
							? 'Prefer web_search / web_fetch for public docs and APIs.'
							: '',
					]
						.filter(Boolean)
						.join('\n')
				: opts.planMode && opts.isolated
					? 'Only exploration tools are available in this run.'
					: opts.planMode
						? [
								'### PLAN MODE (active)',
								seedActiveTools.has('wiki_write')
									? 'Explore the repo and write the plan with wiki_write id=task-plan (checklist + Definition of Done). That saves .CodeForge/plans/<id>.plan.md; calling it again in this session updates the same plan.'
									: 'Explore the repo and draft a plan (checklist + Definition of Done).',
								'Draft the feature checks as test files and/or files under .CodeForge/loop/ (production app code stays read-only).',
								'When you finish, the harness locks those check paths automatically for the next build turn — you do not write checks.lock yourself.',
								'When the plan is saved, reply with a summary of it and the checks you wrote. That summary ends the turn: implementation starts when the user leaves Plan mode, so do not ask for permission to implement.',
							].join('\n')
						: '';
	const systemBase = [
		'You are CodeForge Agent, a coding agent inside a VS Code-based IDE on Windows.',
		`Workspace root: ${opts.workspaceRoot ?? '(none — ask user to open a folder)'}`,
		'Paths are relative to the workspace root.',
		toolContract,
		'Do not ask the user for API keys already configured in CodeForge settings; never paste secrets into the chat.',
		'The user reads `content`, not your planning. Put chain-of-thought and plans in the thinking channel (or <think>). While calling tools, `content` is at most a few sentences of progress for the user — no checklists, no file-by-file homework, no tool names, no "stop reason". When you are done, `content` is the answer.',
		'If the context does not support an API, version, or external behavior, call web_search with a more specific query and web_fetch a result. Do not fill that gap from memory.',
		devServerUrl && seedActiveTools.has('browser_navigate')
			? `Dev server URL: ${devServerUrl}. After source edits, open it with browser_navigate and read the After-state. Do not ask the user to open the URL.`
			: '',
		'Long-running servers hand off to the Agent Terminal after startup.',
		[
			seedActiveTools.has('skill') ? 'Call `skill` for playbooks.' : '',
			seedActiveTools.has('todo_write') ? 'Use todo_write for multi-step work.' : '',
			seedActiveTools.has('delegate_task')
				? weakProfile
					? 'Use delegate_task mode explore for a broad search across the repo. The tool returns the report, not the files it read. A focused lookup uses retrieve, then one read of each hit.'
					: 'Use delegate_task mode explore for a broad search across the repo. The tool returns the report, not the files it read. A focused lookup uses retrieve, then one full read of each hit. A file that fits comes back whole.'
				: '',
		]
			.filter(Boolean)
			.join(' '),
		weakProfile && seedActiveTools.has('retrieve')
			? 'For a focused lookup, call retrieve with the symptom or symbol, then read each hit file once.'
			: '',
		gates.cfg.requireBuildAfterWrites
			? `Verification: this workspace's build/test commands live in ${ORACLE_FILE}. If none are recorded, find how the project builds and tests (README, CI config, build files) and record them with set_verify_command. The IDE runs them after writes and when you finish; done when green. If blocked, reply \`blocked: <reason>\`.`
			: `Verification: build/test commands may be recorded in ${ORACLE_FILE}. The Oracle-after-writes guardrail is off. Do not run the build or test suite, and do not call set_verify_command, unless the user asked. The IDE will not run them at the end of the turn.`,
		opts.planMode
			? 'In plan mode you may reason carefully before exploring (/think).'
			: modelProfile.thinking.toolRounds
				? 'Thinking is on for tool rounds (/think).'
				: modelProfile.thinking.escalate !== false
					? 'On tool rounds call tools directly (/no_think). After a blocked tool, failed edit, or red build/test, the next round thinks once. Call `think` before a non-obvious next action; it has no side effects.'
					: 'On tool rounds call tools directly (/no_think). Call `think` before a non-obvious next action; it has no side effects.',
		opts.forceJson
			? 'This server expects JSON responses. Prefer native tool_calls when available; otherwise reply with ONLY JSON like {"tool_calls":[{"id":"call_1","type":"function","function":{"name":"write","arguments":{"path":"...","content":"..."}}}]} — no markdown fences.'
			: '',
		opts.proseToolsOnly
			? 'This model has no native tools: reply with only JSON tool_calls in content (no markdown). Example: {"tool_calls":[{"id":"call_1","type":"function","function":{"name":"retrieve","arguments":{"query":"..."}}}]}'
			: '',
		statusQuestion
			? 'This turn asks where the work stopped. Answer from CONTEXT status only. Do not explore the repo, run shell, or call git. The only tool is update_status, after the answer.'
			: '',
		planModeHint,
		experimentOn && !opts.planMode ? experimentSystemHint() : '',
		agentMode
			? [`### Mode: ${agentMode.title}`, agentMode.description ?? '', agentMode.systemPrompt ?? '']
					.filter(Boolean)
					.join('\n')
			: '',
		agentsMdSection,
		governanceSection,
		diskRulesSection,
		forcedSkillSection,
		learnedHarnessBlock(learnedHarness, runStamp.contract),
		mcpHint,
	]
		.filter(Boolean)
		.join('\n');

	// Older turns can have stored a raw think-prefixed reply as the "answer" (the bug this
	// harness now guards against live, in the no-tool-calls branch). Replaying that verbatim
	// into every later prompt re-teaches the model its own malformed style and bloats context.
	// Strip it here too so a corrupted turn from before the fix cannot poison new turns.
	const sanitizeHistoryContent = (role: 'user' | 'assistant', raw: string): string => {
		if (role !== 'assistant') return raw;
		const { content: withoutThink } = splitThinkContent(raw);
		return withoutThink || '(no answer was given for this turn)';
	};
	const visibleHistory = (opts.history ?? [])
		.filter(m => m.role === 'user' || m.role === 'assistant')
		.filter(m => !(m.role === 'assistant' && isHarnessAckEcho(m.content)))
		.map(m => {
			const raw = typeof m.content === 'string' ? m.content : '';
			if (m.role === 'assistant' && m.tool_calls?.length) {
				const { content: withoutThink } = splitThinkContent(raw);
				return { role: 'assistant' as const, content: withoutThink };
			}
			return {
				role: m.role as 'user' | 'assistant',
				content: sanitizeHistoryContent(m.role as 'user' | 'assistant', raw),
			};
		});
	const storedSession =
		!opts.isolated && opts.sessionId && opts.sessionStore ? opts.sessionStore.get(opts.sessionId) : undefined;
	const storedTurnMap = foldLegacySteerMessages(
		storedSession?.messages ?? [],
		storedSession?.toolTraces ?? []
	).oldToNew;
	const storedProtocol = remapLegacyTurns(storedSession?.toolProtocol ?? [], storedTurnMap);
	const storedPromptHistory = promptHistoryFromUnknown(storedSession?.promptHistory);
	const history: ProtocolHistoryMessage[] =
		storedPromptHistory && prefixMatches(storedSession?.promptPrefix, prefixMode(opts), opts.model)
			? asProtocolHistory(storedPromptHistory)
			: assembleProtocolHistory(visibleHistory, storedProtocol);

	let facts: StableFacts = emptyStableFacts();
	if (opts.sessionId && opts.sessionStore) {
		const session = opts.sessionStore.get(opts.sessionId);
		if (session?.stableFacts) {
			facts = normalizeFacts(session.stableFacts);
		}
	}
	if (opts.workspaceRoot) {
		facts = mergeStableFacts(facts, { projectRoots: [opts.workspaceRoot] });
	}
	// Stack hints come only from marker files on disk; saved hints may predate that rule.
	facts = { ...facts, stackHints: workspaceStacks.hints };

	opts.subRuns ??= [];
	const sm = new AgentStateMachine();
	sm.transition('planning');
	trace?.state?.('planning');
	if (opts.sessionId) {
		await getSessionWikiStore().ensure(opts.sessionId, opts.task);
		trace?.setSession?.(opts.sessionId);
	}

	// First request: the lean bootstrap only. The retrieve packet and the web evidence stay out of it.
	// The model asks for code context with `retrieve`; web evidence is added after the first round.
	const lean = await buildLeanContextPacket({
		workspaceRoot: opts.workspaceRoot,
		model: opts.model,
		sessionId: opts.sessionId,
		statusQuestion,
	});
	opts.onContextBadge?.(lean.badge);
	opts.onActivity?.({
		kind: 'context',
		label: 'Lean context (step 1)',
		detail: lean.markdown.slice(0, 400),
		toolCallId: 'phase:lean',
		toolStatus: 'ok',
	});

	const computerTurnId = `${opts.sessionId ?? 'nosession'}:${opts.turnIndex ?? 0}:${Date.now()}`;
	clearComputerGrant(computerTurnId);
	/** Web evidence is gathered once, after the first round, and only when prefetch is on for this turn. */
	const webEvidenceAllowed = knowledgePrefetchEnabled() && !opts.coachMode && !opts.exploreOnly && !statusQuestion;
	let webEvidenceDone = !webEvidenceAllowed;
	const system = reusedPrefix?.system || systemBase;

	let messages: ChatMessage[] = [
		{ role: 'system', content: system },
		...(history as ChatMessage[]),
		{
			role: 'user',
			content: buildUserContent(`${opts.task}${formatEditorTurnContext(opts.editorContext)}`, opts.images),
		},
	];
	let protocolWrite: Promise<void> = Promise.resolve();
	const protocolContent = (content: ChatMessage['content']): string => {
		if (typeof content === 'string') return content;
		if (Array.isArray(content)) {
			return content.map(part => (part.type === 'text' ? part.text : '')).join('');
		}
		return '';
	};
	const noteProtocol = (message: ChatMessage): void => {
		if (opts.isolated || !opts.sessionId || !opts.sessionStore) return;
		const toolTurn = message.role === 'tool';
		const callTurn = message.role === 'assistant' && (message.tool_calls?.length ?? 0) > 0;
		if (!toolTurn && !callTurn) return;
		const entry = {
			turn: opts.turnIndex ?? 0,
			role: toolTurn ? ('tool' as const) : ('assistant' as const),
			content: protocolContent(message.content),
			toolCallId: message.tool_call_id,
			name: message.name,
			toolCalls: message.tool_calls,
		};
		const store = opts.sessionStore;
		const sessionId = opts.sessionId;
		protocolWrite = protocolWrite.then(() => store.appendProtocol(sessionId, entry)).catch(() => undefined);
	};
	const bindProtocolPush = (rows: ChatMessage[]): void => {
		const push = rows.push.bind(rows);
		rows.push = (...items: ChatMessage[]) => {
			const length = push(...items);
			for (const item of items) noteProtocol(item);
			return length;
		};
	};
	const replaceMessages = (rows: ChatMessage[]): void => {
		messages = rows;
		bindProtocolPush(messages);
	};
	bindProtocolPush(messages);
	const flushProtocol = async (): Promise<void> => {
		await protocolWrite;
	};
	const closeOpenToolCalls = async (reason: string): Promise<void> => {
		let owner: ChatMessage | undefined;
		for (let i = messages.length - 1; i >= 0; i--) {
			if (messages[i].role === 'assistant' && messages[i].tool_calls?.length) {
				owner = messages[i];
				break;
			}
			if (messages[i].role === 'user') break;
		}
		if (owner?.tool_calls?.length) {
			ensureToolResultsForCalls(messages, owner.tool_calls, reason);
		}
		await flushProtocol();
	};

	sm.transition('executing');
	trace?.state?.('executing');

	const actions: string[] = [];
	/** Assistant prose from rounds that ended in a tool call — kept above live streaming text. */
	let proseSoFar = '';
	const recentFingerprints: string[] = [];
	const resultCache = new Map<string, string>();
	const readGate = createReadGateState();
	const readPathsSeen = readGate.readPathsSeen;
	/** Paths read (or written) this turn — see readGate.readThisTurn. */
	const readThisTurn = readGate.readThisTurn;
	/** Highest end line already returned per path (1-based inclusive). */
	const readMaxEnd = new Map<string, number>();
	/** Paths whose full body was returned this turn. A later read does not send it again. */
	const fullyReadPaths = new Set<string>();
	const readWindows = new Map<string, Array<{ start: number; end: number }>>();
	const buildReadLedger = () => formatReadLedger(readWindows);
	const listPathsSeen = new Set<string>();
	const retrieveQueriesSeen = new Set<string>();
	const searchRepeat = createSearchRepeatState();
	const exploreCap = createExploreCap({
		enabled: exploreCapEnabled(weakProfile, modelProfile),
		limit: 8,
		refuseAfter: 4,
	});
	/** Last structured tool/oracle failure text for retrieve/prefetch queries. */
	let lastToolSymptom = '';
	/** Weak retrieve-first: search stays blocked until retrieve has run once this turn. */
	let retrieveRanThisTurn = false;
	const warnedFingerprints = new Set<string>();
	/** Shell (and other) fingerprints that already failed once this run — block identical retry. */
	const failedFingerprints = new Map<string, number>();
	/** successfulWriteCount at the time a fingerprint last failed (a later write allows a retry). */
	const failedAtWriteCount = new Map<string, number>();
	let successfulWriteCount = 0;
	const writtenSourcePaths = new Set<string>();
	const writtenTestPaths = new Set<string>();
	const readSpecPaths = new Set<string>();
	let specCheckNudges = 0;
	/** Successful browser observe or non-oracle shell/dotnet after source edits. */
	let runtimeObserveCount = 0;
	let runtimeVerifyNudges = 0;
	/** Last local After-state console/pageerror/requestfailed (empty when clean). */
	let lastBlockingRuntimeIssues: string[] = [];
	/** True once the spec edge-case note was sent; file creates in the workspace are refused. */
	let specCheckActive = false;
	/** Harness-owned probe directory, created when a finish note first needs it, removed in `finally`. */
	let scratchDir: string | undefined;
	const ensureScratchDir = (): string | undefined => {
		if (scratchDir) return scratchDir;
		try {
			scratchDir = createScratchDir();
		} catch {
			scratchDir = undefined;
		}
		return scratchDir;
	};
	/** Paths created by write this run — assertion gate applies only to tests that pre-existed. */
	const createdThisRun = new Set<string>();
	const turnStartMs = Date.now();
	let modelCallSeq = 0;
	const prefixRun = ++prefixRunSeq;
	let lastOutboundPrefix: OutboundPrefixSnapshot | undefined;
	const protectExistingTests = readAiPref<boolean>('protectExistingTests', true) !== false;
	/** Test paths already classified as pre-existing (true) or new this turn (false). */
	const testExistedAtStart = new Map<string, boolean>();
	/** Content of each file before its first mutation this turn ('' when it did not exist). */
	const turnOriginals = new Map<string, { path: string; body: string }>();
	const changedFilesThisTurn = async (): Promise<ChangedFile[]> => {
		const out: ChangedFile[] = [];
		for (const { path: p, body } of turnOriginals.values()) {
			const now = (await opts.bridge.readRaw(p)) ?? '';
			if (now !== body) out.push({ path: p, before: body, after: now });
		}
		return out;
	};
	/** Disk body + step for identical-read markers: (unchanged since step N). */
	const readWindowBodies = new Map<string, { body: string; step: number }>();
	const emitProtocol = (label: string, detail?: string) => {
		opts.onActivity?.({ kind: 'protocol', label, detail });
	};
	/** Disk line for a loop decision the UI already shows. Grep the jsonl for these labels. */
	const traceLoop = (label: string, detail: Record<string, unknown>) => {
		trace?.info(label, JSON.stringify(detail));
	};
	emitProtocol(
		'config',
		JSON.stringify({
			contract: runStamp.contract,
			configHash: runStamp.configHash,
			harnessRevision: runStamp.harnessRevision,
		})
	);
	const thinkingEscalation = createThinkingEscalation({
		enabled:
			modelProfile.thinking.escalate !== false &&
			modelProfile.thinking.supported !== false &&
			!modelProfile.thinking.toolRounds,
		maxPerTurn: modelProfile.thinking.maxEscalationsPerTurn ?? 6,
	});
	let keepReasoningThisTurn = modelProfile.thinking.toolRounds === true;
	let protocolSizedOnce = false;
	const touchedPaths = new Set<string>();
	/** Paths successfully written/edited this turn — used for the project handoff. */
	const writtenPaths = new Set<string>();
	let emptyFinishNudges = 0;
	/** Consecutive steps whose only tools were already-read / same-path search refusals. */
	let closedExploreSteps = 0;
	/** Exploration-only prose finish refuses this run (cap 2). */
	let diagFinishNudges = 0;
	/** Successful effectful tools this run (edit/shell/browser act/…). */
	let effectfulCount = 0;
	const effectfulTools = resolveEffectfulTools(modelProfile.finish.effectfulTools);
	/** Any tool executed this run (incl. explore-only). */
	let anyToolCount = 0;
	/** Browser actions that reported UI changed (checkpoint progress). */
	let uiChangeCount = 0;
	/** Consecutive browser act results with UI UNCHANGED. */
	let unchangedStreak = 0;
	/** browser_screenshot returned this run (canvas pixels live in that image). */
	let sawBrowserScreenshot = false;
	/** One refusal when a blocked finish punts a captured canvas frame to the user. */
	let canvasScreenshotNudges = 0;
	/** One refusal when the model tells the user to click or focus the canvas. */
	let canvasInputNudges = 0;
	/** Tool outputs this turn, used to reject a finish that invents measurements. */
	let evidenceBlob = '';
	let prevShotGrid: string | undefined;
	let lastShotGrid: string | undefined;
	let evidenceNudges = 0;
	/** Consecutive model rounds with no progress (think / refused explore / UI unchanged). */
	let noEffectRounds = 0;
	let statusUpdated = false;
	let turnOutcome: StatusOutcome = 'done';
	let turnBlockedReason = '';
	let handoffDone = false;
	/** Structured summary from this turn, saved as a markdown checkpoint. */
	let durableNote = '';
	/** Extra retries when completion hits max_tokens (~8192) without a tool call. */
	let lengthTruncationNudges = 0;
	/** After a prose length hit, prefer a short completion budget so the finish fits. */
	let preferShortCompletion = false;
	const PROSE_LENGTH_RETRIES = 3;
	const TOOL_LENGTH_RETRIES = 2;
	const SHORT_COMPLETION_TOKENS = 1024;
	/** Caps step-=1 refunds so repair/overflow paths cannot spin forever. */
	let refundedSteps = 0;
	const MAX_REFUNDED_STEPS = 12;
	const stallThreshold = resolveStallThreshold(modelProfile.loop?.stallThreshold);
	const mistakeLimit = resolveConsecutiveMistakeLimit(modelProfile.loop?.consecutiveMistakeLimit, stallThreshold);
	const loopDetector = createLoopDetector({
		stallThreshold,
		consecutiveMistakeLimit: mistakeLimit,
	});
	let identicalRecoveryUsed = false;
	/** One closed-explore → demand effect (before hard stuck). */
	let closedExploreEffectUsed = false;
	/** First no-effect streak already converted into an effect-only round. */
	let noEffectRecovered = false;
	/** After that recovery, hide read/list/search until a write or wrap. */
	let effectOnlyTools = false;
	let lastVerifyCommand = '';
	let lastVerifyError = '';
	let submitExitThisStep: SubmitExitDecision | undefined;
	/** Retries when gateway rejects truncated tool-call JSON (common with large writes). */
	let truncatedToolRetries = 0;
	/** Retries when model dumps tool JSON in content but parse fails. */
	let proseToolParseRetries = 0;
	/** Retries when the model names a tool (announced or bare) without calling it. */
	let phantomToolNudges = 0;
	/** One-shot repair when Anthropic rejects orphan tool_use without tool_result. */
	let toolHistoryRepairedOnce = false;
	let phase: AgentPhase = 'implement';
	let lastPhase: AgentPhase | undefined;
	let activeToolNames = new Set(AGENT_TOOL_NAMES);
	/** Successful write/edit calls since the oracle last ran. */
	let writesSinceOracle = 0;
	/** Finish attempts refused because the oracle was red. */
	let oracleRejections = 0;
	const MAX_ORACLE_REJECTIONS = 6;
	let gateFinishRejections = 0;
	const MAX_GATE_FINISH_REJECTIONS = 2;
	let oracleCfg =
		opts.planMode || opts.askMode || opts.exploreOnly ? undefined : detectOracle(opts.workspaceRoot, nodeOracleFs);
	let noVerificationNudges = 0;
	const MAX_NO_VERIFICATION_NUDGES = 2;
	let lastProgressMarker = '';
	const progressMarker = () =>
		`${successfulWriteCount}|${uiChangeCount}|${gates.buildRed ? 'red' : 'ok'}|${gates.lastBuildErrors.length}`;
	const lockedVerifyCommand = (): string | undefined => {
		if (!checksLock || !opts.workspaceRoot) return undefined;
		return lockedCheckCommand(opts.workspaceRoot, checksLock.paths);
	};
	const runOracleNow = async (reason: string) => {
		opts.onStatus?.(`Oracle: ${reason}…`);
		const extra = lockedVerifyCommand();
		if (checksLock && !extra) {
			const blocked: OracleResult = {
				ok: false,
				commands: [],
				errors: [],
				failedTests: [],
				output: 'NotRun: locked checks have no derived stack command',
				durationMs: 0,
			};
			lastVerifyError = blocked.output;
			return blocked;
		}
		const commands = [
			...(oracleCfg?.commands ?? []),
			...(extra && !(oracleCfg?.commands ?? []).includes(extra) ? [extra] : []),
		];
		if (!commands.length) {
			const empty: OracleResult = {
				ok: false,
				commands: [],
				errors: [],
				failedTests: [],
				output: 'NotRun: no verification command',
				durationMs: 0,
			};
			lastVerifyError = empty.output;
			return empty;
		}
		const result = await withWorkspaceBuildLock(opts.workspaceRoot, () =>
			runOracle({ commands }, async command => {
				const r = await opts.bridge.execute({
					id: `oracle-${Date.now()}`,
					name: 'shell',
					arguments: { command },
					abortSignal: opts.abortSignal,
				});
				const out = r.success ? r.output : `exit 1\n${r.error ?? 'oracle command failed'}`;
				gates.onShellResult(command, exitCodeOf(out) === 0, out);
				return out;
			})
		);
		lastVerifyCommand = result.commands[result.commands.length - 1] ?? result.commands.join(' → ');
		if (!result.ok) {
			lastVerifyError = result.errors[0]
				? `${result.errors[0].code} ${result.errors[0].file}:${result.errors[0].line} ${result.errors[0].msg}`
				: result.failedTests[0]
					? `test failed: ${result.failedTests[0]}`
					: 'build/test red';
			facts = mergeStableFacts(facts, {
				openErrors: result.errors.length
					? result.errors.slice(0, 15).map(e => `${e.file}${e.line ? `:${e.line}` : ''} ${e.code} ${e.msg}`)
					: result.failedTests.slice(0, 15).map(t => `test failed: ${t}`),
			});
		} else {
			lastVerifyError = '';
			facts = mergeStableFacts(facts, { openErrors: [] });
			gates.markVerifiedGreen();
		}
		writesSinceOracle = 0;
		trace?.info('oracle', `${result.ok ? 'green' : 'red'} ${reason} ${result.commands.join(' → ')}`);
		opts.onActivity?.({
			kind: 'checkpoint',
			label: `Oracle ${result.ok ? 'green' : 'red'}`,
			attention: !result.ok,
			detail: result.ok
				? result.commands.join(' → ')
				: [
						...result.errors.slice(0, 3).map(e => `${e.code} ${e.file}:${e.line}`),
						...result.failedTests.slice(0, 3),
					].join(' | '),
		});
		return result;
	};
	const hasVerifyCommands = () => !!oracleCfg?.commands.length || !!lockedVerifyCommand();
	const applyGoalClose = async (reason: string): Promise<string> => {
		if (!opts.sessionId || !opts.sessionStore) return 'Goal close needs an open chat session.';
		const goal = opts.sessionStore.get(opts.sessionId)?.goal;
		if (!goal || goal.status !== 'open') return goal?.status === 'done' ? 'done' : 'No open goal.';
		if (successfulWriteCount > 0 && hasVerifyCommands() && !gates.hasVerifiedGreen()) {
			await runOracleNow(`goal ${reason}`);
		}
		let judgeSaysComplete = false;
		if (opts.goalJudge) {
			const judgeText = await opts.goalJudge({
				goal: goal.text,
				oracleGreen: gates.hasVerifiedGreen(),
			});
			judgeSaysComplete = !judgeRequestsReopen(judgeText) && /\bcomplete\b/i.test(judgeText);
			if (judgeRequestsReopen(judgeText) && gates.hasVerifiedGreen()) {
				goalReopenCount += 1;
				if (goalReopenCount >= 3) {
					await opts.sessionStore.blockGoal(opts.sessionId);
					return 'blocked';
				}
				return `Goal stays open: ${judgeText.trim().slice(0, 400)}`;
			}
		}
		const decision = decideGoalClose({
			wroteFiles: successfulWriteCount > 0,
			oracleGreen: gates.hasVerifiedGreen(),
			hasVerifyCommands: hasVerifyCommands(),
			oracleNone: !!oracleCfg?.none,
			reopenCount: goalReopenCount,
			judgeSaysComplete,
		});
		if (decision.status === 'done') {
			await opts.sessionStore.completeGoal(opts.sessionId);
			return 'done';
		}
		goalReopenCount += 1;
		if (decision.status === 'blocked' || goalReopenCount >= 3) {
			await opts.sessionStore.blockGoal(opts.sessionId);
			return 'blocked';
		}
		return `Goal stays open: ${decision.reason}`;
	};
	goalRun.applyClose = applyGoalClose;
	const recordVerification = async (args: Record<string, unknown>): Promise<string> => {
		if (!opts.workspaceRoot) {
			return 'Error: no workspace folder is open, so there is nowhere to record the verification.';
		}
		const commands = Array.isArray(args.commands)
			? args.commands
			: typeof args.commands === 'string'
				? [args.commands]
				: [];
		const candidate = parseOracleConfig({ commands, none: args.none });
		if (!candidate) {
			return 'Error: pass `commands` (shell commands that build and test the project) or `none` (why it has no build or test).';
		}
		if (!candidate.commands.length) {
			await opts.bridge.writeRaw(ORACLE_FILE, serializeOracleConfig(candidate));
			oracleCfg = candidate;
			opts.onActivity?.({
				kind: 'checkpoint',
				label: 'Verification recorded',
				detail: `none: ${candidate.none}`,
			});
			return `Recorded in ${ORACLE_FILE}: no automated verification (${candidate.none}). The final reply will say the change is unverified.`;
		}
		const previous = oracleCfg;
		oracleCfg = candidate;
		const result = await runOracleNow('recorded verification');
		const failed = result.commands[result.commands.length - 1] ?? '';
		if (!result.ok && commandNotFound(result.output)) {
			oracleCfg = previous;
			return appendKindLine(
				[
					`Not recorded: the shell could not find the program in \`${failed}\`.`,
					clipToolOutput('shell', result.output, 600),
					'Use a command that exists in this environment (check the project docs and the installed tools), then call set_verify_command again.',
				].join('\n'),
				'command_not_found'
			);
		}
		await opts.bridge.writeRaw(ORACLE_FILE, serializeOracleConfig(candidate));
		opts.onActivity?.({
			kind: 'checkpoint',
			label: 'Verification recorded',
			detail: candidate.commands.join(' → '),
		});
		return [
			`Recorded in ${ORACLE_FILE}: ${candidate.commands.join(' → ')}`,
			formatOracleResult(result, 'recorded verification'),
			result.ok
				? ''
				: 'The commands run but are red. If the failure is part of the task, fix it; if the commands are wrong for this project, call set_verify_command again with the right ones.',
		]
			.filter(Boolean)
			.join('\n');
	};

	// Remember what this session already explored (survives "continua") — ledger in
	// the system prompt, not a ban. fullyReadPaths / searchRepeat stay this-turn only
	// so Continue can read or search again instead of wrapping on restored refusals.
	if (opts.sessionId && opts.sessionStore && !opts.isolated) {
		const prior = opts.sessionStore.get(opts.sessionId)?.toolTraces ?? [];
		const cap = toolResultCharCap(getContextBudget(opts.numCtx));
		for (const t of prior) {
			if (!t.success) continue;
			const p =
				typeof t.arguments?.path === 'string'
					? String(t.arguments.path).replace(/\\/g, '/').replace(/\/+/g, '/').toLowerCase()
					: '';
			if (MUTATING.has(t.name)) {
				// Later writes make earlier reads/lists stale.
				const changed = [p, String(t.arguments?.oldPath ?? ''), String(t.arguments?.newPath ?? '')]
					.map(x => canonicalizePathKey(x))
					.filter(Boolean);
				const stale = changed.flatMap(readAliasesFor);
				invalidatePaths(resultCache, readPathsSeen, readMaxEnd, stale);
				for (const k of stale) fullyReadPaths.delete(k);
				for (const k of [...resultCache.keys()]) if (k.startsWith('list:')) resultCache.delete(k);
				listPathsSeen.clear();
				continue;
			}
			if (t.name === 'list' && p) {
				listPathsSeen.add(p);
				if (t.output) {
					resultCache.set(`list:${p}`, t.output.slice(0, cap));
				}
			}
			if (t.name === 'read' && p) {
				readPathsSeen.add(p);
				const start = Math.max(1, Number(t.arguments.startLine ?? t.arguments.offset ?? 1) || 1);
				const limit = Math.max(1, Number(t.arguments.limit ?? 120) || 120);
				const parsed = parseReadCoverage(t.output ?? '');
				const end = parsed?.end ?? start + limit - 1;
				readMaxEnd.set(p, Math.max(readMaxEnd.get(p) ?? 0, end));
				if (parsed?.total) {
					// Whole file already seen — treat as fully covered so re-reads soft-hit.
					if (parsed.end >= parsed.total) {
						readMaxEnd.set(p, Math.max(readMaxEnd.get(p) ?? 0, parsed.total));
					}
				}
				resultCache.set(`readwin:${p}@${start}@${limit}`, (t.output ?? '').slice(0, cap));
			}
		}
	}

	let systemWithMemory = system;
	if (readPathsSeen.size || listPathsSeen.size) {
		const mem = [
			'Paths opened earlier in this chat:',
			listPathsSeen.size ? `Folders: ${[...listPathsSeen].join(', ')}` : '',
			readPathsSeen.size
				? `Files: ${[...readPathsSeen]
						.map(p => {
							const end = readMaxEnd.get(p);
							return end ? `${p} (L1-${end})` : p;
						})
						.join(', ')}`
				: '',
		]
			.filter(Boolean)
			.join('\n');
		systemWithMemory = `${system}\n\n${mem}`;
	}

	// Cursor-style: light continuity — path index + few recent tool bodies (not the whole tour).
	const priorSession =
		opts.sessionId && opts.sessionStore && !opts.isolated ? opts.sessionStore.get(opts.sessionId) : undefined;
	const priorTurnMap = foldLegacySteerMessages(priorSession?.messages ?? [], priorSession?.toolTraces ?? []).oldToNew;
	const priorTraces = remapLegacyTurns(priorSession?.toolTraces ?? [], priorTurnMap);
	const priorProtocol = remapLegacyTurns(priorSession?.toolProtocol ?? [], priorTurnMap);
	const tracesForPrior = tracesForPriorContext(priorTraces, priorProtocol);
	const contextTokens = getContextBudget(opts.numCtx);
	const memoryCap = memoryBlocksCharBudget(contextTokens);
	const priorShare = Math.min(priorTranscriptCharBudget(contextTokens), Math.floor(memoryCap * 0.55));
	let priorTranscript = buildPriorAgentTranscript(
		tracesForPrior,
		priorShare,
		contextTokens,
		priorSession?.rollingSummary
	);
	if (!priorTranscript && priorTraces.length && priorSession?.rollingSummary?.trim()) {
		priorTranscript = `### Rolling summary\n${clipData(priorSession.rollingSummary.trim(), 1500)}`;
	}
	let recordsBlock = '';
	let envBlock = '';
	if (opts.workspaceRoot && !opts.isolated) {
		try {
			const rolling = priorSession?.rollingSummary?.trim() ?? '';
			recordsBlock = await formatWorkRecordsForPrompt(opts.workspaceRoot, {
				maxChars: Math.max(400, memoryCap - priorShare),
				skipCheckpointDigest: rolling ? recordDigest(rolling) : undefined,
				sessionId: opts.sessionId,
			});
		} catch {
			recordsBlock = '';
		}
		try {
			envBlock = await formatEnvironmentForPrompt(opts.workspaceRoot, transcriptId);
		} catch {
			envBlock = '';
		}
	}
	const fitted = fitMemoryBlocks(
		[priorTranscript, envBlock, recordsBlock].filter((b): b is string => Boolean(b)),
		memoryCap
	);
	for (const piece of fitted) {
		systemWithMemory = `${systemWithMemory}\n\n${piece}`;
	}
	// Prior context / rolling summary stay model-only (Codex/Cline: no summary prose in the chat).
	if (fitted.some(b => b.includes('## Workspace memory'))) {
		opts.onActivity?.({
			kind: 'context',
			label: 'Workspace memory',
			detail: 'folders on disk',
		});
	}
	if (fitted.some(b => b.includes('## Work records'))) {
		opts.onActivity?.({
			kind: 'context',
			label: 'Work records',
			detail: '.CodeForge/memory/records',
		});
	}

	/** Git availability for this run (IDE probe). */
	let gitAvailable = true;
	try {
		await git.gitStatus();
	} catch {
		gitAvailable = false;
	}
	// Model-only scaffold plan under .CodeForge/plans (not shown in chat).
	// Scoped to session/task — never inject a stale plan from an unrelated task.
	let activeInternalPlan: InternalPlan | undefined;
	let pendingPlanAdvance: Promise<InternalPlan | undefined> | undefined;
	/** An item status changed or a plan path was written in this turn. */
	let planWorkThisTurn = false;
	let planFinishNudges = 0;
	let todosTouchedThisTurn = false;
	let askedUserThisTurn = false;
	const frozenSystem = reusedPrefix?.system || systemBase;
	if (opts.workspaceRoot && !opts.planMode && !opts.askMode && !opts.exploreOnly && !opts.isolated) {
		try {
			activeInternalPlan = await resolveCurrentPlan(opts.workspaceRoot, {
				task: opts.task,
				sessionId: opts.sessionId,
			});
			if (!activeInternalPlan && looksLikeScaffoldTask(opts.task)) {
				// Title-only seed; try one no-tools LLM call for items+paths.
				activeInternalPlan = await ensureScaffoldPlan(opts.workspaceRoot, opts.task, opts.sessionId);
				try {
					const planPrompt = [
						'Return ONLY JSON (no markdown) with this shape:',
						'{"items":[{"title":"...","paths":["rel/path",...]}]}',
						'At most 8 items. Paths are optional; omit paths when unknown.',
						`Task: ${opts.task.slice(0, 800)}`,
					].join('\n');
					const planRound = await postAgentRound(
						opts,
						`${(opts.baseUrl || defaultBase(opts.provider)).replace(/\/$/, '')}/chat/completions`,
						[
							{
								role: 'system',
								content: 'You decompose scaffold tasks into ordered file slices. Reply with JSON only.',
							},
							{ role: 'user', content: planPrompt },
						],
						1024,
						[],
						'none'
					);
					if (planRound.ok) {
						const raw = coerceMessageContent(planRound.data.choices?.[0]?.message?.content);
						const items = parseScaffoldPlanJson(raw);
						if (items?.length) {
							activeInternalPlan = await createInternalPlan(opts.workspaceRoot, {
								task: opts.task,
								sessionId: opts.sessionId,
								items,
							});
						}
					}
				} catch {
					/* keep title-only seed */
				}
			}
		} catch {
			/* best-effort */
		}
	}
	const memoryTail = systemWithMemory.startsWith(system)
		? systemWithMemory.slice(system.length).trim()
		: systemWithMemory;
	const variableTail = formatVariableTail([
		lean.markdown,
		memoryTail,
		activeInternalPlan ? formatPlanForPrompt(activeInternalPlan) : '',
	]);
	if (variableTail) {
		messages.push({ role: 'user', content: variableTail });
	}
	// Freeze messages[0] for the whole run — never reassign (packet/plan/compact/nuke reuse this string).
	messages[0] = { role: 'system', content: frozenSystem };
	if (!opts.isolated && opts.sessionId && opts.sessionStore) {
		const prefix: SessionPromptPrefix = {
			mode: prefixMode(opts),
			model: opts.model,
			system: frozenSystem,
			toolNames: [...seedActiveTools],
			skillCatalog: formatSkillCatalogForTool(),
		};
		if (typeof opts.sessionStore.setPromptPrefix === 'function') {
			await opts.sessionStore.setPromptPrefix(opts.sessionId, prefix);
		}
	}
	void cleanupToolOutputSpill(opts.workspaceRoot);
	const contextBudget = getContextBudget(opts.numCtx);
	let toolCap = toolResultCharCap(contextBudget);
	const exploreSubagentOn = readAiPref<boolean>('exploreSubagent', false) === true;
	const mcpAvailable = mcpAvailableEarly;
	const frozenSkillCatalog = reusedPrefix?.skillCatalog || formatSkillCatalogForTool();
	const compactAt = compactTokenThreshold(contextBudget, completionMaxTokens(contextBudget));
	opts.onActivity?.({
		kind: 'context',
		label: `contextBudget ${contextBudget}`,
		detail: `num_ctx=${contextBudget}; hard@${compactAt}; tool cap ${toolCap}; priorTx ${priorTranscriptCharBudget(contextBudget)}`,
	});
	const fitTools = toolsForRound(
		seedActiveTools,
		agentMode,
		opts.model,
		frozenSkillCatalog,
		frozenShellHints,
		opts.workspaceRoot,
		contractClass,
		mutateSurface
	);
	const historyFit = fitHistoryToPromptBudget(messages as ProtocolHistoryMessage[], {
		promptBudget: compactAt,
		toolCap,
		toolSchemaChars: JSON.stringify(fitTools).length,
	});
	replaceMessages(historyFit.messages as ChatMessage[]);
	if (historyFit.compactedDigest && opts.sessionId && opts.sessionStore && !opts.isolated) {
		const previous = opts.sessionStore.get(opts.sessionId)?.rollingSummary?.trim();
		const summary = previous ? `${previous}\n\n${historyFit.compactedDigest}` : historyFit.compactedDigest;
		await opts.sessionStore.setRollingSummary(opts.sessionId, summary);
	}

	// Ensure Agent Terminal is visible even before the first shell call
	try {
		await opts.bridge.prepareAgentTerminal?.();
	} catch {
		/* best-effort */
	}
	const reviewLog: string[] = [];
	let compactedOnce = false;
	let historyNukeOnce = false;
	let tokenCalibration = 1;
	let lastRealPromptTokens = 0;
	let contextOverflowRetries = 0;
	/** One retry for 502 / aborted stream when the user did not cancel. */
	let transientLlmRetries = 0;
	const taskId = opts.sessionId ?? `task-${Date.now()}`;
	const started = Date.now();
	const completionCap = completionMaxTokens(contextBudget);
	opts.onTaskUpdate?.({
		id: taskId,
		name: truncateHistory(opts.task, 60),
		status: 'running',
		model: opts.model,
		elapsed: 0,
	});

	const recordHandoff = async (): Promise<void> => {
		if (handoffDone) return;
		handoffDone = true;
		try {
			const rolling =
				opts.sessionId && opts.sessionStore ? opts.sessionStore.get(opts.sessionId)?.rollingSummary : undefined;
			const note = [durableNote, rolling].find(t => t && looksLikeStructuredSummary(t));
			if (note) {
				await saveWorkRecord(opts.workspaceRoot, { body: note, task: opts.task, sessionId: opts.sessionId });
			}
			const [repo, refs] = await Promise.all([
				gatherRepoSnapshotForHandoff(opts.workspaceRoot),
				discoverStatusRefs(opts.workspaceRoot),
			]);
			const modelFiles = statusUpdated ? [...writtenPaths] : [];
			await finishTurn({
				workspaceRoot: opts.workspaceRoot,
				isolated: opts.isolated,
				depth,
				task: opts.task,
				modelUpdated: statusUpdated,
				actionsSummary: summarizeActionsForLlm(actions),
				reviewLog: reviewLog.length ? reviewLog[reviewLog.length - 1] : undefined,
				files: uniqHandoffPaths([...writtenPaths, ...modelFiles]),
				openErrors: facts.openErrors,
				outcome: turnOutcome,
				blockedReason: turnBlockedReason,
				repo: repo ?? undefined,
				refs,
				rollingSummary: rolling,
				sessionId: opts.sessionId,
			});
		} catch {
			/* handoff is best-effort */
		}
	};

	const buildVerificationLedger = (): VerificationLedger => {
		const openPlanIds =
			activeInternalPlan?.items
				.filter(i => i.status === 'pending')
				.map(i => i.id)
				.slice(0, 12) ?? [];
		const openTodoIds = getTodos(opts.sessionId)
			.filter(t => t.status === 'pending' || t.status === 'in_progress')
			.map(t => t.id)
			.slice(0, 12);
		return {
			lastVerifyCommand: lastVerifyCommand || undefined,
			lastVerifyError: lastVerifyError || undefined,
			openPlanIds,
			openTodoIds,
		};
	};

	beginAgentTurn();
	try {
		let step = 0;
		/** Why the main tool loop ended (budget vs anti-loop). */
		let loopExit: 'budget' | 'stuck' | 'length' | undefined;
		let stuckCause = '';
		const tryRefundContinue = (): boolean => {
			if (refundedSteps >= MAX_REFUNDED_STEPS) return false;
			refundedSteps += 1;
			step -= 1;
			return true;
		};
		for (; step < stepBudget; step++) {
			submitExitThisStep = undefined;
			if (opts.cancelled() || opts.abortSignal?.aborted) {
				opts.onTaskUpdate?.({
					id: taskId,
					name: truncateHistory(opts.task, 60),
					status: 'cancelled',
					result: 'Cancelled',
					elapsed: Date.now() - started,
				});
				turnOutcome = 'cancelled';
				await closeOpenToolCalls('Cancelled by user');
				return 'Cancelled.';
			}

			const schemaTokens = Math.ceil(JSON.stringify(fitTools).length / 4);
			const tokEst = Math.max(
				calibratedTokens(estimateTokens(messages) + schemaTokens, tokenCalibration),
				lastRealPromptTokens
			);

			// Compact only when the window is actually filling up.
			// Do NOT hard-compact on a step timer — that wastes a 32k context (Cursor fills the window).
			// Context packet is assembled only inside hard compact (into the summary user message).
			if (tokEst > compactAt) {
				sm.transition('compacting');
				traceLoop('compact', { step: step + 1, rung: 'hard', tokensBefore: tokEst });
				opts.onActivity?.({
					kind: 'compact',
					label: 'Compacting context',
					toolStatus: 'running',
					toolCallId: 'phase:compact',
				});
				replaceMessages(
					await compactWithLlm(
						opts,
						frozenSystem,
						messages,
						actions,
						textHistoryForCompaction(history),
						facts,
						gates.compactStickyExtra(),
						buildReadLedger(),
						lastToolSymptom,
						buildVerificationLedger(),
						fitTools
					)
				);
				opts.onActivity?.({
					kind: 'compact',
					label: 'Context compacted',
					toolStatus: 'ok',
					toolCallId: 'phase:compact',
					detail: `budget ${contextBudget}`,
				});
				sm.transition('executing');
				if (
					!opts.isolated &&
					opts.sessionId &&
					opts.sessionStore &&
					typeof opts.sessionStore.setPromptHistory === 'function'
				) {
					await opts.sessionStore.setPromptHistory(opts.sessionId, historyWithoutSystem(messages));
				}
			}

			opts.onStatus?.(`Thinking… (step ${step + 1}/${stepBudget}${adaptive ? `, cap ${hardCap}` : ''})`, 'chat');
			opts.onActivity?.({
				kind: 'thinking',
				label: `Thinking… step ${step + 1}/${stepBudget}`,
			});
			opts.onTaskUpdate?.({
				id: taskId,
				name: truncateHistory(opts.task, 60),
				status: 'running',
				model: opts.model,
				elapsed: Date.now() - started,
				subtasks: actions.slice(-8).map((a, i) => ({
					id: `${taskId}-a${i}`,
					name: a,
					status: 'completed' as const,
				})),
			});

			if (opts.cancelled() || opts.abortSignal?.aborted) {
				opts.onTaskUpdate?.({
					id: taskId,
					name: truncateHistory(opts.task, 60),
					status: 'cancelled',
					result: 'Cancelled',
					elapsed: Date.now() - started,
				});
				turnOutcome = 'cancelled';
				await closeOpenToolCalls('Cancelled by user');
				return 'Cancelled.';
			}

			if (!webEvidenceDone && step >= 1) {
				webEvidenceDone = true;
				opts.onActivity?.({
					kind: 'context',
					label: 'Gathering evidence…',
					toolCallId: 'phase:prefetch',
					toolStatus: 'running',
				});
				const knowledge = await buildKnowledgeMarkdown({
					task: opts.task,
					allowWeb: !opts.humanInLoop,
				});
				opts.onActivity?.({
					kind: 'context',
					label: knowledge.usedWeb ? 'Web evidence ready' : `Repo evidence · ${knowledge.repoHits ?? 0} hits`,
					toolCallId: 'phase:prefetch',
					toolStatus: 'ok',
					detail: knowledge.markdown.slice(0, 200),
				});
				if (knowledge.markdown) {
					replaceMessages([
						...messages,
						{
							role: 'user',
							content: `Evidence gathered for this task after your first step${opts.humanInLoop ? '' : ' (web and repo)'}:\n${knowledge.markdown}`,
						},
					]);
				}
			}
			const llmStart = Date.now();
			normalizeToolProtocolHistory(messages as Parameters<typeof normalizeToolProtocolHistory>[0]);
			const sentTokenEstimate = estimateTokens(messages);
			phase = opts.basePhase
				? opts.basePhase === 'implement' && gates.buildRed
					? 'fix'
					: opts.basePhase
				: currentPhase(opts.task, { buildRed: gates.buildRed });
			const toolProfile = profileForTurn(phase, opts.task, {
				planMode: opts.planMode,
				coachMode: opts.coachMode,
				askMode: opts.askMode,
				exploreOnly: opts.exploreOnly,
			});
			toolCap = toolResultCharCap(contextBudget, toolProfile === 'explore' || toolProfile === 'ask');
			activeToolNames = withPlanTool(
				toolNamesFor(phase, opts.task, {
					weakProfile,
					allNames: allAgentToolNames(agentMode, workspaceStacks.stacks),
					planMode: opts.planMode,
					coachMode: opts.coachMode,
					askMode: opts.askMode,
					exploreOnly: opts.exploreOnly,
					mcpAvailable,
					exploreSubagent: exploreSubagentOn,
					toolGroups: enabledToolGroups,
				}),
				activeInternalPlan
			);
			if (effectOnlyTools) {
				activeToolNames = dropExploreTools(activeToolNames);
			}
			if (phase !== lastPhase) {
				opts.onActivity?.({
					kind: 'context',
					label: `Phase: ${phase} (${toolProfile})`,
					detail: [...activeToolNames].join(', '),
				});
				lastPhase = phase;
			}
			const roundTools = toolsForRound(
				seedActiveTools,
				agentMode,
				opts.model,
				frozenSkillCatalog,
				frozenShellHints,
				opts.workspaceRoot,
				contractClass,
				mutateSurface
			);
			if (!protocolSizedOnce) {
				protocolSizedOnce = true;
				const toolsChars = JSON.stringify(roundTools).length;
				emitProtocol('systemChars', String(frozenSystem.length));
				emitProtocol('toolsChars', String(toolsChars));
				const sessionHistory = history.reduce((n, m) => {
					const c = m.content;
					return n + (typeof c === 'string' ? c.length : JSON.stringify(c ?? '').length);
				}, 0);
				const priorLen = priorTranscript?.length ?? 0;
				const partsJson = JSON.stringify(
					promptPartBreakdown({
						system: Math.max(0, frozenSystem.length - priorLen),
						tools: toolsChars,
						task: opts.task.length,
						priorTranscript: priorLen,
						sessionHistory,
					})
				);
				emitProtocol('promptParts', partsJson);
				trace?.info('promptParts', partsJson);
			}
			const roundMaxTokens = preferShortCompletion
				? Math.min(completionCap, SHORT_COMPLETION_TOKENS)
				: completionCap;
			const escalatedThisRound = thinkingEscalation.nextRoundThinks();
			if (escalatedThisRound) {
				keepReasoningThisTurn = true;
				emitProtocol('escalatedRounds', '1');
			}
			prepareAgentRound({
				messages,
				keepReasoning: keepReasoningThisTurn,
				drainSteering: opts.drainSteering,
				sanitize: sanitizeMessages,
			});
			const thinkStampInput = {
				model: opts.model,
				thinkingSupported: opts.modelProfile?.thinking?.supported,
				planMode: !!opts.planMode,
				withTools: true,
				proseToolsOnly: !!opts.proseToolsOnly,
				reasoningEffort: opts.modelProfile?.thinking?.reasoningEffort,
				toolRoundThinking: opts.modelProfile?.thinking?.toolRounds === true,
				escalatedThinking: escalatedThisRound,
			};
			if (shouldDisableThinking(thinkStampInput) || shouldEnableThinking(thinkStampInput)) {
				const stamped = stampThinkTagOnLastUser(messages, shouldDisableThinking(thinkStampInput));
				messages.splice(0, messages.length, ...stamped);
			}
			const steerSignal = opts.beginSteerRound?.();
			const roundOpts: AgentLoopOptions = steerSignal
				? { ...opts, abortSignal: combineAbortSignals(opts.abortSignal, steerSignal) }
				: opts;
			let round: Awaited<ReturnType<typeof postAgentRound>>;
			try {
				round = await postAgentRound(
					roundOpts,
					url,
					messages,
					roundMaxTokens,
					roundTools,
					'auto',
					escalatedThisRound,
					'',
					keepReasoningThisTurn
				);
			} catch (err) {
				if (
					!steerInterruptedRound({
						steerAborted: !!steerSignal?.aborted,
						userCancelled: opts.cancelled(),
						userAborted: !!opts.abortSignal?.aborted,
					})
				) {
					throw err;
				}
				round = { ok: false, status: 499, errorText: 'steer', data: {} };
			}
			if (
				steerInterruptedRound({
					steerAborted: !!steerSignal?.aborted,
					userCancelled: opts.cancelled(),
					userAborted: !!opts.abortSignal?.aborted,
				})
			) {
				opts.onStreamingText?.('');
				opts.onStatus?.('Steering this turn…', 'chat');
				opts.onActivity?.({
					kind: 'checkpoint',
					label: 'Steering this turn',
					detail: 'Dropped the in-flight reply so the new note enters this round.',
				});
				if (tryRefundContinue()) continue;
				continue;
			}
			if (!round.ok) {
				const errText = round.errorText;
				trace?.error('LLM error', `${round.status}: ${errText.slice(0, 300)}`);
				opts.onActivity?.({
					kind: 'checkpoint',
					label: `LLM error ${round.status || ''}`.trim(),
					attention: true,
					detail: errText.slice(0, 400),
				});
				// Window overflow: shrink locally (a summarizing LLM call could overflow too) and retry.
				if (isContextOverflowError(round.status, errText) && contextOverflowRetries < 2) {
					contextOverflowRetries += 1;
					const over = parseOverflowTokens(errText);
					tokenCalibration = updateTokenCalibration(tokenCalibration, sentTokenEstimate, over.prompt);
					const aggressive = contextOverflowRetries > 1;
					replaceMessages(
						midCompactMessages(
							softCompactToolResults(
								messages as Parameters<typeof softCompactToolResults>[0],
								aggressive ? 700 : Math.floor(toolCap * 0.35),
								aggressive ? 0 : 3,
								aggressive ? 900 : 1800
							),
							frozenSystem,
							{ readLedger: buildReadLedger() }
						) as ChatMessage[]
					);
					normalizeToolProtocolHistory(messages as Parameters<typeof normalizeToolProtocolHistory>[0]);
					opts.onStatus?.(
						`Context full${over.prompt && over.ctx ? ` (${over.prompt}/${over.ctx})` : ''} — compacting and retrying…`
					);
					opts.onActivity?.({
						kind: 'compact',
						label: 'Context compacted',
						toolStatus: 'ok',
						toolCallId: 'phase:compact',
						detail: `overflow retry ${contextOverflowRetries}/2`,
					});
					if (tryRefundContinue()) continue;
				}
				// Server dropped the stream (502 / aborted) — retry once. Overflow has its own path.
				if (
					shouldRetryTransientLlm({
						status: round.status,
						errText,
						userCancelled: opts.cancelled(),
						userAborted: !!opts.abortSignal?.aborted,
						alreadyRetried: transientLlmRetries >= 1,
						isOverflow: isContextOverflowError(round.status, errText),
					})
				) {
					transientLlmRetries += 1;
					opts.onStatus?.('LLM connection dropped — retrying once…');
					opts.onActivity?.({
						kind: 'checkpoint',
						label: 'Retry LLM request',
						detail: errText.slice(0, 240),
					});
					if (tryRefundContinue()) continue;
					continue;
				}
				if (round.status === 408 || /timeout|timed out|cancelled/i.test(errText)) {
					opts.onActivity?.({
						kind: 'checkpoint',
						label: 'LLM timeout (408)',
						attention: true,
						detail: errText.slice(0, 240),
					});
				}
				// All providers: orphan tool_calls / broken tool turns → normalize and retry once.
				if (isBrokenToolHistoryError(round.status, errText) && !toolHistoryRepairedOnce) {
					toolHistoryRepairedOnce = true;
					const n = normalizeToolProtocolHistory(
						messages as Parameters<typeof normalizeToolProtocolHistory>[0]
					);
					opts.onStatus?.(
						n ? `Tool history repaired (${n}) — retrying…` : 'Invalid tool history — retrying…'
					);
					opts.onActivity?.({
						kind: 'checkpoint',
						label: 'Repaired tool history',
						detail: errText.slice(0, 200),
					});
					if (tryRefundContinue()) continue;
				}
				// Models like CodeGemma reject native tools — switch the whole loop to prose JSON tools.
				// Never for native Anthropic or for broken tool-history protocol errors.
				if (
					!opts.proseToolsOnly &&
					!isNativeAnthropic(opts) &&
					!isBrokenToolHistoryError(round.status, errText) &&
					(round.status === 400 || round.status === 404) &&
					/tool/i.test(errText)
				) {
					opts.proseToolsOnly = true;
					messages.push({
						role: 'user',
						content: [
							'The API rejected native tools for this model. From now on, call tools with JSON in the message content (no markdown fences):',
							'{"tool_calls":[{"id":"call_1","type":"function","function":{"name":"retrieve","arguments":{"query":"relevant files"}}}]}',
						].join('\n'),
					});
					opts.onStatus?.(`Model has no native tools (${opts.model}) — continuing in JSON mode…`);
					opts.onActivity?.({
						kind: 'checkpoint',
						label: 'Switched to prose tool mode',
						detail: `${opts.model}: ${errText.slice(0, 180)}`,
					});
					if (tryRefundContinue()) continue;
				}
				if (isTruncatedToolCallError(round.status, errText)) {
					truncatedToolRetries += 1;
					emitProtocol('badArgs', '1');
					emitProtocol(
						'sample',
						JSON.stringify({
							reason: 'truncated_tool_json',
							preview: errText.slice(0, 2000),
						})
					);
					const note = truncatedToolJsonNote(contractClass, mutateSurface, truncatedToolRetries >= 3);
					messages.push({ role: 'user', content: note });
					opts.onStatus?.(
						truncatedToolRetries >= 3
							? 'Invalid tool JSON — last retry with a shorter mutation…'
							: 'Invalid tool JSON — asking for a shorter mutation…'
					);
					opts.onActivity?.({
						kind: 'checkpoint',
						label: `Retry: invalid tool JSON (${truncatedToolRetries}/4)`,
						detail: errText.slice(0, 240),
					});
					if (truncatedToolRetries <= 4) {
						if (tryRefundContinue()) continue;
						continue;
					}
					turnOutcome = 'error';
					opts.onTaskUpdate?.({
						id: taskId,
						name: truncateHistory(opts.task, 60),
						status: 'failed',
						result: 'truncated tool JSON',
						elapsed: Date.now() - started,
					});
					await flushProtocol();
					return [
						'Stopped: the model kept sending incomplete/invalid tool JSON (usually an edit/write that was too large or mixed with XML).',
						'Ask to continue and specify a small patch (one function), or break the change into steps.',
						'',
						summarizeActionsForLlm(actions),
					].join('\n');
				}
				if (isBrokenToolHistoryError(round.status, errText) && !compactedOnce) {
					compactedOnce = true;
					replaceMessages(
						await compactWithLlm(
							opts,
							frozenSystem,
							messages,
							actions,
							textHistoryForCompaction(history),
							facts,
							gates.compactStickyExtra(),
							buildReadLedger(),
							lastToolSymptom,
							buildVerificationLedger(),
							fitTools
						)
					);
					normalizeToolProtocolHistory(messages as Parameters<typeof normalizeToolProtocolHistory>[0]);
					opts.onStatus?.('Gateway lost context — retrying with compacted history…');
					if (tryRefundContinue()) continue;
				}
				if (isBrokenToolHistoryError(round.status, errText) && !historyNukeOnce) {
					historyNukeOnce = true;
					const digest = [
						`Task: ${opts.task}`,
						summarizeActionsForLlm(actions),
						reviewLog.length ? `Last checkpoint: ${reviewLog[reviewLog.length - 1]}` : '',
						'The earlier tool transcript was invalid and was reset; the progress above is what happened so far. Files may be read again as needed.',
					]
						.filter(Boolean)
						.join('\n');
					replaceMessages([
						{ role: 'system', content: frozenSystem },
						{ role: 'user', content: digest },
					]);
					opts.onStatus?.('Invalid history — minimal reset, retrying…');
					opts.onActivity?.({
						kind: 'checkpoint',
						label: 'Nuked broken tool history',
						detail: errText.slice(0, 200),
					});
					if (tryRefundContinue()) continue;
				}
				if (isBrokenToolHistoryError(round.status, errText)) {
					if (isNativeAnthropic(opts)) {
						throw new Error(`LLM error ${round.status}: ${errText}`);
					}
					return runProseToolFallback(opts, messages, actions);
				}
				throw new Error(`LLM error ${round.status}: ${errText}`);
			}
			truncatedToolRetries = 0;
			toolHistoryRepairedOnce = false;
			contextOverflowRetries = 0;
			transientLlmRetries = 0;

			const data = round.data;
			tokenCalibration = updateTokenCalibration(
				tokenCalibration,
				sentTokenEstimate,
				data.usage?.prompt_tokens ?? data.usage?.input_tokens
			);
			const realIn = Number(data.usage?.prompt_tokens ?? data.usage?.input_tokens ?? 0) || 0;
			if (realIn > 0) {
				lastRealPromptTokens = realIn;
			}
			const usedTokens = lastRealPromptTokens || calibratedTokens(sentTokenEstimate, tokenCalibration);
			const limitTokens = opts.numCtx && opts.numCtx > 0 ? opts.numCtx : 0;
			const cacheUsage = readPromptCacheUsage(data.usage, data.timings);
			if (limitTokens > 0 && usedTokens > 0) {
				opts.onContextUsage?.({
					used: usedTokens,
					limit: limitTokens,
					cacheKnown: cacheUsage.known,
					...(cacheUsage.cachedTokens !== undefined ? { cachedTokens: cacheUsage.cachedTokens } : {}),
					...(cacheUsage.cacheWriteTokens !== undefined
						? { cacheWriteTokens: cacheUsage.cacheWriteTokens }
						: {}),
				});
			}
			trace?.llm({
				label: `step ${step + 1}`,
				durationMs: Date.now() - llmStart,
				tokensIn: data.usage?.prompt_tokens ?? data.usage?.input_tokens,
				tokensOut: data.usage?.completion_tokens ?? data.usage?.output_tokens,
				detail: formatPromptCacheTrace(cacheUsage),
			});

			const callDuration = Date.now() - llmStart;
			turnWallMs += callDuration;
			const tokensInCall = Number(data.usage?.prompt_tokens ?? data.usage?.input_tokens ?? 0) || 0;
			const tokensOutCall = Number(data.usage?.completion_tokens ?? data.usage?.output_tokens ?? 0) || 0;
			if (tokensInCall > 0) turnPromptTokens = tokensInCall;
			if (tokensOutCall > 0) turnCompletionTokens += tokensOutCall;
			const serverTps = Number(data.timings?.predicted_per_second);
			if (Number.isFinite(serverTps) && serverTps > 0 && tokensOutCall > 0) {
				turnServerTpsNum += serverTps * tokensOutCall;
				turnServerTpsDen += tokensOutCall;
			} else if (typeof data.generationMs === 'number' && data.generationMs > 0 && tokensOutCall > 0) {
				turnGenerationMs += data.generationMs;
			} else if (
				typeof data.timings?.predicted_ms === 'number' &&
				data.timings.predicted_ms > 0 &&
				tokensOutCall > 0
			) {
				turnGenerationMs += data.timings.predicted_ms;
			}

			const msg = data.choices?.[0]?.message;
			if (!msg) {
				throw new Error('Empty LLM response');
			}
			const finishReason = String(
				data.choices?.[0]?.finish_reason ?? data.choices?.[0]?.stop_reason ?? ''
			).toLowerCase();
			const tokensOut = Number(data.usage?.completion_tokens ?? data.usage?.output_tokens ?? 0) || 0;

			let toolCalls = normalizeToolCalls(msg.tool_calls ?? []);
			modelCallSeq += 1;
			const outboundPrefix = round.outboundPrefix;
			const prefixEqualsPrevious =
				lastOutboundPrefix && outboundPrefix
					? outboundPrefixContinues(lastOutboundPrefix, outboundPrefix)
					: undefined;
			if (outboundPrefix) lastOutboundPrefix = outboundPrefix;
			opts.onModelCall?.({
				index: modelCallSeq,
				requestStartMs: llmStart - turnStartMs,
				firstTokenMs: data.firstTokenAt !== undefined ? data.firstTokenAt - turnStartMs : undefined,
				requestToFirstTokenMs: data.firstTokenAt !== undefined ? data.firstTokenAt - llmStart : undefined,
				toolCalls: toolCalls.map(c => ({ id: c.id, name: c.function.name })),
				prefixRun,
				...(outboundPrefix
					? { prefixDigest: outboundPrefix.digest, prefixMessageCount: outboundPrefix.messageJson.length }
					: {}),
				...(prefixEqualsPrevious !== undefined ? { prefixEqualsPrevious } : {}),
				...(realIn > 0 ? { promptTokens: realIn } : {}),
				cacheKnown: cacheUsage.known,
				...(cacheUsage.cachedTokens !== undefined ? { cachedTokens: cacheUsage.cachedTokens } : {}),
				...(cacheUsage.cacheWriteTokens !== undefined
					? { cacheWriteTokens: cacheUsage.cacheWriteTokens }
					: {}),
			});
			const hadNativeToolCalls = toolCalls.length > 0;
			// Some local models put text in alternate fields or return huge empty generations
			const alt = msg as Record<string, unknown>;
			let content = coerceMessageContent(msg.content);
			const split = splitThinkContent(content);
			content = split.content;
			const thoughtFromFields =
				coerceMessageContent(alt.reasoning_content) ||
				coerceMessageContent(alt.reasoning) ||
				coerceMessageContent(alt.thinking);
			const thoughtRaw = (split.reasoning || thoughtFromFields || '').trim();
			content = content.trim();

			if (thoughtRaw && thoughtRaw !== content) {
				emitProtocol('reasoningRounds', '1');
				if (modelProfile.thinking.supported === undefined) {
					markThinkingSupported(modelProfile);
				}
			}

			// Local models (Tabby/Qwen/Granite) often paste tool_calls as JSON in `content`
			// instead of native message.tool_calls — lift them into real tool calls.
			if (!toolCalls.length && content) {
				const parsed = parseProseToolCalls(content, {
					profile: resolveModelFamilyProfile({ modelId: opts.model }),
					toolNames: roundTools.map(t => t.function.name),
				});
				if (parsed.length) {
					toolCalls = parsed;
					proseToolParseRetries = 0;
					emitProtocol('contentToolCalls', String(parsed.length));
					opts.onActivity?.({
						kind: 'checkpoint',
						label: 'Parsed tool_calls from text',
						detail: parsed.map(t => t.function.name).join(', '),
					});
				} else if (looksLikeToolJson(content) && proseToolParseRetries < 3) {
					proseToolParseRetries += 1;
					emitProtocol('badArgs', '1');
					emitProtocol(
						'sample',
						JSON.stringify({
							reason: 'tool_json_parse_failed',
							preview: content.slice(0, 2000),
						})
					);
					trace?.error('tool_json_parse_failed', content.slice(0, 400));
					opts.onActivity?.({
						kind: 'checkpoint',
						label: 'Tool JSON parse failed — retrying',
						detail: content.slice(0, 200),
					});
					messages.push({
						role: 'assistant',
						content,
					});
					messages.push({
						role: 'user',
						content: [
							'Your previous message looked like a tool call but was not valid JSON (Windows backslashes need escaping as \\\\; relative paths avoid this).',
							'Use the native tool protocol, or reply with only valid JSON (no markdown fences):',
							'{"tool_calls":[{"id":"call_1","type":"function","function":{"name":"write","arguments":{"path":"hello.txt","content":"Hello, World!"}}}]}',
						].join('\n'),
					});
					if (tryRefundContinue()) continue;
				}
			} else if (hadNativeToolCalls) {
				emitProtocol('nativeToolCalls', String(toolCalls.length));
			}

			traceLoop('step', {
				step: step + 1,
				tokensIn: Number(data.usage?.prompt_tokens ?? data.usage?.input_tokens ?? 0) || 0,
				tokensOut,
				finish: finishReason,
				tools: toolCalls.map(c => c.function.name),
			});

			// When tools came from prose JSON, don't keep the raw JSON as assistant chat content.
			// Never keep <think> / CoT in the message history (bloats the next round).
			const strippedContent = stripThinkBlocks(toolCalls.length && looksLikeToolJson(content) ? '' : content);
			const visible = visibleToolRoundText({
				content: strippedContent,
				thought: thoughtRaw,
				hasToolCalls: toolCalls.length > 0,
			});
			const assistantContent = stripCheckpointForChat(visible.content);
			if (visible.content.trim() && !assistantContent.trim() && !visible.thought) {
				turnReasoningParts.push(visible.content.slice(0, 12000));
				opts.onActivity?.({
					kind: 'thought',
					label: 'Thought',
					detail: visible.content.slice(0, 12000),
					toolCallId: `thought:${step + 1}`,
					durationMs: callDuration,
				});
			}
			if (visible.thought) {
				turnReasoningParts.push(visible.thought.slice(0, 12000));
				opts.onActivity?.({
					kind: 'thought',
					label: 'Thought',
					detail: visible.thought.slice(0, 12000),
					toolCallId: `thought:${step + 1}`,
					durationMs: callDuration,
				});
			}
			// Cursor timeline: the tool-round message stays above the cards of this round.
			if (toolCalls.length && assistantContent.trim()) {
				opts.onActivity?.({
					kind: 'prose',
					label: assistantContent.slice(0, 80),
					detail: assistantContent.slice(0, 12000),
					toolCallId: `prose:${step + 1}`,
					toolStatus: 'ok',
				});
				opts.onStreamingText?.('');
			}

			// finish_reason=length with tool_calls: only run if arguments parse strictly (no repair).
			if (toolCalls.length && finishReason === 'length') {
				const truncated = toolCalls.filter(tc => {
					const raw = String(tc.function?.arguments ?? '');
					try {
						JSON.parse(raw);
						return false;
					} catch {
						return true;
					}
				});
				if (truncated.length) {
					emitProtocol('lengthExits', '1');
					messages.push({
						role: 'assistant',
						content: assistantContent || '',
						tool_calls: toolCalls,
					});
					for (const tc of toolCalls) {
						messages.push({
							role: 'tool',
							tool_call_id: tc.id,
							name: tc.function.name,
							content: 'Not run: arguments were cut at the output limit. Retry with a smaller tool call.',
						});
						actions.push(`${tc.function.name} blocked (truncated-args)`);
					}
					if (lengthTruncationNudges < TOOL_LENGTH_RETRIES && step + 1 <= stepBudget) {
						lengthTruncationNudges += 1;
						messages.push({
							role: 'user',
							content: lengthCapNote(contractClass, mutateSurface),
						});
						opts.onActivity?.({
							kind: 'checkpoint',
							label: 'Truncated tool args — retry smaller tool',
							detail: truncated.map(t => t.function.name).join(', '),
						});
						if (tryRefundContinue()) continue;
						continue;
					}
					loopExit = 'length';
					opts.onActivity?.({
						kind: 'checkpoint',
						label: 'Stopped after truncated tool arguments',
						attention: true,
						detail: `${TOOL_LENGTH_RETRIES} continuations exhausted`,
					});
					break;
				}
			}

			if (!toolCalls.length) {
				if (opts.steeringPending?.() && step + 1 < stepBudget) {
					if (content.trim()) {
						messages.push({ role: 'assistant', content });
					}
					opts.onStatus?.('Steering this turn…', 'chat');
					opts.onActivity?.({
						kind: 'checkpoint',
						label: 'Steering this turn',
						detail: 'A note arrived before this reply closed the turn.',
					});
					continue;
				}
				const lastHarnessNote = messages[messages.length - 1];
				// A reply that only repeats the harness note just sent carries no answer.
				const echoesHarnessNote =
					lastHarnessNote?.role === 'user' &&
					messages.length > 2 &&
					typeof lastHarnessNote.content === 'string' &&
					content.trim() !== '' &&
					stripThinkSwitchTag(content) === stripThinkSwitchTag(lastHarnessNote.content);
				const ackEcho = isHarnessAckEcho(content);
				const trivial = isTrivialAssistantContent(content) || echoesHarnessNote || ackEcho;
				const hitLengthCap =
					finishReason === 'length' ||
					tokensOut >= 7500 ||
					(content.length >= 12000 && !looksLikeToolJson(content));
				const partialTool = looksLikeToolJson(content) || /<tool_call>|<function\s*=/i.test(content);
				const maxLengthRetries = partialTool ? TOOL_LENGTH_RETRIES : PROSE_LENGTH_RETRIES;

				// Completion budget ran out mid-answer: limited continuations (opencode-style).
				// Prose finish gets one extra retry under a short max_tokens cap.
				if (hitLengthCap && lengthTruncationNudges < maxLengthRetries && step + 1 <= stepBudget) {
					lengthTruncationNudges += 1;
					emitProtocol('lengthExits', '1');
					messages.push({ role: 'assistant', content: clipData(content || '(truncated)', 1500) });
					const note = partialTool ? lengthCapNote(contractClass, mutateSurface) : LENGTH_CAP_SUMMARY_NOTE;
					if (!partialTool) preferShortCompletion = true;
					trace?.info('harness', String(note.length));
					messages.push({ role: 'user', content: note });
					opts.onStatus?.(
						`Truncated reply (max_tokens) — continuing (${lengthTruncationNudges}/${maxLengthRetries})…`
					);
					opts.onActivity?.({
						kind: 'checkpoint',
						label: partialTool
							? 'Truncated completion — retry smaller tool'
							: 'Truncated completion — short summary',
						detail: `finish_reason=${finishReason || '?'} tokensOut=${tokensOut}`,
					});
					if (tryRefundContinue()) continue;
				}
				if (hitLengthCap && lengthTruncationNudges >= maxLengthRetries) {
					loopExit = 'length';
					emitProtocol('lengthExits', '1');
					opts.onActivity?.({
						kind: 'checkpoint',
						label: 'Stopped after length truncations',
						attention: true,
						detail: `${maxLengthRetries} continuations exhausted`,
					});
					break;
				}

				// Model named a tool (announced it, or typed only the bare tool name) but never
				// called it — structural check against known tool identifiers, not a text guess.
				if (!trivial) {
					const phantom = detectPhantomToolUse({
						text: content,
						hasToolCalls: false,
						toolNames: activeToolNames,
					});
					if (
						phantom.isPhantom &&
						shouldRetryPhantomToolUse(phantomToolNudges, DEFAULT_PHANTOM_RETRY_CAP) &&
						step + 1 < stepBudget
					) {
						phantomToolNudges += 1;
						emitProtocol('phantomToolUse', '1');
						trace?.info('harness', phantom.reason ?? 'phantom tool use');
						messages.push({ role: 'assistant', content });
						messages.push({
							role: 'user',
							content: buildPhantomRetryPrompt(phantom.matchedToolName!),
						});
						opts.onActivity?.({
							kind: 'checkpoint',
							label: 'Named a tool without calling it — retrying',
							detail: phantom.matchedToolName,
						});
						opts.onStatus?.(
							`Retrying ${phantom.matchedToolName} call (${phantomToolNudges}/${DEFAULT_PHANTOM_RETRY_CAP})…`
						);
						if (tryRefundContinue()) continue;
						continue;
					}
				}

				// Empty/trivial finish: one protocol retry, then accept (not an intent crutch).
				if ((!content || trivial) && emptyFinishNudges < 2 && step + 1 < stepBudget) {
					emptyFinishNudges += 1;
					emitProtocol('emptyReplies', '1');
					const note = ackEcho ? ACK_ECHO_NOTE : EMPTY_TURN_NOTE;
					trace?.info('harness', String(note.length));
					messages.push({ role: 'assistant', content: content || '(empty)' });
					messages.push({ role: 'user', content: note });
					continue;
				}

				const summary =
					content && !trivial
						? content
						: actions.length
							? `Stopped without a final reply from the model.\n${summarizeActionsForLlm(actions)}`
							: '(no response)';
				if (looksLikeToolJson(summary)) {
					await flushProtocol();
					return [
						'The model kept returning invalid tool JSON and ran out of retries.',
						'Disable "Require JSON responses" on this server, or ask again with a relative file path (e.g. hello.txt).',
						`Preview: ${summary.slice(0, 240)}`,
					].join('\n');
				}

				// Done is decided by the oracle: after changes, build/test must be green (or the model says blocked).
				const blocked = parseBlockedClaim(summary);
				const evidenceNote = unsupportedEvidenceNote(summary, evidenceBlob, {
					previous: prevShotGrid,
					latest: lastShotGrid,
				});
				if (evidenceNote && evidenceNudges < 1 && step + 1 < stepBudget && !opts.askMode) {
					evidenceNudges += 1;
					messages.push({ role: 'assistant', content: summary });
					messages.push({ role: 'user', content: evidenceNote });
					opts.onActivity?.({
						kind: 'checkpoint',
						label: 'Finish refused — claim is not in the tool results',
						detail: 'evidence only',
					});
					opts.onStatus?.('State only what a tool result showed.');
					continue;
				}
				if (isUserInputPunt(summary) && canvasInputNudges < 1 && step + 1 < stepBudget && !opts.askMode) {
					canvasInputNudges += 1;
					messages.push({ role: 'assistant', content: summary });
					messages.push({ role: 'user', content: CANVAS_INPUT_NOTE });
					opts.onActivity?.({
						kind: 'checkpoint',
						label: 'Finish refused — send the key',
						detail: 'browser_key clicks the canvas and holds the key',
					});
					opts.onStatus?.('Call browser_key. Do not ask the user to click the canvas.');
					continue;
				}
				const visualPunt = isCanvasScreenshotPunt(blocked ?? summary);
				if (visualPunt && step + 1 < stepBudget && !opts.askMode) {
					const needShot = !sawBrowserScreenshot && canvasScreenshotNudges < 1;
					const useShot = sawBrowserScreenshot && canvasScreenshotNudges < 2;
					if (needShot || useShot) {
						canvasScreenshotNudges += 1;
						messages.push({ role: 'assistant', content: summary });
						messages.push({
							role: 'user',
							content: sawBrowserScreenshot
								? CANVAS_SCREENSHOT_BLOCKED_NOTE
								: CANVAS_SCREENSHOT_REQUIRED_NOTE,
						});
						opts.onActivity?.({
							kind: 'checkpoint',
							label: sawBrowserScreenshot
								? 'Finish refused — use the screenshot'
								: 'Finish refused — screenshot the canvas',
							detail: 'canvas pixels are in browser_screenshot',
						});
						opts.onStatus?.('Call browser_screenshot. Do not ask the user to open the URL.');
						continue;
					}
				}
				// Exploration-only then prose: refuse finish (structural tool counts — not user-phrase matchers).
				if (
					finishAgentTurn({
						refuseDiag: shouldRefuseDiagFinish({
							planMode: opts.planMode,
							askMode: opts.askMode,
							exploreOnly: opts.exploreOnly,
							coachMode: opts.coachMode,
							statusQuestion,
							blocked: !!blocked,
							effectfulCount,
							anyToolCount,
							diagFinishNudges,
							maxDiagFinishNudges: modelProfile.finish.maxDiagFinishNudges,
							requireEffect: opts.basePhase === 'implement',
							humanInLoop: opts.humanInLoop,
						}),
					}) === 'continue' &&
					step + 1 < stepBudget
				) {
					diagFinishNudges += 1;
					trace?.info('harness', String(DIAG_ONLY_FINISH_NOTE.length));
					if (summary.trim()) {
						proseSoFar = proseSoFar ? `${proseSoFar}\n\n${summary.trim()}` : summary.trim();
					}
					messages.push({ role: 'assistant', content: summary });
					messages.push({ role: 'user', content: DIAG_ONLY_FINISH_NOTE });
					opts.onActivity?.({
						kind: 'checkpoint',
						label: 'Finish refused — need effectful tool',
						detail: `explore-only (${anyToolCount} tools, 0 effectful)`,
					});
					opts.onStatus?.('Continue: apply a change with tools, or reply blocked:…');
					continue;
				}
				const openPlanItems = activeInternalPlan?.items.filter(i => i.status === 'pending') ?? [];
				const openTodos = getTodos(opts.sessionId).filter(
					t => t.status === 'pending' || t.status === 'in_progress'
				);
				const planRefuse =
					shouldRefusePlanFinish({
						planMode: opts.planMode,
						askMode: opts.askMode,
						exploreOnly: opts.exploreOnly,
						coachMode: opts.coachMode,
						statusQuestion,
						blocked: !!blocked,
						askedUser: askedUserThisTurn,
						pendingItems: openPlanItems.length,
						planWorkThisTurn,
						planFinishNudges,
					}) && step + 1 < stepBudget;
				const todoRefuse =
					!planRefuse &&
					shouldRefuseTodoFinish({
						planMode: opts.planMode,
						askMode: opts.askMode,
						exploreOnly: opts.exploreOnly,
						coachMode: opts.coachMode,
						statusQuestion,
						blocked: !!blocked,
						askedUser: askedUserThisTurn,
						pendingTodos: openTodos.length,
						todoWorkThisTurn: todosTouchedThisTurn || successfulWriteCount > 0,
						nudges: planFinishNudges,
					}) &&
					step + 1 < stepBudget;
				if (planRefuse || todoRefuse) {
					planFinishNudges += 1;
					const note = planRefuse
						? planKeepGoingNote(openPlanItems[0], openPlanItems.length)
						: todoKeepGoingNote(openTodos[0], openTodos.length);
					const nextLabel = planRefuse
						? `[${openPlanItems[0].id}] ${openPlanItems[0].title}`
						: `[${openTodos[0].id}] ${openTodos[0].content}`;
					trace?.info('harness', String(note.length));
					if (summary.trim()) {
						proseSoFar = proseSoFar ? `${proseSoFar}\n\n${summary.trim()}` : summary.trim();
					}
					messages.push({ role: 'assistant', content: summary });
					messages.push({ role: 'user', content: note });
					opts.onActivity?.({
						kind: 'checkpoint',
						label: planRefuse
							? 'Plan has open items — continuing'
							: 'Checklist has open items — continuing',
						detail: nextLabel,
					});
					opts.onStatus?.(planRefuse ? `Continue plan: ${nextLabel}` : `Continue checklist: ${nextLabel}`);
					continue;
				}
				const changedFiles = successfulWriteCount > 0;
				const staleNone =
					!!oracleCfg?.none &&
					changedFiles &&
					!!opts.workspaceRoot &&
					(await workspaceHasBuildMarkers(opts.workspaceRoot));
				if (
					staleNone &&
					!blocked &&
					!opts.planMode &&
					!opts.askMode &&
					!opts.exploreOnly &&
					!opts.coachMode &&
					gates.cfg.requireBuildAfterWrites &&
					noVerificationNudges < MAX_NO_VERIFICATION_NUDGES &&
					step + 1 < stepBudget
				) {
					noVerificationNudges += 1;
					trace?.info('harness', String(STALE_NONE_NOTE.length));
					messages.push({ role: 'assistant', content: summary });
					messages.push({ role: 'user', content: STALE_NONE_NOTE });
					opts.onActivity?.({
						kind: 'checkpoint',
						label: 'Finish refused — verification record is stale',
						detail: ORACLE_FILE,
					});
					opts.onStatus?.('Continue: record how this project is verified…');
					continue;
				}
				let doneNote = '';
				let loggedExperimentRound = false;
				if (
					!oracleCfg &&
					changedFiles &&
					!opts.planMode &&
					!opts.askMode &&
					!opts.exploreOnly &&
					!opts.coachMode
				) {
					oracleCfg = detectOracle(opts.workspaceRoot, nodeOracleFs);
				}
				if (
					!blocked &&
					changedFiles &&
					!oracleCfg &&
					opts.workspaceRoot &&
					!opts.planMode &&
					!opts.askMode &&
					!opts.exploreOnly &&
					!opts.coachMode &&
					gates.cfg.requireBuildAfterWrites &&
					noVerificationNudges < MAX_NO_VERIFICATION_NUDGES &&
					step + 1 < stepBudget
				) {
					noVerificationNudges += 1;
					trace?.info('harness', String(NO_VERIFICATION_NOTE.length));
					messages.push({ role: 'assistant', content: summary });
					messages.push({ role: 'user', content: NO_VERIFICATION_NOTE });
					opts.onActivity?.({
						kind: 'checkpoint',
						label: 'Finish refused — no verification recorded',
						detail: `${successfulWriteCount} write(s), no ${ORACLE_FILE}`,
					});
					opts.onStatus?.('Continue: find and record how this project is verified…');
					continue;
				}
				const openGoal =
					depth === 0 &&
					!!opts.sessionId &&
					!!opts.sessionStore &&
					opts.sessionStore.get(opts.sessionId)?.goal?.status === 'open';
				if (
					!blocked &&
					changedFiles &&
					!opts.planMode &&
					!opts.coachMode &&
					(gates.cfg.requireBuildAfterWrites || openGoal) &&
					hasVerifyCommands() &&
					(writesSinceOracle > 0 || !gates.hasVerifiedGreen())
				) {
					const result = await runOracleNow('finish check');
					const roundFiles = [...writtenPaths];
					const logRound = async (kept: boolean) => {
						if (!experimentOn) return;
						await appendRoundResult(opts.workspaceRoot, {
							kept,
							feature: opts.task.slice(0, 200),
							commands: result.commands,
							failedTests: result.failedTests,
							errors: result.errors.slice(0, 12).map(e => `${e.code} ${e.file}:${e.line}`),
							files: roundFiles,
							at: new Date().toISOString(),
						});
						loggedExperimentRound = true;
					};
					if (!result.ok && oracleRejections < MAX_ORACLE_REJECTIONS && step + 1 < stepBudget) {
						oracleRejections += 1;
						thinkingEscalation.note('oracle_red');
						if (experimentOn) {
							const journal = getEditJournal();
							const turn = journal.getTurn();
							try {
								const n = await journal.revertTurns(turn, {
									write: (p, c) => opts.bridge.writeRaw(p, c),
									delete: p => opts.bridge.deleteRaw(p),
									readRaw: p => opts.bridge.readRaw(p),
								});
								opts.onActivity?.({
									kind: 'checkpoint',
									label: 'Experiment round undone',
									detail: n > 0 ? `Reverted ${n} file(s)` : 'No journaled files',
								});
							} catch (err) {
								trace?.info(
									'harness',
									`experiment revert failed: ${err instanceof Error ? err.message : String(err)}`
								);
							}
							await logRound(false);
							successfulWriteCount = 0;
							writtenPaths.clear();
							writesSinceOracle = 0;
						}
						const note = oracleRejectNote(oracleNote(result, 'finish check'));
						trace?.info('harness', String(note.length));
						messages.push({ role: 'assistant', content: summary });
						messages.push({
							role: 'user',
							content: experimentOn
								? `${note}\n\nExperiment loop: this round was undone. Start the next attempt from the clean tree.`
								: note,
						});
						opts.onStatus?.(`Oracle red — continuing (${oracleRejections}/${MAX_ORACLE_REJECTIONS})…`);
						continue;
					}
					if (!result.ok) {
						await logRound(false);
						doneNote = finalReplyNote('still-red', result.commands[result.commands.length - 1]);
						turnOutcome = 'blocked';
					} else {
						await logRound(true);
					}
				} else if (!blocked && changedFiles && oracleCfg?.none && !staleNone) {
					doneNote = finalReplyNote('none', oracleCfg.none);
				} else if (
					!blocked &&
					changedFiles &&
					!oracleCfg &&
					!gates.hasVerifiedGreen() &&
					gates.cfg.requireBuildAfterWrites
				) {
					doneNote = finalReplyNote('unverified');
					turnOutcome = 'blocked';
					turnBlockedReason = 'unverified';
				}

				if (
					!blocked &&
					shouldRequestSpecSelfCheck({
						planMode: opts.planMode,
						askMode: opts.askMode,
						exploreOnly: opts.exploreOnly,
						coachMode: opts.coachMode,
						statusQuestion,
						blocked: !!blocked,
						verifiedGreen: gates.hasVerifiedGreen(),
						writtenSourceCount: writtenSourcePaths.size,
						readSpecCount: readSpecPaths.size,
						writtenTestCount: writtenTestPaths.size,
						specCheckNudges,
						specSelfCheckEnabled: modelProfile.finish.specSelfCheckEnabled,
						specSelfCheckMaxNudges: modelProfile.finish.specSelfCheckMaxNudges,
						humanInLoop: opts.humanInLoop,
					}) &&
					step + 1 < stepBudget
				) {
					specCheckNudges += 1;
					specCheckActive = true;
					const note = specSelfCheckNote({
						sourcePaths: [...writtenSourcePaths],
						specPaths: [...readSpecPaths],
						testPaths: [...writtenTestPaths],
						scratchDir: ensureScratchDir(),
					});
					trace?.info('harness', String(note.length));
					messages.push({ role: 'assistant', content: summary });
					messages.push({ role: 'user', content: note });
					opts.onActivity?.({
						kind: 'checkpoint',
						label: 'Spec edge-case check',
						detail: `${writtenSourcePaths.size} source, ${readSpecPaths.size} spec, ${writtenTestPaths.size} tests`,
					});
					opts.onStatus?.('Spec edge-case check before finish…');
					continue;
				}

				if (
					!blocked &&
					shouldRequestRuntimeVerify({
						planMode: opts.planMode,
						askMode: opts.askMode,
						exploreOnly: opts.exploreOnly,
						coachMode: opts.coachMode,
						statusQuestion,
						blocked: !!blocked,
						verifiedGreen: !hasVerifyCommands() || gates.hasVerifiedGreen(),
						writtenSourceCount: writtenSourcePaths.size,
						runtimeObserveCount,
						runtimeVerifyNudges,
						humanInLoop: opts.humanInLoop,
						browserToolsOn: enabledToolGroups.includes('browser'),
					}) &&
					step + 1 < stepBudget
				) {
					runtimeVerifyNudges += 1;
					const note = runtimeVerifyNote({
						sourcePaths: [...writtenSourcePaths],
						scratchDir: ensureScratchDir(),
						browserToolsOn: enabledToolGroups.includes('browser'),
						devServerUrl,
					});
					trace?.info('harness', String(note.length));
					messages.push({ role: 'assistant', content: summary });
					messages.push({ role: 'user', content: note });
					opts.onActivity?.({
						kind: 'checkpoint',
						label: 'Runtime verify',
						detail: `${writtenSourcePaths.size} source, ${runtimeObserveCount} runtime observes`,
					});
					opts.onStatus?.('Runtime verify: run the changed code and observe…');
					continue;
				}

				// Do not block the user-visible reply on update_status. An extra model
				// round here felt like lag; the harness records a stop point in recordHandoff().

				// Ask/Explore never mutate; finish gates would only stall the UI after a correct answer.
				if (!blocked && !opts.askMode && !opts.exploreOnly && !opts.coachMode) {
					const finishDecision = await decideGates(
						enabledGates(getGateRegistry().list(), governance.getState().guardrails),
						extGateSession
					);
					if (finishDecision.action !== 'allow') {
						let accepted = false;
						if (finishDecision.action === 'require-approval') {
							const approval = await ApprovalDialog.show({
								sessionTitle: opts.sessionTitle,
								tool: 'finish',
								arguments: {},
								risk: 'medium',
								reason: finishDecision.reason,
							});
							trace?.record({
								type: 'approval',
								label: 'finish',
								detail: approval.approved ? 'gate approved' : 'gate denied',
							});
							accepted = approval.approved;
						}
						if (!accepted) {
							if (gateFinishRejections < MAX_GATE_FINISH_REJECTIONS && step + 1 < stepBudget) {
								gateFinishRejections += 1;
								const note = `Not finished: ${finishDecision.reason}`;
								trace?.info('harness', String(note.length));
								messages.push({ role: 'assistant', content: summary });
								messages.push({ role: 'user', content: note });
								opts.onStatus?.(
									`Guardrail held the finish (${gateFinishRejections}/${MAX_GATE_FINISH_REJECTIONS})…`
								);
								continue;
							}
							doneNote += `\n\nGuardrail: ${finishDecision.reason}`;
						}
					}
				}

				if (
					experimentOn &&
					!loggedExperimentRound &&
					!blocked &&
					changedFiles &&
					!opts.planMode &&
					!opts.coachMode &&
					gates.hasVerifiedGreen()
				) {
					// Mid-turn oracle already green — still record a kept round once.
					await appendRoundResult(opts.workspaceRoot, {
						kept: true,
						feature: opts.task.slice(0, 200),
						files: [...writtenPaths],
						at: new Date().toISOString(),
					});
				}

				// Auto-lock per feature: plan turn that wrote checks creates checks.lock.
				// Agent turns lock earlier, after the new checks exist and fail.
				if (opts.planMode && !opts.coachMode && !blocked) {
					const lockable = collectLockablePaths([...writtenPaths]);
					if (lockable.length) {
						try {
							const lock = await writeChecksLock(opts.workspaceRoot, lockable, {
								feature: opts.task.slice(0, 200),
							});
							if (lock) {
								opts.onActivity?.({
									kind: 'checkpoint',
									label: 'Experiment loop armed',
									detail: `Locked ${lock.paths.length} check path(s)`,
								});
								doneNote +=
									`\n\nExperiment loop: locked ${lock.paths.length} check path(s) for the next build turn:\n` +
									lock.paths.map(p => `- ${p}`).join('\n');
							}
						} catch (err) {
							const msg = err instanceof Error ? err.message : String(err);
							doneNote += `\n\nExperiment loop: failed to write checks.lock (${msg}).`;
						}
					}
				}

				const requireCompletionTool =
					depth === 0 &&
					agentBuild &&
					!opts.planMode &&
					!opts.askMode &&
					!opts.exploreOnly &&
					!opts.coachMode &&
					!statusQuestion;
				const verificationOutstanding =
					successfulWriteCount > 0 &&
					gates.cfg.requireBuildAfterWrites &&
					!gates.hasVerifiedGreen() &&
					!oracleCfg?.none;
				if (
					turnOutcome !== 'blocked' &&
					shouldRefuseCompletionFinish({
						requireCompletionTool,
						blocked: !!blocked,
						askedUser: askedUserThisTurn,
						effectfulWriteCount: successfulWriteCount,
						pendingPlanItems: planWorkThisTurn ? openPlanItems.length : 0,
						pendingTodos: todosTouchedThisTurn || successfulWriteCount > 0 ? openTodos.length : 0,
						verificationOutstanding,
						submitted: false,
					}) &&
					step + 1 < stepBudget
				) {
					trace?.info('harness', String(COMPLETION_TOOL_REMINDER.length));
					if (summary.trim()) {
						proseSoFar = proseSoFar ? `${proseSoFar}\n\n${summary.trim()}` : summary.trim();
					}
					messages.push({ role: 'assistant', content: summary });
					messages.push({ role: 'user', content: COMPLETION_TOOL_REMINDER });
					opts.onActivity?.({
						kind: 'checkpoint',
						label: 'Finish refused — call submit_and_exit',
						detail: `writes=${successfulWriteCount} plan=${openPlanItems.length} todos=${openTodos.length}`,
					});
					opts.onStatus?.('Continue: verify and call submit_and_exit…');
					continue;
				}

				if (
					!blocked &&
					experimentOn &&
					checksLock &&
					changedFiles &&
					gates.hasVerifiedGreen() &&
					freshReviewRounds < 2 &&
					!opts.planMode &&
					!opts.coachMode
				) {
					freshReviewRounds += 1;
					const reviewed = await runReviewPipeline(opts, {
						forced: true,
						maxFindings: 5,
						writeReport: false,
					});
					const findings = (reviewed ?? '').split('\n').filter(line => /^-\s+\S+:\d+\s+—/.test(line));
					if (findings.length) {
						messages.push({ role: 'assistant', content: summary });
						messages.push({
							role: 'user',
							content: [
								'Fresh review found issues. Fix them. The reviewer does not approve its own work.',
								...findings.slice(0, 5),
							].join('\n'),
						});
						opts.onStatus?.('Fresh review — fix findings…');
						continue;
					}
				}

				const stillRed = /Oracle: build\/test is still red/i.test(doneNote);
				if (blocked) turnOutcome = 'blocked';
				else if (stillRed) turnOutcome = 'blocked';
				else if (turnOutcome !== 'blocked') turnOutcome = 'done';
				if (turnOutcome === 'done' && openGoal && goalRun.closeRequested) {
					const closed = await applyGoalClose('finish');
					if (closed !== 'done') {
						turnOutcome = 'blocked';
						turnBlockedReason = closed;
					}
				}
				turnBlockedReason = blocked ?? (stillRed ? 'oracle still red' : turnBlockedReason);
				opts.onTaskUpdate?.({
					id: taskId,
					name: truncateHistory(opts.task, 60),
					status: turnOutcome === 'done' ? 'completed' : 'failed',
					result: summary.slice(0, 200),
					elapsed: Date.now() - started,
				});
				opts.onActivity?.({
					kind: 'checkpoint',
					label: turnOutcome === 'done' ? 'Turn summary' : 'Blocked',
					detail: blocked ?? (stillRed ? 'oracle still red' : summarizeActionsForLlm(actions).slice(0, 400)),
					...(turnOutcome === 'done' ? {} : { attention: true }),
				});
				emitTurnMetrics();
				// Cursor / Claude Focus: the bubble is the last answer, not concatenated tool-round CoT.
				const trimmedSummary = summary.trim();
				const finalProse = trimmedSummary || proseSoFar;
				if (looksLikeStructuredSummary(finalProse)) {
					durableNote = finalProse;
					const tldr = tldrFromSummary(finalProse);
					if (tldr && opts.sessionId && stateDbEnabled()) {
						try {
							setSessionTldr(opts.sessionId, tldr);
						} catch {
							/* search still uses the message body */
						}
					}
				}
				let transcriptTail = doneNote;
				if (experimentOn && !blocked && !opts.coachMode && !opts.planMode && depth === 0) {
					const rounds = await readRoundResults(opts.workspaceRoot);
					const lockForCoach = await readChecksLock(opts.workspaceRoot);
					const habitsFile = await readHabitsFile(opts.workspaceRoot);
					const featureKey = lockForCoach ? featureKeyFromLock(lockForCoach) : opts.task || '';
					if (
						shouldRunCoach(rounds, {
							featureKey,
							coachedFeatures: habitsFile.coachedFeatures,
						})
					) {
						opts.onStatus?.('Coach: proposing habit…', 'log');
						opts.onActivity?.({
							kind: 'checkpoint',
							label: 'Method coach',
							detail: 'JSON habit from experiment results',
						});
						try {
							const coachReply = await runAgentWithTools({
								...opts,
								task: coachTaskPrompt(rounds, opts.task),
								coachMode: true,
								planMode: false,
								humanInLoop: false,
								isolated: true,
								history: [],
								maxSteps: 4,
								depth: depth + 1,
								onStatus: text => opts.onStatus?.(`[coach] ${text}`, 'log'),
								onActivity: ev => opts.onActivity?.({ ...ev, label: `[coach] ${ev.label}` }),
							});
							const applied = await applyCoachReply(opts.workspaceRoot, coachReply, rounds, lockForCoach);
							transcriptTail += `\n\n### Method coach\n${applied.summary}`;
						} catch (err) {
							const msg = err instanceof Error ? err.message : String(err);
							transcriptTail += `\n\n### Method coach\n(failed: ${msg})`;
						}
					}
				}
				await appendTranscript(opts.workspaceRoot, transcriptId, {
					type: 'assistant',
					text: `${finalProse}${transcriptTail}`.slice(0, 8000),
					at: new Date().toISOString(),
				});
				opts.onLoopExit?.(turnOutcome === 'done' ? 'done' : 'stuck');
				// Clear the live "Thinking… step N" line so the webview does not stay pending.
				opts.onStatus?.('');
				await flushProtocol();
				return finalProse;
			}

			messages.push({
				role: 'assistant',
				content: assistantContent || '',
				tool_calls: toolCalls,
				...(keepReasoningThisTurn && visible.thought ? { reasoning_content: visible.thought } : {}),
			});
			if (assistantContent.trim() && !toolCalls.length) {
				proseSoFar = assistantContent.trim();
			}
			lengthTruncationNudges = 0;
			preferShortCompletion = false;
			emptyFinishNudges = 0;

			const stepFingerprints: string[] = [];

			/** Read-only tools from one model step. I/O overlaps; results commit in call order. */
			interface ParallelIoJob {
				call: (typeof toolCalls)[number];
				name: string;
				args: Record<string, unknown>;
				fingerprint: string;
				priorFails: number;
				pathKey: string;
				toolAdvice: string[];
				readStart: number;
				readLimit: number;
				readWindowKey: string;
				readAliases: string[];
				/** Test files on disk before this shell ran. */
				testPathsBefore?: string[];
			}
			const lane: ParallelIoJob[] = [];

			const noteIdenticalCall = (fingerprint: string, content: string, toolName = ''): string => {
				const { note } = loopDetector.recordCall(fingerprint, hashResult(content));
				if (note) thinkingEscalation.note('loop_note');
				if (note && isExploreToolName(toolName)) return repeatedExploreRefusal(note);
				return note ? `${note}\n${content}` : content;
			};

			const statusTouchedPaths = (): string[] =>
				[...readPathsSeen, ...listPathsSeen, ...writtenSourcePaths, ...writtenTestPaths, ...readSpecPaths].map(
					p => canonicalizePathKey(p)
				);

			const runIoJob = async (
				job: ParallelIoJob
			): Promise<{ output: string; durationMs: number; threw: boolean }> => {
				const toolStart = Date.now();
				try {
					if (job.name === 'shell' && opts.workspaceRoot) {
						job.testPathsBefore = listExistingTestPaths(opts.workspaceRoot);
					}
					const output =
						job.name === 'set_verify_command'
							? await recordVerification(job.args)
							: await executeTool(opts, job.name, job.args, job.call.id, depth, {
									gitAvailable,
									touchedPaths: statusTouchedPaths(),
								});
					void appendTranscript(opts.workspaceRoot, transcriptId, {
						type: 'tool_call',
						name: job.name,
						arguments: job.args,
						at: new Date().toISOString(),
					});
					void appendTranscript(opts.workspaceRoot, transcriptId, {
						type: 'tool_result',
						name: job.name,
						output,
						at: new Date().toISOString(),
					});
					return { output, durationMs: Date.now() - toolStart, threw: false };
				} catch (toolErr) {
					return {
						output:
							`Tool "${job.name}" threw: ` +
							(toolErr instanceof Error ? toolErr.message : String(toolErr)),
						durationMs: Date.now() - toolStart,
						threw: true,
					};
				}
			};

			const commitExecuted = async (
				job: ParallelIoJob,
				ran: { output: string; durationMs: number; threw: boolean }
			): Promise<void> => {
				const {
					call,
					name,
					args,
					fingerprint,
					priorFails,
					pathKey,
					toolAdvice,
					readStart,
					readLimit,
					readWindowKey,
					readAliases,
				} = job;
				let output = ran.output;
				const durationMs = ran.durationMs;
				if (name === 'retrieve') {
					retrieveRanThisTurn = true;
				}
				let success: boolean;
				if (ran.threw) {
					success = false;
					loopDetector.recordFailure(output);
					failedFingerprints.set(fingerprint, priorFails + 1);
					const threwContent = noteIdenticalCall(fingerprint, output.slice(0, toolCap));
					messages.push({
						role: 'tool',
						tool_call_id: call.id,
						name,
						content: threwContent,
					});
					actions.push(`${name} threw`);
					opts.onActivity?.({
						kind: 'tool',
						label: `${name} failed`,
						tool: name,
						toolCallId: call.id,
						toolStatus: 'failed',
						success: false,
						detail: output.slice(0, 300),
					});
					trace?.tool({ name, durationMs, success: false, detail: output.slice(0, 120) });
					return;
				}
				success = isToolSuccess(name, output);
				if (name === 'shell' && success && opts.workspaceRoot && job.testPathsBefore?.length) {
					const gone = missingTestPaths(opts.workspaceRoot, job.testPathsBefore);
					if (gone.length) {
						output = `${shellRemovedTestsRefusal(gone)}\n\n${output}`;
						success = false;
					}
				}
				if (!success) loopDetector.recordFailure(output);
				else if (name === 'write' || name === 'edit' || name === 'apply_patch')
					loopDetector.recordSuccessfulWrite();
				anyToolCount += 1;
				{
					const cmdForCap =
						name === 'dotnet'
							? dotnetCommandLine(args)
							: name === 'shell'
								? String(args.command ?? '')
								: undefined;
					const effectfulForCap = success && isEffectfulTool(name, cmdForCap, effectfulTools, args);
					const capDecision = exploreCap.onTool(name, effectfulForCap);
					if (capDecision === 'escalate') {
						emitProtocol('explore_cap_escalate', `streak=${exploreCap.streak()}`);
						emitProtocol('exploreCapHits');
						thinkingEscalation.note('loop_note');
					} else if (capDecision === 'refuse') {
						emitProtocol('explore_cap', `streak=${exploreCap.streak()}`);
						emitProtocol('exploreCapHits');
						thinkingEscalation.note('loop_note');
					}
					if (success && isExploreToolName(name)) {
						emitProtocol('exploreCalls');
					}
				}
				if (success) {
					resultCache.set(fingerprint, output);
					if (pathKey) {
						touchedPaths.add(pathKey);
					}
					{
						const cmdForRuntime =
							name === 'dotnet'
								? dotnetCommandLine(args)
								: name === 'shell'
									? String(args.command ?? '')
									: undefined;
						const effectfulNow = isEffectfulTool(name, cmdForRuntime, effectfulTools, args);
						if (effectfulNow) {
							effectfulCount += 1;
							effectOnlyTools = false;
							if (opts.runStats) opts.runStats.effectful += 1;
						}
						if (
							countsAsRuntimeObserve(
								name,
								cmdForRuntime,
								oracleCfg?.commands,
								enabledToolGroups.includes('browser')
							)
						) {
							runtimeObserveCount += 1;
						}
					}
					if (name === 'browser_click' || name === 'browser_type' || name === 'browser_navigate') {
						if (/UI changed after action/i.test(output)) {
							uiChangeCount += 1;
							unchangedStreak = 0;
							roundHadUiChange = true;
						} else if (/UI UNCHANGED after action/i.test(output)) {
							unchangedStreak += 1;
							roundHadUiUnchanged = true;
						} else {
							unchangedStreak = 0;
						}
					}
					if (isRuntimeObserveTool(name)) {
						const urlMatch = output.match(/^URL:\s*(\S+)/m)?.[1] ?? '';
						lastBlockingRuntimeIssues = blockingRuntimeIssueLines(
							collectIssueLinesFromSummary(output),
							urlMatch
						);
					}
				} else {
					failedFingerprints.set(fingerprint, priorFails + 1);
					failedAtWriteCount.set(fingerprint, successfulWriteCount);
					if (
						(name === 'edit' || name === 'apply_patch') &&
						/old_string was not found|hunk \d+:|apply_patch:/i.test(output)
					) {
						thinkingEscalation.note('edit_miss');
						output = appendKindLine(output, 'edit_not_found');
						const oldRaw = String(args.old_string ?? '');
						const pathForScore = String(args.path ?? '');
						const disk = pathForScore ? await opts.bridge.readRaw(pathForScore) : undefined;
						const sample = JSON.stringify({
							reason: 'edit_not_found',
							tool: name,
							path: pathForScore,
							oldHead: oldRaw.slice(0, 200),
							bestScore: disk !== undefined ? Number(bestSimilarScore(disk, oldRaw).toFixed(3)) : null,
							prefixStripped: readLinePrefixStripped(oldRaw),
						});
						emitProtocol('sample', sample);
						trace?.info('sample', sample);
					}
					if (name === 'browser_click' || name === 'browser_type' || name === 'browser_navigate') {
						unchangedStreak = 0;
					}
					if (isRuntimeObserveTool(name)) {
						const urlMatch = output.match(/^URL:\s*(\S+)/m)?.[1] ?? '';
						const issues = blockingRuntimeIssueLines(
							collectIssueLinesFromSummary(output),
							urlMatch || 'http://localhost/'
						);
						if (issues.length) lastBlockingRuntimeIssues = issues;
					}
				}

				const shellLike = name === 'shell' || name === 'dotnet';
				if (shellLike) {
					const cmdStr = name === 'dotnet' ? dotnetCommandLine(args) : String(args.command ?? '');
					// Timeouts are not build evidence — do not flip progressMarker via buildRed.
					const timedOut = /\[Timeout\]/i.test(output) || /^exit\s+124\b/m.test(output);
					const buildAdvice = timedOut ? undefined : gates.onShellResult(cmdStr, success, output);
					if (gates.buildRed && gates.lastBuildErrors.length) {
						facts = mergeStableFacts(facts, { openErrors: gates.lastBuildErrors });
						if (buildAdvice) {
							opts.onActivity?.({
								kind: 'checkpoint',
								label: 'Build-fix mode',
								detail: gates.lastBuildErrors.slice(0, 3).join(' | '),
							});
						}
					} else if (success && !gates.buildRed) {
						facts = mergeStableFacts(facts, { openErrors: [] });
					}
					if (!success && (name === 'shell' || name === 'dotnet')) {
						if (name === 'shell') {
							output = enrichShellFailure(cmdStr, output, opts.workspaceRoot);
						}
						if (/^kind:\s+/m.test(output) || commandNotFound(output)) {
							lastToolSymptom = clipToolOutput(name, output, 400);
						}
						try {
							const learned = await learnFromShellFailure(opts.workspaceRoot, cmdStr, output);
							if (learned) {
								output = `${output}\n\n${learned.adviceBlock}`;
								opts.onActivity?.({
									kind: 'checkpoint',
									label: 'Lesson learned',
									detail: learned.lesson.id,
								});
							}
						} catch {
							/* best-effort */
						}
					} else if (name === 'shell' && success) {
						const original = String(args.command ?? '');
						const stripped = stripUnixPipes(original);
						if (stripped.note) {
							try {
								const learned = await learnFromShellFailure(
									opts.workspaceRoot,
									original,
									stripped.note
								);
								if (learned) {
									output = `${output}\n\n${learned.adviceBlock}`;
									opts.onActivity?.({
										kind: 'checkpoint',
										label: 'Lesson learned',
										detail: learned.lesson.id,
									});
								}
							} catch {
								/* best-effort */
							}
						} else {
							try {
								const cleared = await learnFromShellSuccess(opts.workspaceRoot, original);
								if (cleared) {
									opts.onActivity?.({
										kind: 'checkpoint',
										label: 'Lesson cleared',
										detail: cleared.id,
									});
								}
							} catch {
								/* best-effort */
							}
						}
					}
				}
				if (name === 'todo_write' && success) todosTouchedThisTurn = true;
				if ((name === 'write' || name === 'edit' || name === 'apply_patch') && success) {
					const alreadyApplied = /Already applied/i.test(output);
					if (alreadyApplied) {
						output = appendKindLine(output, 'already_applied');
					}
					if (!alreadyApplied) {
						gates.onSuccessfulWrite(args.path);
						successfulWriteCount += 1;
						writesSinceOracle += 1;
						invalidateStartTestsCache(opts.workspaceRoot);
					}
					if (typeof args.path === 'string' && args.path.trim()) {
						const wp = args.path.replace(/\\/g, '/');
						writtenPaths.add(wp);
						const pk = canonicalizePathKey(wp);
						if (pk) readThisTurn.add(pk);
					}
					for (const touched of pathsTouchedByTool(name, args)) {
						writtenPaths.add(touched);
						if (isLockableCheckPath(touched)) {
							const key = canonicalizePathKey(touched) || touched;
							checksWrittenThisTurn.add(key);
							if (!checkOriginals.has(key)) {
								const body = await opts.bridge.readRaw(touched);
								if (typeof body === 'string') checkOriginals.set(key, body);
							}
							await ensureAcceptanceGate();
							if (acceptanceGateActive && opts.workspaceRoot) {
								const cmd = lockedCheckCommand(opts.workspaceRoot, [...checksWrittenThisTurn]);
								if (!cmd) {
									output = `${output}\n\n${checksNotRunRefusal()}`;
								} else {
									const ran = await opts.bridge.execute({
										id: `accept-${Date.now()}`,
										name: 'shell',
										arguments: { command: cmd },
										abortSignal: opts.abortSignal,
									});
									const ranOut = ran.success ? ran.output : `exit 1\n${ran.error ?? ''}`;
									const red = exitCodeOf(ranOut) !== 0;
									if (!red) {
										output = `${output}\n\n${checksStillGreenRefusal(cmd)}`;
									} else if (opts.humanInLoop) {
										const choice = await vscode.window.showInformationMessage(
											`Lock these acceptance checks?\n${[...checksWrittenThisTurn].join('\n')}`,
											'Lock checks',
											'Keep editing'
										);
										if (choice === 'Lock checks') {
											const lock = await writeChecksLock(
												opts.workspaceRoot,
												[...checksWrittenThisTurn],
												{
													feature: opts.task.slice(0, 200),
												}
											);
											if (lock) {
												checksLock = lock;
												lockedPaths = lockedScorePaths(lock);
												experimentOn = !opts.coachMode;
												acceptanceGateActive = false;
												output = `${output}\n\nHarness locked ${lock.paths.length} check path(s).`;
											}
										}
									} else {
										const lock = await writeChecksLock(
											opts.workspaceRoot,
											[...checksWrittenThisTurn],
											{
												feature: opts.task.slice(0, 200),
											}
										);
										if (lock) {
											checksLock = lock;
											lockedPaths = lockedScorePaths(lock);
											experimentOn = !opts.coachMode;
											acceptanceGateActive = false;
											output = `${output}\n\nHarness locked ${lock.paths.length} check path(s) after the new checks failed.`;
										}
									}
								}
							}
						}
					}
					if (
						activeInternalPlan &&
						typeof args.path === 'string' &&
						planListsPath(activeInternalPlan, args.path)
					) {
						planWorkThisTurn = true;
					}
					if (opts.workspaceRoot && writtenPaths.size && !opts.isolated) {
						pendingPlanAdvance = advancePlanAfterWrites(opts.workspaceRoot, writtenPaths, {
							task: opts.task,
							sessionId: opts.sessionId,
						});
					}
				}
				if (
					name === 'wiki_write' &&
					success &&
					String(args.id) === 'task-plan' &&
					opts.workspaceRoot &&
					!opts.isolated &&
					!opts.planMode &&
					/\bUpdated plan \S+ in \.CodeForge\/plans\//.test(output)
				) {
					activeInternalPlan = (await readCurrentPlan(opts.workspaceRoot)) ?? activeInternalPlan;
					planWorkThisTurn = true;
				}
				if (name === 'ask_user' && success) askedUserThisTurn = true;
				if (name === 'read' && success) {
					const pk = canonicalizePathKey(String(args.path ?? ''));
					if (pk) readThisTurn.add(pk);
				}
				if ((name === 'delete' || name === 'rename') && success) {
					gates.onSuccessfulWrite(name === 'rename' ? (args.newPath ?? args.path) : args.path);
					successfulWriteCount += 1;
					writesSinceOracle += 1;
					failedFingerprints.clear();
					invalidateStartTestsCache(opts.workspaceRoot);
				}
				if (
					name === 'dotnet' &&
					success &&
					/^(add_package|sln_add|add_reference|remove_package)$/i.test(String(args.action ?? ''))
				) {
					gates.onSuccessfulWrite(args.project ?? args.solution ?? args.path);
					successfulWriteCount += 1;
					writesSinceOracle += 1;
					failedFingerprints.clear();
				}
				if (name === 'update_status' && success) {
					statusUpdated = true;
				}

				facts = extractFactsFromTool(facts, name, args, output, success, opts.workspaceRoot);

				if (toolAdvice.length) {
					const advice = toolAdvice.join('\n\n');
					trace?.info('harness', String(advice.length));
					output = `${output}\n\n${advice}`;
				}
				if (opts.sessionId && opts.sessionStore) {
					await opts.sessionStore.setStableFacts(opts.sessionId, facts);
					await getSessionWikiStore().pushTool(opts.sessionId, name);
				}

				const spillCap = name === 'read' && readCoversWholeFile(output) ? output.length : toolCap;
				const spilled = await getArtifactStore().maybeSpill(output, {
					maxChars: spillCap,
					name: `${name}-${Date.now()}.txt`,
					type: 'tool-output',
					sessionId: opts.sessionId ?? undefined,
				});
				output = spilled.text;

				opts.onActivity?.({
					kind: 'tool',
					label: formatToolActivityLabel(name, args),
					tool: name,
					toolCallId: call.id,
					toolStatus: success ? 'ok' : 'failed',
					success,
					description: shellCardDescription(name, args),
					target: toolActivityTarget(name, args),
					path: toolActivityPath(args),
					detail: cleanToolDetailForUi(output).slice(0, 400),
				});

				trace?.tool({ name, durationMs, success, detail: output.slice(0, 120) });
				if (opts.sessionId && opts.sessionStore) {
					await opts.sessionStore.appendToolTrace(opts.sessionId, {
						id: call.id,
						name,
						arguments: summarizeArgs(name, args),
						output: output.slice(0, 8000),
						success,
						durationMs,
						turn: opts.turnIndex,
					});
					if (opts.sessionStore.get(opts.sessionId)?.state === 'paused') {
						await opts.sessionStore.updateState(opts.sessionId, 'running');
					}
				}

				actions.push(
					output.startsWith('FILE_NOT_FOUND:')
						? `${name} missing ${String(args.path ?? '')}`.trim()
						: success
							? `${name} ${String(args.path ?? args.oldPath ?? args.command ?? args.tool ?? args.task ?? args.query ?? '')}`.trim()
							: name === 'shell' && isShellNoiseFailure(String(args.command ?? ''), output)
								? 'shell failed (cmd-noise)'
								: `${name} failed`
				);

				if (name === 'read' && pathKey && success) {
					readPathsSeen.add(pathKey);
					readThisTurn.add(pathKey);
					if (readCoversWholeFile(output)) {
						for (const alias of readAliases.length ? readAliases : [pathKey]) {
							fullyReadPaths.add(alias);
						}
					}
					const parsed = parseReadCoverage(output);
					const endLine = parsed?.end ?? readStart + readLimit - 1;
					const startLine = parsed?.start ?? readStart;
					readMaxEnd.set(pathKey, Math.max(readMaxEnd.get(pathKey) ?? 0, endLine));
					if (parsed?.total && parsed.end >= parsed.total) {
						readMaxEnd.set(pathKey, Math.max(readMaxEnd.get(pathKey) ?? 0, parsed.total));
					}
					const wins = readWindows.get(pathKey) ?? [];
					wins.push({ start: startLine, end: endLine });
					readWindows.set(pathKey, wins);
					const diskBody = output;
					const prevMeta = readWindowKey ? readWindowBodies.get(readWindowKey) : undefined;
					if (prevMeta && diskBody === prevMeta.body) {
						output = `(unchanged since step ${prevMeta.step})\n${diskBody}`;
					}
					if (readWindowKey) {
						readWindowBodies.set(readWindowKey, { body: diskBody, step: step + 1 });
						resultCache.set(`readwin:${readWindowKey}`, diskBody);
					}
					const rel = String(args.path ?? '').replace(/\\/g, '/');
					if (/\.md$/i.test(rel) || /(^|\/)docs\//i.test(rel) || /(^|\/)cards?\//i.test(rel)) {
						readSpecPaths.add(rel);
					}
				}
				if (name === 'list' && pathKey && success) {
					listPathsSeen.add(pathKey);
					resultCache.set(`list:${pathKey}`, output);
				}

				if (
					success &&
					(name === 'write' || name === 'edit' || name === 'delete' || name === 'rename') &&
					pathKey
				) {
					const keys = new Set(readAliases.length ? readAliases : [pathKey]);
					if (name === 'rename' && typeof args.newPath === 'string') {
						keys.add(canonicalizePathKey(String(args.newPath)));
					}
					invalidatePaths(resultCache, readPathsSeen, readMaxEnd, keys);
					for (const k of keys) {
						for (const alias of readAliasesFor(k)) fullyReadPaths.delete(alias);
						searchRepeat.resetPath(k);
					}
					for (const cacheKey of [...resultCache.keys()]) {
						if (cacheKey.startsWith('list:') || cacheKey.startsWith('readwin:')) {
							resultCache.delete(cacheKey);
						}
					}
					for (const k of [...readWindowBodies.keys()]) {
						const base = k.split('#')[0] ?? k;
						if ([...keys].some(pk => base === pk || base.endsWith('/' + pk) || pk.endsWith('/' + base))) {
							readWindowBodies.delete(k);
						}
					}
					listPathsSeen.clear();
					const wroteRel = String(
						name === 'rename' ? (args.newPath ?? args.oldPath ?? '') : (args.path ?? '')
					).replace(/\\/g, '/');
					if (wroteRel) {
						if (isTestFilePath(wroteRel)) writtenTestPaths.add(wroteRel);
						else if (!/\.(md|json|ya?ml|txt)$/i.test(wroteRel)) writtenSourcePaths.add(wroteRel);
					}
				}

				if ((name === 'retrieve' || name === 'search') && success) {
					const q = String(args.query ?? args.pattern ?? '')
						.trim()
						.toLowerCase();
					if (q) retrieveQueriesSeen.add(`${name}:${q}`);
					if (name === 'search') {
						searchRepeat.record(pathKey || '.', q || String(args.pattern ?? ''));
					}
				}
				if (name === 'retrieve' && success) {
					output = annotateRetrieveWithReadMemory(output, readPathsSeen, readMaxEnd);
				}

				if (name === 'read' && pathKey && success) {
					const unchangedMarker = /^\(unchanged since step \d+\)\n/.exec(output)?.[0];
					const diskBody = unchangedMarker ? output.slice(unchangedMarker.length) : output;
					const { note } = loopDetector.recordCall(fingerprint, hashResult(diskBody));
					if (note) {
						thinkingEscalation.note('loop_note');
						output = isExploreToolName(name)
							? `${unchangedMarker ?? ''}${repeatedExploreRefusal(note)}`
							: `${note}\n${output}`;
					}
				} else {
					output = noteIdenticalCall(fingerprint, output, name);
				}

				const clipMax = name === 'read' && readCoversWholeFile(output) ? output.length : toolCap + 400;
				messages.push({
					role: 'tool',
					tool_call_id: call.id,
					name,
					content: await clipWithSpill(opts.workspaceRoot, name, output, clipMax, clipToolOutput),
				});
				if (success) {
					evidenceBlob = `${evidenceBlob}\n${output}`.slice(-12_000);
					if (name === 'browser_screenshot') {
						const grid = luminanceGrid(output);
						if (grid) {
							prevShotGrid = lastShotGrid;
							lastShotGrid = grid;
						}
					}
				}
				if (name === 'browser_screenshot' && success) sawBrowserScreenshot = true;
				if (name === 'browser_screenshot' || name === 'computer_screenshot') {
					const shot = consumePendingVision();
					if (success && shot && opts.visionCapable) {
						const mime = /^data:([^;,]+)/.exec(shot)?.[1] || 'image/png';
						messages.push({
							role: 'user',
							content: buildUserContent(
								'Screenshot from the tool above. Canvas and WebGL pixels are in this image. The text snapshot does not describe them.',
								[{ mime, dataUrl: shot }]
							),
						});
					}
				}
			};

			const flushLane = async (): Promise<void> => {
				if (!lane.length) return;
				const jobs = lane.splice(0, lane.length);
				const rans = await Promise.all(jobs.map(job => runIoJob(job)));
				await settleSubRuns(opts);
				for (let i = 0; i < jobs.length; i++) {
					await commitExecuted(jobs[i], rans[i]);
				}
			};

			const agentToolSchemas = Object.fromEntries(
				AGENT_TOOLS.map(t => [t.function.name, t.function.parameters as JsonSchemaLike])
			) as Record<string, JsonSchemaLike>;

			/** Same-path reads in this model step: one I/O, the rest are refused. */
			const waveReadPaths = new Set<string>();
			const waveSearchPaths = new Set<string>();

			const parallelBatch = toolCalls.every(c => {
				const n = String(c.function?.name ?? '');
				if (n === 'delegate_task') {
					return delegateModeOf(c.function?.arguments) !== 'plan' && !agentToolNeedsUserApproval(n);
				}
				return batchRunsInParallel([n], agentToolNeedsUserApproval);
			});
			const actionsAtBatchStart = actions.length;
			let roundHadUiChange = false;
			let roundHadUiUnchanged = false;

			/** submit_and_exit must see writes from the same batch — run it last. */
			const orderedToolCalls = [...toolCalls].sort((a, b) => {
				const aSub = String(a.function?.name ?? '') === 'submit_and_exit' ? 1 : 0;
				const bSub = String(b.function?.name ?? '') === 'submit_and_exit' ? 1 : 0;
				return aSub - bSub;
			});

			for (const call of orderedToolCalls) {
				if (opts.cancelled() || opts.abortSignal?.aborted) {
					lane.length = 0;
					ensureToolResultsForCalls(messages, toolCalls, 'Cancelled by user');
					turnOutcome = 'cancelled';
					await flushProtocol();
					return 'Cancelled.';
				}

				let args: Record<string, unknown> = {};
				try {
					args = parseToolArguments(call.function.arguments || '{}');
				} catch (parseErr) {
					const detail = parseErr instanceof Error ? parseErr.message : String(parseErr);
					emitProtocol('badArgs', '1');
					emitProtocol(
						'sample',
						JSON.stringify({
							reason: 'invalid_tool_args_json',
							tool: call.function.name,
							preview: String(call.function.arguments ?? '').slice(0, 2000),
						})
					);
					await flushLane();
					messages.push({
						role: 'tool',
						tool_call_id: call.id,
						name: call.function.name,
						content:
							`Invalid tool arguments JSON (${detail}). ` +
							`Call ${call.function.name} again with COMPLETE valid JSON. ` +
							`For write: keep content short and fully closed (no truncated strings).`,
					});
					actions.push(`${call.function.name} bad-args`);
					continue;
				}

				const toolAdvice: string[] = [];
				const normalized = normalizeToolCall({
					name: call.function.name,
					args,
					activeToolNames,
					workspaceRoot: opts.workspaceRoot,
					toolSchemas: agentToolSchemas,
				});
				if (normalized.notes.length) toolAdvice.push(...normalized.notes);
				if (call.function.name === 'shell' || call.function.name === 'dotnet') {
					try {
						const cmdPreview =
							call.function.name === 'dotnet' ? dotnetCommandLine(args) : String(args.command ?? '');
						const lessons = await getExtendedLessons(opts.workspaceRoot);
						const matched = lessonsForCommand(lessons, cmdPreview, 3);
						if (matched.length) {
							toolAdvice.push(
								['(lessons matching this command)', ...matched.map(formatLessonItem)].join('\n')
							);
						}
					} catch {
						/* best-effort */
					}
				}
				if (normalized.leakedArgs?.length) {
					if (!normalized.error) emitProtocol('badArgs', '1');
					emitProtocol(
						'sample',
						JSON.stringify({
							reason: normalized.error ? 'leaked_param_conflict' : 'leaked_param_repaired',
							tool: call.function.name,
							leakedArgs: normalized.leakedArgs,
							preview: String(call.function.arguments ?? '').slice(0, 2000),
						})
					);
				}
				if (normalized.error) {
					const unknown = /no tool named/i.test(normalized.error);
					emitProtocol(unknown ? 'unknownTools' : 'badArgs', '1');
					emitProtocol(
						'sample',
						JSON.stringify({
							reason: unknown ? 'unknown_tool' : 'normalize_error',
							tool: call.function.name,
							error: normalized.error.slice(0, 500),
							args: Object.keys(args),
						})
					);
					await flushLane();
					const notePrefix = normalized.notes.length ? `${normalized.notes.join(' ')}\n` : '';
					messages.push({
						role: 'tool',
						tool_call_id: call.id,
						name: normalized.name || call.function.name,
						content: `${notePrefix}${normalized.error}`,
					});
					actions.push(`${call.function.name} blocked (${unknown ? 'unknown tool' : 'bad-args'})`);
					continue;
				}
				let name = normalized.name;
				args = normalized.args;
				// Plano A: a second, Ajv-driven repair pass against the tool's real JSON Schema —
				// catches shapes `normalizeToolCall` above does not (stringified nested
				// arrays/objects, numeric/boolean strings, a mangled tool name) — only applied
				// when the repair actually lands on a schema-valid result.
				const schemaFix = repairToolCallAgainstSchema({
					toolName: name,
					args,
					schema: agentToolSchemas[name] as unknown as Record<string, unknown> | undefined,
					activeToolNames,
				});
				if (schemaFix.valid && schemaFix.appliedRules.length) {
					name = schemaFix.name;
					args = schemaFix.args;
					toolAdvice.push(`(auto-repaired arguments: ${schemaFix.appliedRules.join(', ')})`);
				}
				if (!parallelBatch || !isLaneTool(name, args)) {
					await flushLane();
				}
				const refuse = async (content: string, label: string) => {
					await flushLane();
					trace?.info('gate', `${name} blocked (${label})`);
					messages.push({ role: 'tool', tool_call_id: call.id, name, content });
					actions.push(`${name} blocked (${label})`);
					thinkingEscalation.note('guardrail_refusal');
					opts.onActivity?.({
						kind: 'tool',
						label: `${name} blocked (${label})`,
						detail: content.slice(0, 400),
						tool: name,
						toolCallId: call.id,
						toolStatus: 'failed',
						success: false,
					});
				};

				const catalogBlock = mcpCatalogRefusal(name, args, opts.workspaceRoot);
				if (catalogBlock) {
					await refuse(catalogBlock, 'mcp catalog');
					continue;
				}

				if (name === 'write' && typeof args.content === 'string' && args.content.length > 14000) {
					await refuse(
						'Not written: content is larger than one tool call can carry reliably (14k chars). Write the file in parts (write the first part, then add the rest with edit).',
						'too large'
					);
					continue;
				}

				if (statusQuestion && !activeToolNames.has(name)) {
					await refuse(
						`Tool "${name}" is not available on a status question. Answer from PROJECT STATUS. The only tool is update_status.`,
						'status'
					);
					continue;
				}

				if (!activeToolNames.has(name) && AGENT_TOOL_NAMES.has(name)) {
					await refuse(
						`Tool "${name}" is not available in the ${phase} phase. Available now: ${[...activeToolNames].join(', ')}.`,
						'phase'
					);
					continue;
				}

				if (name === 'submit_and_exit') {
					await flushLane();
					anyToolCount += 1;
					const summaryText = String(args.summary ?? '').trim();
					const verified = args.verified === true;
					const changedFiles = successfulWriteCount > 0;
					const submitNoneStale =
						!!oracleCfg?.none &&
						changedFiles &&
						!!opts.workspaceRoot &&
						(await workspaceHasBuildMarkers(opts.workspaceRoot));
					const submitOpenGoal =
						depth === 0 &&
						!!opts.sessionId &&
						!!opts.sessionStore &&
						opts.sessionStore.get(opts.sessionId)?.goal?.status === 'open';
					if (
						verified &&
						changedFiles &&
						hasVerifyCommands() &&
						!gates.hasVerifiedGreen() &&
						(gates.cfg.requireBuildAfterWrites || submitOpenGoal)
					) {
						await runOracleNow('submit_and_exit');
					}
					const decision = decideSubmitAndExit({
						summary: summaryText,
						verified,
						changedFiles,
						oracleGreen: gates.hasVerifiedGreen(),
						oracleNone: !!oracleCfg?.none && !submitNoneStale,
						hasVerifyCommands: hasVerifyCommands(),
						requireVerification: gates.cfg.requireBuildAfterWrites || submitOpenGoal,
						blockingRuntimeIssues: lastBlockingRuntimeIssues,
					});
					submitExitThisStep = decision;
					const toolOut =
						decision.action === 'done'
							? `Accepted. Turn complete.\n${decision.summary}`
							: decision.action === 'blocked'
								? `Blocked: ${decision.reason}`
								: submitUnverifiedNote(decision.detail);
					messages.push({
						role: 'tool',
						tool_call_id: call.id,
						name,
						content: toolOut,
					});
					actions.push(
						decision.action === 'done' ? 'submit_and_exit ok' : `submit_and_exit ${decision.action}`
					);
					opts.onActivity?.({
						kind: 'tool',
						label: decision.action === 'done' ? 'submit_and_exit' : `submit_and_exit (${decision.action})`,
						// The summary is the answer bubble. The chat row stays one line.
						detail: decision.action === 'done' ? '' : toolOut.slice(0, 400),
						tool: name,
						toolCallId: call.id,
						toolStatus: decision.action === 'done' ? 'ok' : 'failed',
						success: decision.action === 'done',
					});
					continue;
				}

				// Weak profile: a full rewrite of a large existing file loses code; edit is the tool for that.
				if (
					weakProfile &&
					name === 'write' &&
					gates.cfg.blockMassRewrite &&
					modelProfile.mutations.enforceMassRewriteGate &&
					typeof args.path === 'string'
				) {
					const existing = await opts.bridge.readRaw(String(args.path));
					const existingLines = existing?.split(/\r?\n/).length ?? 0;
					if (
						existing !== undefined &&
						existingLines > largeFileLines &&
						isPartialRewrite(existing, String(args.content ?? ''))
					) {
						await refuse(
							`Not written: ${args.path} already has ${existingLines} lines and most of them would stay the same. Change the parts that differ with edit (old_string → new_string).`,
							'large rewrite'
						);
						continue;
					}
					const contentLines = String(args.content ?? '').split(/\r?\n/).length;
					if (writeMaxLines > 0 && contentLines > writeMaxLines) {
						await refuse(
							`Not written: content is ${contentLines} lines (limit ${writeMaxLines} on weak profile). Write a minimal skeleton (<${largeFileLines} lines), then grow the file with edit one method/block at a time.`,
							'large write'
						);
						continue;
					}
				}

				if (
					name === 'write' ||
					name === 'edit' ||
					name === 'delete' ||
					name === 'rename' ||
					name === 'apply_patch'
				) {
					const blockedProd = pathsTouchedByTool(name, args).find(
						p =>
							p &&
							!isLockableCheckPath(p) &&
							!String(p).replace(/\\/g, '/').toLowerCase().startsWith('.codeforge/loop/')
					);
					if (blockedProd) {
						await ensureAcceptanceGate();
						if (acceptanceGateActive) {
							await refuse(productionWriteRefusal(blockedProd), 'acceptance gate');
							continue;
						}
					}
				}
				const mutatePath = String(args.path ?? args.oldPath ?? '').replace(/\\/g, '/');
				if (
					mutatePath &&
					(name === 'write' ||
						name === 'edit' ||
						name === 'delete' ||
						name === 'rename' ||
						name === 'apply_patch')
				) {
					const mutateKey = canonicalizePathKey(mutatePath);
					const existingBody = name === 'delete' ? '' : await opts.bridge.readRaw(mutatePath);
					const fileExists = name === 'delete' ? true : existingBody !== undefined;
					if (!turnOriginals.has(mutateKey)) {
						const original = name === 'delete' ? await opts.bridge.readRaw(mutatePath) : existingBody;
						turnOriginals.set(mutateKey, { path: mutatePath, body: original ?? '' });
					}
					const specRefusal = specCheckMutationRefusal({
						active: specCheckActive,
						tool: name,
						isTestPath: isTestFilePath(mutatePath),
						fileExists,
						inScratch: isInsideScratch(resolveWorkspaceAbsolute(opts.workspaceRoot, mutatePath)),
					});
					if (specRefusal) {
						await refuse(specRefusal, 'spec check');
						continue;
					}
					const isTestPath = isTestFilePath(`/${mutatePath}`);
					if (isTestPath && !testExistedAtStart.has(mutateKey)) {
						testExistedAtStart.set(
							mutateKey,
							!createdThisRun.has(mutateKey) &&
								existedBeforeTurn(opts.workspaceRoot, mutatePath, turnStartMs)
						);
					}
					const testRefusal = existingTestMutationRefusal({
						enabled: protectExistingTests,
						tool: name,
						path: mutatePath,
						isTestPath,
						existedAtTurnStart: testExistedAtStart.get(mutateKey) === true,
					});
					if (testRefusal) {
						await refuse(testRefusal, 'existing test');
						continue;
					}
					{
						const touched = pathsTouchedByTool(name, args);
						const blockedProd = (touched.length ? touched : [mutatePath]).find(
							p =>
								p &&
								!isLockableCheckPath(p) &&
								!String(p).replace(/\\/g, '/').toLowerCase().startsWith('.codeforge/loop/')
						);
						if (blockedProd) {
							await ensureAcceptanceGate();
							if (acceptanceGateActive) {
								await refuse(productionWriteRefusal(blockedProd), 'acceptance gate');
								continue;
							}
						}
					}
					if (
						protectExistingTests &&
						(name === 'edit' || name === 'write') &&
						isTestFilePath(mutatePath) &&
						typeof existingBody === 'string' &&
						(!createdThisRun.has(mutateKey) || checksWrittenThisTurn.has(mutateKey))
					) {
						const after =
							name === 'write'
								? String(args.content ?? '')
								: applyEditPreview(
										existingBody,
										String(args.old_string ?? ''),
										String(args.new_string ?? ''),
										Boolean(args.replace_all)
									);
						if (after !== undefined) {
							const baseline = checkOriginals.get(mutateKey) ?? existingBody;
							let missing = missingAssertions(baseline, after);
							if (missing.length) {
								const renamed = removedIdentifiers(await changedFilesThisTurn(), p =>
									isTestFilePath(`/${p}`)
								);
								missing = missingAssertions(baseline, after, renamed);
							}
							const assertionRefusal = assertionEditRefusal(mutatePath, missing);
							if (assertionRefusal) {
								await refuse(assertionRefusal, 'test assertion');
								continue;
							}
						}
					}
					if (name === 'write' && !fileExists) createdThisRun.add(mutateKey);
				}

				if (name === 'list') {
					const listPath = String(args.path ?? '.')
						.replace(/\\/g, '/')
						.replace(/^\.\//, '')
						.trim();
					const isRoot = !listPath || listPath === '.' || listPath === '/';
					if (Boolean(args.recursive) && isRoot) {
						args.recursive = false;
						toolAdvice.push(
							'(recursive listing of the workspace root is shallow — list a subfolder for more)'
						);
					}
				}

				if (name === 'read') {
					const range = normalizeReadRange(args);
					if (range.droppedWindow) {
						delete args.startLine;
						delete args.offset;
						delete args.limit;
						delete args.endLine;
					} else {
						if (range.startLine !== undefined) args.startLine = range.startLine;
						else delete args.startLine;
						if (range.limit !== undefined) args.limit = range.limit;
						else delete args.limit;
						delete args.offset;
						delete args.endLine;
					}
				}

				const fingerprint = toolFingerprint(name, args);
				stepFingerprints.push(fingerprint);
				const priorCount = recentFingerprints.filter(f => f === fingerprint).length;
				recentFingerprints.push(fingerprint);
				if (recentFingerprints.length > 40) {
					recentFingerprints.shift();
				}

				const pathKey =
					typeof args.path === 'string'
						? canonicalizePathKey(args.path)
						: typeof args.oldPath === 'string'
							? canonicalizePathKey(String(args.oldPath))
							: '';
				const cached = resultCache.get(fingerprint);
				const isReadonly = READONLY_TOOLS.has(name);
				const priorFails = failedFingerprints.get(fingerprint) ?? 0;

				// Same path + covered window tracking (fresh disk read always; unchanged marker after commit).
				const readStart = Math.max(1, Number(args.startLine ?? args.offset ?? 1) || 1);
				const readLimit = Math.max(1, Math.min(400, Number(args.limit ?? 120) || 120));
				const readAliases = readAliasesFor(pathKey);
				const readWindowKey = name === 'read' && pathKey ? `${pathKey}@${readStart}@${readLimit}` : '';

				// Identical failed command: not re-run (same input, same failure) unless files changed since.
				if (
					priorFails >= 1 &&
					(name === 'shell' || name === 'dotnet') &&
					failedAtWriteCount.get(fingerprint) === successfulWriteCount
				) {
					const refusal = noteIdenticalCall(
						fingerprint,
						[
							'Not run: this exact command already failed in this run and no file changed since.',
							'Change the command, or fix the files named in its output first.',
						].join('\n')
					);
					messages.push({ role: 'tool', tool_call_id: call.id, name, content: refusal });
					actions.push(`${name} advised (failed-repeat)`);
					continue;
				}
				// Identical edit/write/apply_patch that already failed (or duplicate in this step batch).
				const dupInStep = stepFingerprints.filter(f => f === fingerprint).length >= 2;
				if ((priorFails >= 1 || dupInStep) && (name === 'edit' || name === 'write' || name === 'apply_patch')) {
					const pk = canonicalizePathKey(String(args.path ?? ''));
					// Treat as failed so later identical calls in this run stay blocked.
					failedFingerprints.set(fingerprint, Math.max(priorFails, 1));
					let window = '';
					if (typeof args.path === 'string') {
						const raw = await opts.bridge.readRaw(String(args.path));
						if (raw !== undefined) {
							window =
								name !== 'write' && args.old_string
									? closestWindow(raw, String(args.old_string), 15)
									: numberedExcerpt(raw, 120);
						}
					}
					const refusal = noteIdenticalCall(
						fingerprint,
						[
							`Not run: this exact ${name} already failed in this run (same arguments).`,
							pk
								? `Copy the EXACT bytes into old_string from the window below, then edit with a shorter unique span.`
								: 'Re-read the target file and retry with different arguments.',
							'Do not repeat the same old_string/new_string. If the change is already present in the file, move on.',
							window ? `Current contents:\n${window}` : '',
						]
							.filter(Boolean)
							.join('\n')
					);
					await flushLane();
					messages.push({ role: 'tool', tool_call_id: call.id, name, content: refusal });
					actions.push(`${name} blocked (failed-repeat)`);
					continue;
				}

				// Soft-hit for readonly tools except read/list (those always go to disk).
				if (cached && priorCount >= 1 && isReadonly && name !== 'read' && name !== 'list') {
					await flushLane();
					const content = noteIdenticalCall(
						fingerprint,
						`(already in context — same ${name} result for the same arguments)\n${clipToolOutput(name, cached, toolCap)}`
					);
					messages.push({
						role: 'tool',
						tool_call_id: call.id,
						name,
						content,
					});
					if (!warnedFingerprints.has(fingerprint)) {
						warnedFingerprints.add(fingerprint);
						actions.push(`${name} cached`);
					}
					continue;
				}

				// Identical retrieve/search query (args may differ in k) — refuse, do not re-run.
				if (name === 'retrieve' || name === 'search') {
					const q = String(args.query ?? args.pattern ?? '')
						.trim()
						.toLowerCase();
					const qKey = q ? `${name}:${q}` : '';
					if (qKey && retrieveQueriesSeen.has(qKey)) {
						await flushLane();
						const content = repeatedExploreRefusal(`(identical ${name} query already explored this run)`);
						messages.push({
							role: 'tool',
							tool_call_id: call.id,
							name,
							content,
						});
						actions.push(`${name} advised (query-repeat)`);
						traceLoop('refusal', { step: step + 1, reason: 'query-repeat', tool: name });
						opts.onActivity?.({
							kind: 'protocol',
							label: `${name} refused`,
							detail: 'query-repeat',
						});
						loopDetector.recordCall(fingerprint, hashResult(content));
						thinkingEscalation.note('loop_note');
						emitProtocol('exploreQueryRepeats');
						continue;
					}
				}

				if (name === 'search') {
					const searchPath = pathKey || '.';
					const pattern = String(args.pattern ?? args.query ?? '');
					if (waveSearchPaths.has(searchPath) || searchRepeat.decide(searchPath, pattern) === 'refuse') {
						messages.push({
							role: 'tool',
							tool_call_id: call.id,
							name,
							content: SEARCH_PATH_REPEAT_REFUSAL,
						});
						actions.push(`${name} advised (path-repeat)`);
						traceLoop('refusal', {
							step: step + 1,
							reason: 'path-repeat',
							tool: name,
							path: searchPath,
						});
						opts.onActivity?.({
							kind: 'protocol',
							label: `${name} refused`,
							detail: 'path-repeat',
						});
						loopDetector.recordCall(fingerprint, hashResult(SEARCH_PATH_REPEAT_REFUSAL));
						thinkingEscalation.note('loop_note');
						emitProtocol('exploreQueryRepeats');
						continue;
					}
					waveSearchPaths.add(searchPath);
				}

				const readLimitRaw = args.limit;
				const readHasLimit =
					readLimitRaw !== undefined &&
					readLimitRaw !== null &&
					readLimitRaw !== '' &&
					Number.isFinite(Number(readLimitRaw));
				const readEnd = readHasLimit ? readStart + Math.floor(Number(readLimitRaw)) - 1 : readStart;
				const wholeBanned =
					readAliases.some(k => fullyReadPaths.has(k)) && wholeReadIntactFor(messages, readAliases);
				const windowBanned = readHasLimit && rangeStillInContext(messages, readAliases, readStart, readEnd);
				if (
					name === 'read' &&
					pathKey &&
					(readAliases.some(k => waveReadPaths.has(k)) || wholeBanned || windowBanned)
				) {
					const rangeRefusal = windowBanned && !wholeBanned;
					const refusalText = rangeRefusal
						? rangeAlreadyReadRefusal(String(args.path ?? pathKey), readStart, readEnd)
						: ALREADY_READ_REFUSAL;
					messages.push({
						role: 'tool',
						tool_call_id: call.id,
						name,
						content: refusalText,
					});
					actions.push(`${name} advised (already-in-context)`);
					traceLoop('refusal', {
						step: step + 1,
						reason: rangeRefusal ? 'range-in-context' : 'already-in-context',
						tool: name,
						path: pathKey,
						...(rangeRefusal ? { start: readStart, end: readEnd } : {}),
					});
					opts.onActivity?.({
						kind: 'protocol',
						label: `${name} refused`,
						detail: rangeRefusal ? 'range-in-context' : 'already-in-context',
					});
					loopDetector.recordCall(fingerprint, hashResult(refusalText));
					continue;
				}
				if (name === 'read' && pathKey) {
					for (const alias of readAliases.length ? readAliases : [pathKey]) {
						waveReadPaths.add(alias);
					}
				}

				opts.onActivity?.({
					kind: 'tool',
					label: formatToolActivityLabel(name, args),
					tool: name,
					toolCallId: call.id,
					toolStatus: 'running',
					description: shellCardDescription(name, args),
					target: toolActivityTarget(name, args),
					path: toolActivityPath(args),
					detail: '',
				});

				// Explore cap (weak harness or profile loop.exploreCap): refuse further explore once the streak already tripped.
				if (isExploreToolName(name) && exploreCap.shouldRefuse()) {
					await flushLane();
					emitProtocol('explore_cap', `streak=${exploreCap.streak()}`);
					messages.push({
						role: 'tool',
						tool_call_id: call.id,
						name,
						content: EXPLORE_CAP_REFUSAL,
					});
					actions.push(`${name} refused (explore-cap)`);
					thinkingEscalation.note('loop_note');
					emitProtocol('exploreCapHits');
					continue;
				}

				const extDef = getToolRegistry().get(name);
				if (extDef && !AGENT_TOOL_NAMES.has(name) && !toolVisibleInMode(extDef, agentMode)) {
					await refuse(`Tool "${name}" is not available in mode ${agentMode?.title ?? 'this mode'}.`, 'mode');
					continue;
				}

				if (opts.askMode && !ASK_MODE_TOOLS.has(name)) {
					await flushLane();
					trace?.info('gate', `${name} blocked (ask mode)`);
					messages.push({
						role: 'tool',
						tool_call_id: call.id,
						name,
						content: `Not run: "${name}" is not available in Ask mode (read/search/web only).`,
					});
					actions.push(`${name} blocked (ask mode)`);
					continue;
				}

				if (opts.exploreOnly && !EXPLORE_MODE_TOOLS.has(name)) {
					await flushLane();
					trace?.info('gate', `${name} blocked (explore mode)`);
					messages.push({
						role: 'tool',
						tool_call_id: call.id,
						name,
						content: `Not run: "${name}" is not available in Explore mode (read/search/retrieve only — no edits or shell).`,
					});
					actions.push(`${name} blocked (explore mode)`);
					continue;
				}

				// Weak Agent only: open-ended search before any retrieve → refuse (Explore chip stays free).
				if (
					weakProfile &&
					!opts.exploreOnly &&
					name === 'search' &&
					activeToolNames.has('retrieve') &&
					!retrieveRanThisTurn
				) {
					await flushLane();
					messages.push({
						role: 'tool',
						tool_call_id: call.id,
						name,
						content:
							'Not run: call retrieve first with the symptom or symbol, then search only with a concrete pattern from that result.',
					});
					trace?.info('gate', `${name} blocked (retrieve-first)`);
					actions.push(`${name} blocked (retrieve-first)`);
					continue;
				}

				if ((name === 'read' || name === 'open') && isEnvSecretPath(String(args.path ?? ''))) {
					await flushLane();
					messages.push({
						role: 'tool',
						tool_call_id: call.id,
						name,
						content: envReadRefusal(String(args.path ?? '')),
					});
					actions.push(`${name} blocked (env)`);
					continue;
				}

				if ((name === 'shell' || name === 'dotnet') && isBlockedCommand(String(args.command ?? ''))) {
					await flushLane();
					messages.push({
						role: 'tool',
						tool_call_id: call.id,
						name,
						content: isBlockedCommand(String(args.command ?? '')) ?? 'Blocked by sandbox policy',
					});
					actions.push(`${name} blocked (deny)`);
					continue;
				}

				if (opts.planMode && !PLAN_MODE_TOOLS.has(name)) {
					const planBlock = opts.isolated
						? `Not run: "${name}" is not available in this run (exploration tools only).`
						: `Not run: "${name}" is not available in Plan mode (explore and wiki tools only; the plan goes to wiki_write id=task-plan, which saves .CodeForge/plans/<id>.plan.md).`;
					await flushLane();
					messages.push({
						role: 'tool',
						tool_call_id: call.id,
						name,
						content: planBlock,
					});
					trace?.info('gate', `${name} blocked (plan mode)`);
					actions.push(`${name} blocked (plan mode)`);
					continue;
				}

				const experimentDeny = denyExperimentMutation(name, args, {
					experimentActive: experimentOn,
					planMode: opts.planMode,
					coachMode: opts.coachMode,
					locked: lockedPaths,
				});
				if (experimentDeny) {
					await flushLane();
					messages.push({
						role: 'tool',
						tool_call_id: call.id,
						name,
						content: experimentDeny,
					});
					trace?.info('gate', `${name} blocked (experiment)`);
					actions.push(`${name} blocked (experiment)`);
					continue;
				}

				// Hard read-before-mutate gate (this turn only) — refuse delivers a numbered excerpt and marks read.
				if (name === 'edit' || name === 'apply_patch') {
					const paths: string[] = [];
					if (name === 'apply_patch') {
						const parsed = parsePatch(String(args.patch ?? args.patchText ?? ''));
						if (parsed.ok) paths.push(...pathsRequiringRead(parsed.hunks));
					}
					const explicit = String(args.path ?? '');
					if (explicit) paths.push(explicit);
					const pathArg =
						paths.find(p => {
							const pk = canonicalizePathKey(p);
							return pk && !readThisTurn.has(pk);
						}) ?? '';
					if (pathArg) {
						const raw = await opts.bridge.readRaw(pathArg);
						const decision = decideEditReadGate(
							readGate,
							pathArg,
							raw,
							args.old_string !== undefined ? String(args.old_string) : undefined
						);
						if (!decision.allow) {
							await flushLane();
							applyReadGateRemedy(readGate, decision);
							messages.push({
								role: 'tool',
								tool_call_id: call.id,
								name,
								content: noteIdenticalCall(fingerprint, decision.message),
							});
							trace?.info('gate', `${name} blocked (read-this-turn gate)`);
							actions.push(`${name} blocked (read-this-turn gate)`);
							continue;
						}
					}
				}
				if (name === 'write') {
					const pathArg = String(args.path ?? '');
					const pk = canonicalizePathKey(pathArg);
					if (pk && !readThisTurn.has(pk)) {
						const raw = await opts.bridge.readRaw(pathArg);
						const decision = decideWriteReadGate(readGate, pathArg, raw);
						if (!decision.allow) {
							await flushLane();
							applyReadGateRemedy(readGate, decision);
							messages.push({
								role: 'tool',
								tool_call_id: call.id,
								name,
								content: noteIdenticalCall(fingerprint, decision.message),
							});
							trace?.info('gate', `${name} blocked (read-this-turn gate)`);
							actions.push(`${name} blocked (read-this-turn gate)`);
							continue;
						}
					}
				}

				const gateDecision = await decideGates(
					enabledGates(getGateRegistry().list(), governance.getState().guardrails),
					extGateSession,
					{ name, args, risk: riskForAgentTool(name) }
				);
				if (gateDecision.action === 'block') {
					await refuse(gateDecision.reason || `Blocked by guardrail: ${name}`, 'gate');
					continue;
				}
				let gateApproved = false;
				if (gateDecision.action === 'require-approval') {
					const approval = await ApprovalDialog.show({
						sessionTitle: opts.sessionTitle,
						tool: name,
						arguments: summarizeArgs(name, args),
						risk: approvalLevelForRisk(riskForAgentTool(name)),
						reason: gateDecision.reason,
					});
					trace?.record({
						type: 'approval',
						label: name,
						detail: approval.approved ? 'gate approved' : 'gate denied',
					});
					if (!approval.approved) {
						await flushLane();
						messages.push({
							role: 'tool',
							tool_call_id: call.id,
							name,
							content: `Denied by user: ${name}`,
						});
						actions.push(`${name} denied (gate)`);
						continue;
					}
					gateApproved = true;
				}

				if (isComputerTool(name)) {
					const unavailable = computerUnavailableReason() || computerInputBlockedReason(name);
					if (unavailable) {
						await flushLane();
						messages.push({
							role: 'tool',
							tool_call_id: call.id,
							name,
							content: unavailable,
						});
						actions.push(`${name} not run`);
						continue;
					}
					if (!computerTurnGranted(computerTurnId)) {
						if (getApprovalPolicy().globalAllowAllEnabled()) {
							grantComputerTurn(computerTurnId);
						} else {
							const approval = await ApprovalDialog.show({
								sessionTitle: opts.sessionTitle,
								tool: 'computer_session',
								arguments: {},
								risk: 'high',
								reason: 'This turn may control the mouse and keyboard of this PC until it ends. That bypasses the shell sandbox.',
							});
							if (!approval.approved) {
								await flushLane();
								messages.push({
									role: 'tool',
									tool_call_id: call.id,
									name,
									content: 'Denied by user: computer_session',
								});
								actions.push(`${name} denied`);
								continue;
							}
							grantComputerTurn(computerTurnId);
						}
					}
				} else if (isSystemTool(name)) {
					const sys = systemToolApproval(name, args);
					const policy = getApprovalPolicy();
					const autoOk =
						policy.globalAllowAllEnabled() ||
						(sys.autoApprovable && (gateApproved || policy.isAutoApproved(name)));
					if (sys.needed && !autoOk) {
						const approval = await ApprovalDialog.show({
							sessionTitle: opts.sessionTitle,
							tool: name,
							arguments: summarizeArgs(name, args),
							risk: sys.risk,
							reason: describeSystemCall(name, args),
						});
						trace?.record({
							type: 'approval',
							label: name,
							detail: approval.approved ? 'approved' : 'denied',
						});
						if (!approval.approved) {
							await flushLane();
							messages.push({
								role: 'tool',
								tool_call_id: call.id,
								name,
								content: `Denied by user: ${describeSystemCall(name, args)}`,
							});
							actions.push(`${name} denied`);
							continue;
						}
					}
				} else if (
					agentToolNeedsUserApproval(name) &&
					!mcpCallSkipsApproval(name, args, getMcp()?.listTools() ?? []) &&
					!gateApproved &&
					!(name === 'wiki_write' && String(args.id) === 'task-plan' && !opts.isolated)
				) {
					const policy = getApprovalPolicy();
					const assistedAllow =
						policy.getPermissionLevel() === 'assisted' &&
						assistedDecision(name, args, opts.workspaceRoot) === 'allow';
					if (policy.isAutoApproved(name) || assistedAllow) {
						/* Allow all / auto-approve / assisted safe call — no HITL checkpoint */
					} else {
						if (opts.sessionId && opts.sessionStore) {
							await opts.sessionStore.createCheckpoint(
								opts.sessionId,
								`approval:${name}`,
								{ name, arguments: args },
								{ pause: false }
							);
						}
						const approval = await ApprovalDialog.show({
							sessionTitle: opts.sessionTitle,
							tool: name,
							arguments: summarizeArgs(name, args),
							risk: name === 'shell' || name === 'delete' ? 'high' : 'medium',
							reason: describeMutation(name, args),
						});
						trace?.record({
							type: 'approval',
							label: name,
							detail: approval.approved ? 'approved' : 'denied',
						});
						if (!approval.approved) {
							await flushLane();
							messages.push({
								role: 'tool',
								tool_call_id: call.id,
								name,
								content: `Denied by user: ${name}`,
							});
							actions.push(`${name} denied`);
							continue;
						}
					}
				}

				if (opts.cancelled() || opts.abortSignal?.aborted) {
					lane.length = 0;
					ensureToolResultsForCalls(messages, toolCalls, 'Cancelled by user');
					turnOutcome = 'cancelled';
					await flushProtocol();
					return 'Cancelled.';
				}

				const guardAdvice = gates.adviceFor(name, args);
				if (guardAdvice) {
					toolAdvice.push(guardAdvice);
				}

				if (name === 'write' || name === 'delete' || name === 'rename' || name === 'apply_patch') {
					gates.markMutatingWriteAllowed();
				}

				const hookPre = await runAgentHooks(
					'preToolUse',
					{ tool: name, args, workspaceRoot: opts.workspaceRoot },
					line => opts.onActivity?.({ kind: 'checkpoint', label: 'hook', detail: line })
				);
				if (hookPre.permission === 'deny') {
					const msg = hookPre.userMessage || `Blocked by preToolUse hook: ${name}`;
					await flushLane();
					messages.push({
						role: 'tool',
						tool_call_id: call.id,
						name,
						content: msg,
					});
					actions.push(`${name} blocked (hook)`);
					continue;
				}
				if (name === 'shell') {
					const hookShell = await runAgentHooks(
						'beforeShellExecution',
						{
							tool: name,
							args,
							command: String(args.command ?? ''),
							workspaceRoot: opts.workspaceRoot,
						},
						line => opts.onActivity?.({ kind: 'checkpoint', label: 'hook', detail: line })
					);
					if (hookShell.permission === 'deny') {
						const msg =
							hookShell.userMessage ||
							`Blocked by beforeShellExecution hook: ${String(args.command ?? '')}`;
						messages.push({
							role: 'tool',
							tool_call_id: call.id,
							name,
							content: msg,
						});
						actions.push('shell blocked (hook)');
						continue;
					}
				}

				if (name === 'write' || name === 'edit' || name === 'apply_patch') {
					const policy = getApprovalPolicy();
					const previewEdits = readAiPref<boolean>('previewEdits', false) === true;
					// Cursor-like: if edits are auto-approved (or user already accepted), skip DiffPreview
					// unless previewEdits is explicitly enabled.
					let previewArgs: Record<string, unknown> | undefined = args;
					if (name === 'edit') {
						const current = await opts.bridge.readRaw(String(args.path ?? ''));
						const applied =
							current === undefined
								? undefined
								: applyEdit(
										current,
										String(args.old_string ?? ''),
										String(args.new_string ?? ''),
										args.replace_all === true,
										{ similar: modelProfile.mutations.similarEditMatch !== false }
									);
						previewArgs = applied?.ok ? { path: args.path, content: applied.text } : undefined;
					}
					if (name === 'apply_patch') {
						const patchBody = String(args.patch ?? args.patchText ?? '');
						const parsed = parsePatch(patchBody);
						if (parsed.ok && parsed.hunks.length === 1 && parsed.hunks[0].type === 'update') {
							const hunk = parsed.hunks[0];
							const current = await opts.bridge.readRaw(hunk.path);
							const applied = applyPatchHunk(hunk, () => current);
							previewArgs = applied.ok
								? { path: hunk.movePath || hunk.path, content: applied.text }
								: undefined;
						}
					}
					if (previewArgs && previewEdits && !policy.isAutoApproved('write')) {
						const ok = await maybeShowWriteDiff(opts.bridge, previewArgs);
						if (!ok) {
							messages.push({
								role: 'tool',
								tool_call_id: call.id,
								name,
								content: 'Write rejected in diff preview',
							});
							actions.push('write rejected (diff)');
							continue;
						}
					}
				}

				const job: ParallelIoJob = {
					call,
					name,
					args,
					fingerprint,
					priorFails,
					pathKey,
					toolAdvice,
					readStart,
					readLimit,
					readWindowKey,
					readAliases,
				};
				if (parallelBatch && isLaneTool(name, args)) {
					lane.push(job);
					continue;
				}
				await commitExecuted(job, await runIoJob(job));
				await settleSubRuns(opts);
			}

			await flushLane();

			if (submitExitThisStep?.action === 'done') {
				const submitSummary = submitExitThisStep.summary;
				turnOutcome = 'done';
				opts.onTaskUpdate?.({
					id: taskId,
					name: truncateHistory(opts.task, 60),
					status: 'completed',
					result: submitSummary.slice(0, 200),
					elapsed: Date.now() - started,
				});
				opts.onActivity?.({
					kind: 'checkpoint',
					label: 'Turn summary',
					detail: submitSummary.slice(0, 400),
				});
				emitTurnMetrics();
				opts.onLoopExit?.('done');
				await recordHandoff();
				const intentionalNone =
					!!oracleCfg?.none &&
					!(
						successfulWriteCount > 0 &&
						opts.workspaceRoot &&
						(await workspaceHasBuildMarkers(opts.workspaceRoot))
					);
				const noneNote = intentionalNone ? finalReplyNote('none', oracleCfg!.none) : '';
				await appendTranscript(opts.workspaceRoot, transcriptId, {
					type: 'assistant',
					text: `${submitSummary}${noneNote}`.slice(0, 8000),
					at: new Date().toISOString(),
				});
				return submitSummary;
			}

			if (toolCalls.length) {
				opts.onStreamingText?.('');
			}

			const batchActions = actions.slice(actionsAtBatchStart);
			const batchToolNames = toolCalls.map(c => String(c.function?.name ?? ''));
			const closedExploreOnly =
				batchActions.length > 0 &&
				batchActions.every(
					a =>
						a.includes('advised (already-in-context)') ||
						a.includes('advised (path-repeat)') ||
						a.includes('advised (query-repeat)')
				);
			if (closedExploreOnly) {
				closedExploreSteps += 1;
				opts.onActivity?.({
					kind: 'checkpoint',
					label: `Closed explore ${closedExploreSteps}/${stallThreshold}`,
					detail: batchActions.join(', '),
				});
			} else if (batchActions.length > 0) closedExploreSteps = 0;

			if (
				isNoEffectRound({
					toolNames: batchToolNames,
					closedExploreOnly,
					hadUiChange: roundHadUiChange,
					hadUiUnchanged: roundHadUiUnchanged,
					actionLabels: batchActions,
				})
			) {
				noEffectRounds += 1;
			} else if (batchToolNames.length > 0) {
				noEffectRounds = 0;
			}

			if (pendingPlanAdvance) {
				const advanced = await pendingPlanAdvance;
				pendingPlanAdvance = undefined;
				if (advanced) {
					activeInternalPlan = advanced;
					planWorkThisTurn = true;
					if (advanced.items.some(i => i.status === 'pending')) {
						messages.push({
							role: 'user',
							content: `### Internal build plan (updated at step ${step + 1})\n\n${formatPlanForPrompt(advanced)}`,
						});
					}
				}
			}

			// Successful tool progress resets length-truncation streak (distant truncations must not kill the run).
			if (toolCalls.length > 0) {
				lengthTruncationNudges = 0;
				preferShortCompletion = false;
			}
			loopDetector.endStep();
			loopDetector.setUnchangedStreak(unchangedStreak);

			// Ask/Explore/Plan: two no-effect rounds wrap. Agent: drop explore and keep
			// going (edit/write/shell) until the step budget — no "paused because re-read" wrap.
			const canForceEffect = !opts.exploreOnly && !opts.askMode && !opts.planMode && step + 1 < stepBudget;
			if (
				shouldRecoverNoEffect({ noEffectRounds, recovered: noEffectRecovered }) &&
				canForceEffect &&
				step >= 1
			) {
				noEffectRecovered = true;
				closedExploreEffectUsed = true;
				noEffectRounds = 0;
				closedExploreSteps = 0;
				effectOnlyTools = true;
				activeToolNames = dropExploreTools(activeToolNames);
				messages.push({ role: 'user', content: CLOSED_EXPLORE_EFFECT_NOTE });
				opts.onActivity?.({
					kind: 'checkpoint',
					label: 'Closed explore — need effect',
					detail: 'read/search dropped; edit, write, shell, or blocked:',
				});
				opts.onStatus?.('Continue: edit/write/shell, or reply blocked:…');
				continue;
			}
			if (shouldStopNoEffect(noEffectRounds) && step >= 1 && !canForceEffect && !noEffectRecovered) {
				loopExit = 'stuck';
				stuckCause = 'two rounds with no effect (think, refused explore, or unchanged browser)';
				opts.onActivity?.({
					kind: 'checkpoint',
					label: 'Stopped — no effect',
					detail: stuckCause,
				});
				opts.onStatus?.('No progress — finishing…');
				break;
			}

			// Soft identical streak: one recovery with tools still on. Hard wrap at mistakeLimit
			// for identical repeats, same-failure streaks, and closed-explore refusals.
			const identicalSteps = loopDetector.getConsecutiveIdenticalSteps();
			if (
				!identicalRecoveryUsed &&
				closedExploreSteps < mistakeLimit &&
				shouldRecoverIdenticalStall({
					identicalSteps,
					stallThreshold,
					mistakeLimit,
				})
			) {
				identicalRecoveryUsed = true;
				loopDetector.resetIdenticalStreak();
				messages.push({ role: 'user', content: IDENTICAL_STALL_RECOVERY });
				opts.onActivity?.({
					kind: 'checkpoint',
					label: 'Repeated reads stopped',
					detail: 'edit, write, shell, or blocked: — not the same explore',
				});
				continue;
			}
			// Soft closed-explore threshold: demand an effect (or blocked:) while tools stay on.
			if (
				!closedExploreEffectUsed &&
				closedExploreSteps >= stallThreshold &&
				closedExploreSteps < mistakeLimit &&
				step + 1 < stepBudget
			) {
				closedExploreEffectUsed = true;
				messages.push({ role: 'user', content: CLOSED_EXPLORE_EFFECT_NOTE });
				opts.onActivity?.({
					kind: 'checkpoint',
					label: 'Closed explore — need effect',
					detail: `refusals ${closedExploreSteps}/${mistakeLimit}`,
				});
				opts.onStatus?.('Continue: edit/write/shell, or reply blocked:…');
				continue;
			}
			if ((closedExploreSteps >= mistakeLimit || (loopDetector.shouldStop() && step >= 2)) && step >= 2) {
				loopExit = 'stuck';
				stuckCause =
					closedExploreSteps >= mistakeLimit
						? 'already-read or same-path search refused without an edit'
						: loopDetector.cause();
				opts.onActivity?.({
					kind: 'checkpoint',
					label: 'Stopped tool loop',
					detail: stuckCause,
				});
				opts.onStatus?.('Tools stuck — final status without tools…');
				break;
			}

			// Oracle after a batch of writes: only when the Oracle-after-writes guardrail is on.
			if (
				gates.cfg.requireBuildAfterWrites &&
				hasVerifyCommands() &&
				!opts.planMode &&
				writesSinceOracle >= gates.cfg.maxWritesWithoutBuild &&
				gates.writesSinceBuild > 0
			) {
				const result = await runOracleNow(`automatic after ${writesSinceOracle} writes`);
				const note = oracleNote(result, `automatic after ${writesSinceOracle} writes`);
				trace?.info('harness', String(note.length));
				messages.push({ role: 'user', content: note });
				writesSinceOracle = 0;
			}

			// Step budget: extend silently while there is measurable progress (no LLM judge).
			const completedSteps = step + 1;
			if (adaptive && completedSteps === nextCheckpoint && completedSteps < hardCap) {
				const progress = progressMarker();
				if (progress !== lastProgressMarker) {
					lastProgressMarker = progress;
					const extended = Math.min(hardCap, nextCheckpoint + checkpointSize);
					stepBudget = extended;
					nextCheckpoint = extended;
					reviewLog.push(`[step ${completedSteps}] progress → budget ${extended}`);
					opts.onActivity?.({
						kind: 'checkpoint',
						label: `Checkpoint @ step ${completedSteps}`,
						detail: `progress → budget ${extended}/${hardCap}`,
					});
				} else {
					reviewLog.push(`[step ${completedSteps}] no progress since last checkpoint`);
				}
			}
		}

		if (!loopExit) loopExit = 'budget';
		const stepsUsed = Math.min(step + 1, stepBudget);

		traceLoop('wrap', { loopExit, steps: stepsUsed, cause: stuckCause || undefined });
		const wrapPrompt =
			loopExit === 'stuck'
				? stuckWrapPrompt(stuckCause || loopDetector.cause())
				: loopExit === 'length'
					? LENGTH_EXHAUSTED_PROMPT
					: MAX_STEPS_PROMPT;
		const wrapStatus =
			loopExit === 'stuck'
				? 'Tools were stuck — final status without tools…'
				: loopExit === 'length'
					? 'Output length exhausted — final status without tools…'
					: 'Step budget exhausted — final status without tools…';
		const wrapFallback =
			loopExit === 'stuck'
				? [summarizeActionsForLlm(actions), 'Next: edit or run a check on the remaining work.']
						.filter(Boolean)
						.join('\n\n')
				: loopExit === 'length'
					? [
							'Stopped: the output length limit was exhausted after repeated truncations.',
							summarizeActionsForLlm(actions),
							'Tip: ask for a smaller next step (file + change).',
						].join('\n\n')
					: [
							`Reached max tool steps (${stepsUsed}/${hardCap}) without finishing tools` +
								(activeInternalPlan
									? ` (slice ${activeInternalPlan.items.filter(i => i.status === 'done').length + 1}/${activeInternalPlan.items.length})`
									: '') +
								'.',
							summarizeActionsForLlm(actions),
							reviewLog.length ? `Last checkpoint: ${reviewLog[reviewLog.length - 1]}` : '',
							'Tip: ask to continue with a specific next step, or break the task into smaller pieces.',
						]
							.filter(Boolean)
							.join('\n\n');

		messages.push({
			role: 'user',
			content: wrapPrompt,
		});
		opts.onStatus?.(wrapStatus);
		try {
			const wrap = await postAgentRound(
				opts,
				url,
				sanitizeMessages(messages, keepReasoningThisTurn),
				SHORT_COMPLETION_TOKENS,
				toolsForRound(
					seedActiveTools,
					agentMode,
					opts.model,
					frozenSkillCatalog,
					frozenShellHints,
					opts.workspaceRoot,
					contractClass,
					mutateSurface
				),
				'none',
				false,
				'',
				keepReasoningThisTurn
			);
			if (wrap.ok) {
				const msg = wrap.data.choices?.[0]?.message;
				const raw = coerceMessageContent(msg?.content);
				const split = splitThinkContent(raw);
				let answer = (split.content || raw).trim();
				if ((!answer || looksLikeToolJson(answer)) && msg?.tool_calls?.length) {
					const names = msg.tool_calls.map(t => t.function.name).join(', ');
					const reason =
						loopExit === 'stuck'
							? stuckCause || loopDetector.cause()
							: loopExit === 'length'
								? 'output length limit exhausted after repeated truncations'
								: 'maximum steps reached';
					answer =
						loopExit === 'stuck'
							? [summarizeActionsForLlm(actions), 'Next: edit or run a check on the remaining work.']
									.filter(Boolean)
									.join('\n\n')
							: [
									`Stopped: ${reason}.`,
									`I still tried to call tools (${names}) after being told to stop.`,
									'Name one file and the exact change for the next turn.',
								].join(' ');
				}
				if (answer) {
					turnOutcome =
						loopExit === 'budget'
							? 'max-steps'
							: loopExit === 'stuck'
								? 'stuck'
								: loopExit === 'length'
									? 'max-steps'
									: 'done';
					opts.onTaskUpdate?.({
						id: taskId,
						name: truncateHistory(opts.task, 60),
						status:
							loopExit === 'stuck' || loopExit === 'length' || loopExit === 'budget'
								? 'failed'
								: 'completed',
						result: truncateHistory(answer, 120),
						elapsed: Date.now() - started,
					});
					opts.onLoopExit?.(loopExit ?? 'budget');
					opts.onStatus?.('');
					return answer;
				}
			}
		} catch {
			/* fall through */
		}
		turnOutcome = loopExit === 'stuck' ? 'stuck' : loopExit === 'length' ? 'max-steps' : 'max-steps';
		opts.onTaskUpdate?.({
			id: taskId,
			name: truncateHistory(opts.task, 60),
			status: 'failed',
			result: loopExit === 'stuck' ? 'stuck tools' : loopExit === 'length' ? 'length exhausted' : 'max steps',
			elapsed: Date.now() - started,
		});

		let statusFallback = '';
		if (statusQuestion) {
			const { loadProjectStatus, formatStatusForPrompt, emptyStatusPrompt } = await import('./projectStatus');
			const saved = await loadProjectStatus(opts.workspaceRoot);
			statusFallback =
				(saved
					? formatStatusForPrompt(saved, { sessionId: opts.sessionId, statusQuestion: true })
					: emptyStatusPrompt()) + '\n\n';
		}
		opts.onLoopExit?.(loopExit ?? 'budget');
		opts.onStatus?.('');
		await flushProtocol();
		return statusFallback + wrapFallback;
	} catch (err) {
		turnOutcome = 'error';
		const message = err instanceof Error ? err.message : String(err);
		opts.onTaskUpdate?.({
			id: taskId,
			name: truncateHistory(opts.task, 60),
			status: 'failed',
			result: message.slice(0, 200),
			elapsed: Date.now() - started,
		});
		opts.onLoopExit?.('error');
		opts.onStatus?.('');
		throw err;
	} finally {
		await flushProtocol();
		if (!opts.isolated && opts.sessionId && opts.sessionStore && messages.length) {
			try {
				if (typeof opts.sessionStore.setPromptHistory === 'function') {
					await opts.sessionStore.setPromptHistory(opts.sessionId, historyWithoutSystem(messages));
				}
			} catch {
				/* best-effort */
			}
		}
		endAgentTurn();
		removeScratchDir(scratchDir);
		// Fire-and-forget so the chat bubble can settle before git/status I/O.
		void recordHandoff();
	}
}

/** One sub-run started by delegate_task: its own journal, and whether it finished without error. */
export interface SubRunRecord {
	journal: EditJournal;
	ok: boolean;
	leaseOwner?: string;
}

let subRunSeq = 0;

/** Plan stays serial; explore and general sub-runs may share a wave. */
function delegateModeOf(rawArgs: unknown): string {
	try {
		const parsed =
			typeof rawArgs === 'string'
				? (JSON.parse(rawArgs) as Record<string, unknown>)
				: ((rawArgs ?? {}) as Record<string, unknown>);
		return String(parsed.mode ?? 'general').toLowerCase();
	} catch {
		return 'general';
	}
}

/** Calls that may run in one parallel wave: read-only explore tools and non-plan sub-runs. */
function isLaneTool(name: string, args: Record<string, unknown>): boolean {
	if (name === 'delegate_task') return String(args.mode ?? 'general').toLowerCase() !== 'plan';
	return isExploreToolName(name);
}

/**
 * Ends a wave of sub-runs. A run is in conflict when it shares a path with another run of the
 * wave. Conflicting runs and runs that failed are reverted and do not merge; the others merge
 * into the turn's journal.
 */
async function settleSubRuns(opts: AgentLoopOptions): Promise<void> {
	const wave = opts.subRuns?.splice(0) ?? [];
	if (!wave.length) return;
	const owners = new Map<string, number>();
	for (const r of wave) {
		for (const p of r.journal.recordedPaths()) owners.set(p, (owners.get(p) ?? 0) + 1);
	}
	const shared = (r: SubRunRecord) => r.journal.recordedPaths().some(p => (owners.get(p) ?? 0) > 1);
	const revert = wave.filter(r => !r.ok || shared(r));
	const keep = wave.filter(r => r.ok && !shared(r));
	if (revert.length) {
		await EditJournal.revertSubRuns(
			revert.map(r => r.journal),
			{
				write: (p, c) => opts.bridge.writeRaw(p, c),
				delete: p => opts.bridge.deleteRaw(p),
			}
		);
	}
	const waveWrote = wave.some(r => r.journal.recordedPaths().length > 0);
	if (keep.length && waveWrote && opts.workspaceRoot) {
		const lock = await readChecksLock(opts.workspaceRoot);
		const oracle = detectOracle(opts.workspaceRoot, nodeOracleFs);
		const commands = [...(oracle?.commands ?? [])];
		const locked = lock ? lockedCheckCommand(opts.workspaceRoot, lock.paths) : undefined;
		if (locked && !commands.includes(locked)) commands.push(locked);
		if (commands.length) {
			const result = await runOracle({ commands }, async command => {
				const ran = await opts.bridge.execute({
					id: `wave-oracle-${Date.now()}`,
					name: 'shell',
					arguments: { command },
					abortSignal: opts.abortSignal,
				});
				return ran.success ? ran.output : `exit 1\n${ran.error ?? 'oracle command failed'}`;
			});
			if (!result.ok) {
				await EditJournal.revertSubRuns(
					keep.map(r => r.journal),
					{
						write: (p, c) => opts.bridge.writeRaw(p, c),
						delete: p => opts.bridge.deleteRaw(p),
					}
				);
				keep.length = 0;
			}
		}
	}
	const turnJournal = getEditJournal();
	for (const r of keep) turnJournal.absorb(r.journal, opts.sessionId);
	for (const r of wave) {
		if (r.leaseOwner) releasePathLeases(r.leaseOwner);
	}
}

/** Browser calls take the browser lock for their run (see browser/owner); everything else runs as is. */
async function executeTool(
	opts: AgentLoopOptions,
	name: string,
	args: Record<string, unknown>,
	callId: string,
	depth: number,
	caps?: { gitAvailable?: boolean; touchedPaths?: Iterable<string> }
): Promise<string> {
	if (!name.startsWith('browser_')) return executeToolCall(opts, name, args, callId, depth, caps);
	return withBrowserOwner(opts.sessionId ?? undefined, () => executeToolCall(opts, name, args, callId, depth, caps));
}

async function executeToolCall(
	opts: AgentLoopOptions,
	name: string,
	args: Record<string, unknown>,
	callId: string,
	depth: number,
	caps?: { gitAvailable?: boolean; touchedPaths?: Iterable<string> }
): Promise<string> {
	try {
		if (name.startsWith('git_') && caps?.gitAvailable === false) {
			return 'Error: git is unavailable in this workspace (no repository, or git is not on PATH).';
		}
		switch (name) {
			case 'dotnet': {
				const built = buildDotnetCommand(args);
				if ('error' in built) return `Error: ${built.error}`;
				const result = await opts.bridge.execute({
					id: callId,
					name: 'shell',
					arguments: { command: built.command },
					abortSignal: opts.abortSignal,
				});
				return result.success ? `$ ${built.command}\n${result.output}` : `Error: ${result.error ?? 'failed'}`;
			}
			case 'diagnostics':
				return (
					(
						await opts.bridge.execute({
							id: callId,
							name: 'diagnostics',
							arguments: args,
						})
					).output || 'No diagnostics'
				);
			case 'symbols':
				if (args.query) {
					return await lsp.workspaceSymbols(String(args.query));
				}
				if (args.path) {
					return await lsp.documentSymbols(String(args.path));
				}
				return 'Provide path or query';
			case 'references':
				return await lsp.findReferences(String(args.path), Number(args.line ?? 1), Number(args.character ?? 0));
			case 'definition':
				return await lsp.gotoDefinition(String(args.path), Number(args.line ?? 1), Number(args.character ?? 0));
			case 'git_status':
			case 'git_diff':
			case 'git_log':
			case 'git_commit_msg':
			case 'git_blame':
			case 'git_conflicts': {
				try {
					if (name === 'git_status') return await git.gitStatus();
					if (name === 'git_diff') {
						return await git.gitDiff(args.path ? String(args.path) : undefined);
					}
					if (name === 'git_log') return await git.gitLog(Number(args.count ?? 10));
					if (name === 'git_commit_msg') return await git.suggestCommitMessage();
					if (name === 'git_blame') {
						return await git.gitBlame(
							String(args.path),
							args.startLine !== undefined ? Number(args.startLine) : undefined,
							args.endLine !== undefined ? Number(args.endLine) : undefined
						);
					}
					return await git.gitConflicts(args.path ? String(args.path) : undefined);
				} catch (err) {
					return `Error: git tool failed: ${err instanceof Error ? err.message : String(err)}`;
				}
			}
			case 'wiki_read': {
				const wiki = getProjectWikiStore();
				const id = args.id ? String(args.id) : '';
				if (!id) {
					const list = wiki.listDocuments();
					return list.length
						? list.map(d => `- ${d.id}: ${d.title}`).join('\n')
						: 'No project wiki documents yet. Use wiki_write to create one.';
				}
				const doc = wiki.getDocument(id);
				if (doc) {
					return `# ${doc.title}\n\n${doc.content}`;
				}
				// Models often confuse wiki ids with docs/*.md filenames.
				if (/\.md$/i.test(id) || /^C\d+/i.test(id) || /CONVENCOES|convencoes/i.test(id)) {
					const candidates = [id, id.replace(/^docs\//i, ''), `docs/${id.replace(/^docs\//i, '')}`];
					for (const cand of candidates) {
						const result = await opts.bridge.execute({
							id: `${callId}-wiki-fallback`,
							name: 'read',
							arguments: { path: cand },
						});
						if (result.success && !String(result.output).startsWith('FILE_NOT_FOUND:')) {
							return [
								`("${id}" is a workspace file, not a wiki id — showing ${cand})`,
								result.output,
							].join('\n');
						}
					}
				}
				const list = wiki.listDocuments().slice(0, 12);
				return [
					`Wiki document not found: ${id}`,
					list.length
						? `Known wiki ids: ${list.map(d => d.id).join(', ')}`
						: 'No wiki documents yet. For cards use read on docs/*.md.',
				].join('\n');
			}
			case 'search_history': {
				if (!stateDbEnabled()) return 'No earlier chats are searchable in this run.';
				const query = String(args.query ?? '').trim();
				if (!query) return 'Error: query is required.';
				const limit = Math.min(20, Math.max(1, Number(args.limit ?? 8) || 8));
				let hits: ReturnType<typeof searchSessions> = [];
				try {
					hits = searchSessions(query, opts.workspaceRoot, limit);
				} catch (err) {
					return `Error: history search failed: ${err instanceof Error ? err.message : String(err)}`;
				}
				if (!hits.length) return `No chats matched "${query}".`;
				return hits
					.map(hit =>
						[
							`session: ${hit.sessionId}`,
							`title: ${hit.title}`,
							`date: ${hit.updatedAt}`,
							`snippet: ${hit.snippet}`,
							hit.transcript ? `transcript: ${hit.transcript}` : '',
						]
							.filter(Boolean)
							.join('\n')
					)
					.join('\n\n');
			}
			case 'wiki_write': {
				if (String(args.id) === 'task-plan' && opts.workspaceRoot && !opts.isolated) {
					const current = opts.planMode ? undefined : await readCurrentPlan(opts.workspaceRoot);
					const ownsCurrent =
						!!current && (!opts.sessionId || !current.sessionId || current.sessionId === opts.sessionId);
					if (opts.planMode || ownsCurrent) {
						const { plan, updated } = await upsertTaskPlan(opts.workspaceRoot, {
							task: String(args.title || current?.task || opts.task || 'Plan'),
							sessionId: opts.sessionId,
							content: String(args.content ?? ''),
						});
						const done = plan.items.filter(i => i.status !== 'pending').length;
						const next = plan.items.find(i => i.status === 'pending');
						return [
							`${updated ? 'Updated' : 'Saved'} plan ${plan.id} in .CodeForge/plans/${plan.id}.plan.md (${done}/${plan.items.length} items closed).`,
							next ? `Next item: [${next.id}] ${next.title}` : 'All items are closed.',
						].join('\n');
					}
				}
				const { ensureProjectWiki } = await import('../memory/projectWiki');
				await ensureProjectWiki(opts.workspaceRoot);
				const wiki = getProjectWikiStore();
				const doc = await wiki.upsertDocument(
					String(args.id),
					String(args.title),
					String(args.content),
					args.category ? String(args.category) : 'general'
				);
				return `Saved wiki document ${doc.id} (${doc.title})`;
			}
			case 'wiki_search': {
				const hits = getProjectWikiStore().search(String(args.query ?? ''), 8);
				return hits.length
					? hits.map(d => `## ${d.id} — ${d.title}\n${d.summary || d.content.slice(0, 300)}`).join('\n\n')
					: 'No wiki matches.';
			}
			case 'wiki_fact': {
				const { ensureProjectWiki } = await import('../memory/projectWiki');
				await ensureProjectWiki(opts.workspaceRoot);
				const fact = await getProjectWikiStore().addFact(
					String(args.key),
					String(args.value),
					args.reason ? String(args.reason) : undefined
				);
				return `Fact recorded: ${fact.key} = ${fact.value} (${fact.id})`;
			}
			case 'wiki_facts': {
				const facts = getProjectWikiStore().currentFacts();
				return facts.length ? facts.map(f => `- ${f.key}: ${f.value}`).join('\n') : 'No current facts.';
			}
			case 'update_status': {
				const files = Array.isArray(args.files) ? args.files.map(f => String(f)) : [];
				const kept = await retainStatusFiles(opts.workspaceRoot, files, caps?.touchedPaths);
				const keptKeys = new Set(kept.map(f => canonicalizePathKey(f)));
				const dropped: string[] = [];
				const droppedKeys = new Set<string>();
				for (const raw of files) {
					const display = raw.trim();
					const key = canonicalizePathKey(display);
					if (!key || keptKeys.has(key) || droppedKeys.has(key)) continue;
					droppedKeys.add(key);
					dropped.push(display);
				}
				const saved = await saveProjectStatus(opts.workspaceRoot, {
					objective: String(args.objective ?? ''),
					stoppedAt: String(args.stoppedAt ?? ''),
					next: String(args.next ?? ''),
					blockers: args.blockers ? String(args.blockers) : '',
					files: kept,
					outcome: 'done',
					sessionId: opts.sessionId ?? undefined,
				});
				const dropNote = dropped.length
					? ` Dropped files not touched this turn and not in the workspace: ${dropped.join(', ')}.`
					: '';
				return `Project status saved (${saved.updatedAt}). Stopped at: ${saved.stoppedAt}${dropNote}`;
			}
			case 'browser_navigate':
				return await browser.browserNavigate(String(args.url));
			case 'browser_snapshot': {
				const snap = await browser.browserSnapshot();
				return `URL: ${snap.url}\nTitle: ${snap.title}\n\n${snap.text}\n\n(Snapshot is the source of truth for the next click/type. Canvas and WebGL pixels are only in browser_screenshot.)`;
			}
			case 'browser_click':
				return await browser.browserClick(String(args.selector));
			case 'browser_type':
				return await browser.browserType(String(args.selector), String(args.text));
			case 'browser_screenshot':
				return await browser.browserScreenshot(opts.sessionId ?? undefined);
			case 'browser_hover':
				return await browser.browserHover(String(args.selector ?? ''));
			case 'browser_key':
				return await browser.browserKey(String(args.key ?? ''), {
					action: args.action ? String(args.action) : undefined,
					times: args.times != null ? Number(args.times) : undefined,
					holdMs: args.hold_ms != null ? Number(args.hold_ms) : undefined,
				});
			case 'browser_mouse':
				return await browser.browserMouse({
					action: args.action ? String(args.action) : undefined,
					x: args.x != null ? Number(args.x) : undefined,
					y: args.y != null ? Number(args.y) : undefined,
					toX: args.to_x != null ? Number(args.to_x) : undefined,
					toY: args.to_y != null ? Number(args.to_y) : undefined,
					button: args.button ? String(args.button) : undefined,
					dx: args.dx != null ? Number(args.dx) : undefined,
					dy: args.dy != null ? Number(args.dy) : undefined,
				});
			case 'browser_tabs':
				return await browser.browserTabs(String(args.action ?? 'list'), args.id ? String(args.id) : undefined);
			case 'computer_screenshot':
				return await computer.computerScreenshot(opts.sessionId ?? undefined);
			case 'computer_click':
				return await computer.computerClick(Number(args.x), Number(args.y), {
					button: args.button ? String(args.button) : undefined,
					double: args.double === true,
				});
			case 'computer_drag':
				return await computer.computerDrag(
					Number(args.x1),
					Number(args.y1),
					Number(args.x2),
					Number(args.y2),
					args.button ? String(args.button) : 'left'
				);
			case 'computer_hotkey':
				return await computer.computerHotkey(String(args.keys ?? ''));
			case 'computer_find_image': {
				const rawPath = String(args.path ?? '');
				const template = path.isAbsolute(rawPath)
					? rawPath
					: opts.workspaceRoot
						? path.resolve(opts.workspaceRoot, rawPath)
						: rawPath;
				return await computer.computerFindImage(template, {
					x: args.x === undefined ? undefined : Number(args.x),
					y: args.y === undefined ? undefined : Number(args.y),
					width: args.width === undefined ? undefined : Number(args.width),
					height: args.height === undefined ? undefined : Number(args.height),
					minScore: args.min_score === undefined ? undefined : Number(args.min_score),
				});
			}
			case 'computer_ocr':
				return await computer.computerOcr({
					x: args.x === undefined ? undefined : Number(args.x),
					y: args.y === undefined ? undefined : Number(args.y),
					width: args.width === undefined ? undefined : Number(args.width),
					height: args.height === undefined ? undefined : Number(args.height),
					find: args.find ? String(args.find) : undefined,
				});
			case 'web_download':
				return await webDownload(String(args.url ?? ''), String(args.path ?? ''), {
					workspaceRoot: opts.workspaceRoot,
					maxMb: args.max_mb === undefined ? undefined : Number(args.max_mb),
					overwrite: args.overwrite === true,
					signal: opts.abortSignal,
				});
			case 'process':
			case 'system_monitor':
			case 'clipboard':
			case 'notify_user':
			case 'ask_user':
			case 'registry':
			case 'service':
			case 'scheduled_task':
			case 'package':
			case 'windows_account':
			case 'run_elevated':
				return await runSystemTool(name, args, {
					workspaceRoot: opts.workspaceRoot,
					signal: opts.abortSignal,
				});
			case 'computer_move':
				return await computer.computerMove(Number(args.x), Number(args.y));
			case 'computer_type':
				return await computer.computerType(String(args.text ?? ''));
			case 'computer_key':
				return await computer.computerKey(String(args.key ?? ''));
			case 'computer_scroll':
				return await computer.computerScroll(Number(args.dy ?? 0));
			case 'retrieve': {
				const query = String(args.query ?? '');
				const k = Number(args.k ?? 6);
				await ensureWorkspaceIndex();
				const hits = await retrieveSnippets(query, Math.min(12, Math.max(1, k)), {
					rerank: true,
					rerankFn: makeRerankFn(opts),
				});
				opts.onActivity?.({
					kind: 'tool',
					label: `retrieve ${hits.length} snippets`,
					tool: 'retrieve',
					success: true,
				});
				return hits.length ? formatRetrievedBlock(hits) : `No snippets for "${query}"`;
			}
			case 'web_search':
				return await webSearch(String(args.query ?? ''), Number(args.max_results ?? 8));
			case 'web_fetch':
				return await webFetch(String(args.url ?? ''), Number(args.max_chars ?? 40_000));
			case 'think': {
				const thought = String(args.thought ?? '').trim();
				opts.onActivity?.({
					kind: 'protocol',
					label: 'thinkToolCalls',
					detail: '1',
				});
				return thought
					? `Thought recorded (${thought.length} chars). Continue with the next tool action.`
					: 'Thought recorded. Continue with the next tool action.';
			}
			case 'todo_write': {
				const list = Array.isArray(args.todos) ? args.todos : [];
				const normalized = list.map((t: unknown) => {
					const row = t as { id?: string; content?: string; status?: string };
					return {
						id: row.id,
						content: String(row.content ?? ''),
						status: row.status as 'pending' | 'in_progress' | 'completed' | 'cancelled' | undefined,
					};
				});
				const next = writeTodos(opts.sessionId, normalized, { merge: args.merge !== false });
				opts.onActivity?.({
					kind: 'checkpoint',
					label: 'Todos',
					detail: formatTodos(opts.sessionId),
				});
				return `Todos updated (${next.length}):\n${formatTodos(opts.sessionId)}`;
			}
			case 'await_shell': {
				const id = String(args.id ?? '');
				const result = await awaitBgShell(id, {
					pattern: args.pattern ? String(args.pattern) : undefined,
					blockUntilMs: args.block_until_ms !== undefined ? Number(args.block_until_ms) : undefined,
				});
				const file = getBgJob(id)?.snapshotPath;
				return file ? `${result.output}\nTerminal snapshot: ${file}` : result.output;
			}
			case 'git_add':
				return await git.gitAdd(Array.isArray(args.paths) ? args.paths.map(String) : undefined);
			case 'git_commit':
				return await git.gitCommit(String(args.message ?? ''));
			case 'git_push':
				return await git.gitPush({
					setUpstream: args.set_upstream === true,
					remote: args.remote ? String(args.remote) : undefined,
					branch: args.branch ? String(args.branch) : undefined,
				});
			case 'gh_pr_create':
				return await git.ghPrCreate({
					title: String(args.title ?? ''),
					body: String(args.body ?? ''),
					base: args.base ? String(args.base) : undefined,
					draft: args.draft === true,
				});
			case 'edit_notebook':
				return await editNotebook({
					workspaceRoot: opts.workspaceRoot,
					path: String(args.path ?? ''),
					cellIndex: Number(args.cell_index ?? 0),
					newSource: String(args.new_source ?? ''),
					cellLanguage: args.cell_language ? String(args.cell_language) : undefined,
					isNewCell: args.is_new_cell === true,
				});
			case 'generate_image':
				return await generateImage({
					workspaceRoot: opts.workspaceRoot,
					prompt: String(args.prompt ?? ''),
					filename: args.filename ? String(args.filename) : undefined,
					apiBaseUrl: process.env.OPENAI_BASE_URL || process.env.CODEFORGE_IMAGES_BASE_URL,
					apiKey: process.env.OPENAI_API_KEY || process.env.CODEFORGE_IMAGES_API_KEY,
				});
			case 'canvas_write':
				return await canvasWrite({
					workspaceRoot: opts.workspaceRoot,
					id: String(args.id ?? 'canvas'),
					title: String(args.title ?? 'Canvas'),
					content: String(args.content ?? ''),
					format: args.format === 'html' ? 'html' : 'md',
				});
			case 'voice_status':
				return voiceStatus();
			case 'shell': {
				const command = String(args.command ?? '');
				const inspectBlocked = inspectFlagRefusal(command);
				if (inspectBlocked) return inspectBlocked;
				const wantBg =
					args.background === true ||
					(typeof args.block_until_ms === 'number' && Number(args.block_until_ms) === 0);
				if (wantBg) {
					const job = startBgShell(command, opts.workspaceRoot);
					opts.onActivity?.({
						kind: 'checkpoint',
						label: 'Background shell',
						detail: job.id,
					});
					return formatBgStart(job);
				}
				const result = await opts.bridge.execute({
					id: callId,
					name: 'shell',
					arguments: args,
					abortSignal: opts.abortSignal,
				});
				return result.success ? result.output : `Error: ${result.error ?? 'failed'}`;
			}
			case 'delegate_task':
				if (depth >= 1) {
					return 'Error: max subagent depth reached';
				}
				{
					const modeRaw = String(args.mode ?? 'general').toLowerCase();
					const wantBugbot = modeRaw === 'bugbot';
					const wantSecurity = modeRaw === 'security-review';
					const custom =
						!wantBugbot && !wantSecurity && !['explore', 'general', 'plan'].includes(modeRaw)
							? await findCustomAgent(modeRaw, opts.workspaceRoot)
							: undefined;
					if (!custom && !['explore', 'general', 'plan', 'bugbot', 'security-review'].includes(modeRaw)) {
						return `Error: unknown delegate_task mode "${modeRaw}". Use explore, general, plan, bugbot, security-review, or a custom agent name.`;
					}
					const wantExplore = modeRaw === 'explore' || wantBugbot || wantSecurity;
					const wantPlan = modeRaw === 'plan';
					const reviewLead = wantBugbot
						? 'Bugbot review: read-only. Inspect the git diff and nearby code. Report defects with path:line. Do not edit files.'
						: wantSecurity
							? 'Security review: read-only. Inspect the git diff and nearby code for auth, injection, secrets, and unsafe defaults. Report findings with path:line. Do not edit files.'
							: custom
								? `Custom agent ${custom.name}: ${custom.description}\n\n${custom.prompt}`
								: '';
					const parentClass = contractClassOf(opts);
					const parentSurface: MutationSurface =
						opts.forceMutationSurface ?? mutationSurface(opts.model, parentClass);
					const parentWeak = parentClass === 'weak';
					// Each sub-run owns its journal: its writes go through a bridge view that records in
					// `childJournal`, and settleSubRuns() merges or reverts them when the wave ends.
					// Governance stays shared and read-only.
					const childJournal = createSubRunJournal(
						`sub-run-${++subRunSeq}`,
						opts.turnIndex ?? getEditJournal().getTurn()
					);
					const parentOwner = opts.sessionId || opts.transcriptKey || 'session';
					const childLeaseOwner = `${parentOwner}/sub-${subRunSeq}`;
					const subKey = `${opts.transcriptKey || opts.sessionId || 'session'}.sub-${subRunSeq}`;
					let childTools = 0;
					const childOpts: AgentLoopOptions = {
						...opts,
						transcriptKey: subKey,
						bridge: opts.bridge.withJournal(childJournal, childLeaseOwner),
						sessionStore: undefined,
						sessionId: null,
						goalRun: undefined,
						subRuns: undefined,
						task: reviewLead
							? `${reviewLead}\n\n${String(args.task)}`
							: wantExplore
								? parentWeak
									? `${String(args.task)}\n\n(Explore mode: read-only. Start with retrieve. Read each file once, in full. End with findings and path:startLine-endLine cites.)`
									: `${String(args.task)}\n\n(Explore mode: read-only. Start with retrieve. Read each file once, in full when it fits. Do not page a file that fits. End with findings and path:startLine-endLine cites.)`
								: String(args.task),
						forceContractClass: parentClass,
						forceMutationSurface: parentSurface,
						history: args.context ? [{ role: 'user', content: String(args.context) }] : [],
						depth: depth + 1,
						maxSteps: wantExplore ? exploreStepBudget(args.thoroughness) : wantPlan ? 12 : 16,
						planMode: wantPlan,
						exploreOnly: wantExplore,
						askMode: false,
						coachMode: false,
						// Sub-runs have no person between them and the parent: keep every finish gate.
						humanInLoop: false,
						isolated: true,
						onTaskUpdate: opts.onTaskUpdate
							? update =>
									opts.onTaskUpdate?.({
										...update,
										id: `${opts.sessionId ?? 'task'}-sub-${update.id}`,
										name: `[sub] ${update.name}`,
									})
							: undefined,
						onStatus: text => opts.onStatus?.(`[subagent] ${text}`, 'log'),
						onActivity: ev => {
							if (ev.kind === 'tool' && (ev.toolStatus === 'ok' || ev.toolStatus === 'failed')) {
								childTools += 1;
							}
							opts.onActivity?.({ ...ev, label: `[sub] ${ev.label}` });
						},
					};
					let childOk = false;
					const childExit = {
						value: 'error' as 'budget' | 'stuck' | 'length' | 'done' | 'cancelled' | 'error',
					};
					let childReply: string;
					try {
						childReply = await runAgentWithTools({
							...childOpts,
							onLoopExit: exit => {
								childExit.value = exit;
							},
						});
						childOk = childExit.value === 'done';
					} catch (err) {
						childOk = false;
						childReply = `Error: sub-run failed: ${err instanceof Error ? err.message : String(err)}`;
					}
					opts.subRuns?.push({ journal: childJournal, ok: childOk, leaseOwner: childLeaseOwner });
					return formatSubagentReport(childReply, childTools);
				}
			case 'mcp_call': {
				const mcp = getMcp();
				if (!mcp) {
					return 'Error: MCP not initialized';
				}
				const toolName = String(args.tool);
				const toolArgs = (args.arguments as Record<string, unknown>) ?? {};
				return await mcp.callTool(toolName, toolArgs);
			}
			case 'create_goal': {
				const text = String(args.text ?? '').trim();
				if (!text) return 'Error: create_goal needs text.';
				if (!opts.sessionId || !opts.sessionStore) {
					return 'Error: create_goal needs an open chat session.';
				}
				await opts.sessionStore.setGoal(opts.sessionId, text);
				return `Goal set: ${text}`;
			}
			case 'update_goal': {
				const action = String(args.action ?? '')
					.trim()
					.toLowerCase();
				if (!opts.sessionId || !opts.sessionStore) {
					return 'Error: update_goal needs an open chat session.';
				}
				if (action === 'done') {
					if ((opts.depth ?? 0) > 0) {
						return 'Error: a sub-run cannot close the parent goal.';
					}
					if (!opts.goalRun) {
						return 'Error: goal close is not available on this run.';
					}
					opts.goalRun.closeRequested = true;
					const closed = await opts.goalRun.applyClose('update_goal');
					if (closed === 'done') return 'Goal marked done.';
					if (closed === 'blocked') return 'Goal blocked: oracle evidence did not close it.';
					return closed;
				}
				if (action === 'replace') {
					const text = String(args.text ?? '').trim();
					if (!text) return 'Error: update_goal replace needs text.';
					await opts.sessionStore.setGoal(opts.sessionId, text);
					return `Goal replaced: ${text}`;
				}
				return 'Error: update_goal action must be done or replace.';
			}
			case 'rename_chat': {
				const title = String(args.title ?? '').trim();
				if (!title) return 'Error: rename_chat needs title.';
				if (!opts.sessionId || !opts.sessionStore) {
					return 'Error: rename_chat needs an open chat session.';
				}
				const session = await opts.sessionStore.updateSessionTitle(opts.sessionId, title);
				return session ? `Chat renamed to: ${session.title}` : 'Error: session not found.';
			}
			case 'skill': {
				const nameArg = String(args.name ?? '').trim();
				if (!nameArg) {
					return `Error: skill name required. Catalog:\n${formatSkillCatalogForTool()}`;
				}
				const resolved = resolveSkillBody(nameArg);
				if (!resolved) {
					return `Error: unknown skill "${nameArg}". Catalog:\n${formatSkillCatalogForTool()}`;
				}
				return `# Skill: ${resolved.title}\n\n${clipData(resolved.body, 6000)}`;
			}
			default: {
				const registry = getToolRegistry();
				const def = registry.get(name);
				if (def) {
					const result = await registry.execute(name, args, {
						workspaceRoot: opts.workspaceRoot,
						sessionId: opts.sessionId ?? undefined,
						signal: opts.abortSignal ?? new AbortController().signal,
						trace: {
							record: partial =>
								getTrace()?.record({
									type:
										(partial.type as
											'info' | 'tool' | 'error' | 'approval' | 'compact' | 'llm' | 'state') ||
										'info',
									label: partial.label,
									detail: partial.detail,
									durationMs: partial.durationMs,
								}),
						},
						approve: async req => {
							const approval = await ApprovalDialog.show({
								sessionTitle: opts.sessionTitle,
								tool: req.tool,
								arguments: summarizeArgs(req.tool, req.arguments),
								risk: req.risk,
								reason: req.reason,
							});
							return approval.approved;
						},
						progress: msg => opts.onActivity?.({ kind: 'checkpoint', label: name, detail: msg }),
						extras: { callId, depth, opts },
					});
					return result.isError ? `Error: ${result.content}` : result.content;
				}
				const result = await opts.bridge.execute({
					id: callId,
					name,
					arguments: args,
					abortSignal: opts.abortSignal,
					similarEdit: opts.modelProfile?.mutations.similarEditMatch !== false,
					readWholeWhenFits: contractClassOf(opts) === 'strong',
				});
				return result.success ? result.output : `Error: ${result.error ?? 'failed'}`;
			}
		}
	} catch (err) {
		return `Error: ${err instanceof Error ? err.message : String(err)}`;
	}
}

async function maybeShowWriteDiff(bridge: VSCodeAIBridge, args: Record<string, unknown>): Promise<boolean> {
	const filePath = String(args.path ?? '');
	const newContent = String(args.content ?? '');
	if (!filePath) return true;

	const oldContent = await bridge.readRaw(filePath);

	if (oldContent === undefined) {
		return true; // create — no preview required
	}
	if (oldContent === newContent) {
		return true;
	}

	const preview = await DiffPreview.show([
		{
			path: filePath,
			type: 'modify',
			oldContent,
			newContent,
		},
	]);
	return preview.accepted.includes(filePath);
}

/** Soft/mid compact helpers live in ./toolHistory (pure, unit-tested). */

async function compactWithLlm(
	opts: AgentLoopOptions,
	system: string,
	previous: ChatMessage[],
	actions: string[],
	history: Array<{ role: 'user' | 'assistant'; content: string }>,
	facts: StableFacts,
	stickyExtra = '',
	readLedger = '',
	lastToolSymptom = '',
	verificationLedger?: VerificationLedger,
	tools: typeof AGENT_TOOLS = AGENT_TOOLS
): Promise<ChatMessage[]> {
	const trace = getTrace();
	trace?.record({ type: 'compact', label: 'rolling summary' });
	// UI divider is owned by the caller (Compacting context → Context compacted).

	const recentTools = recentToolsForCompaction(previous);

	let rolling = '';
	try {
		const base = (opts.baseUrl || defaultBase(opts.provider)).replace(/\/$/, '');
		const prompt = buildCompactionPrompt({ update: false });
		const compactMessages = [
			...outboundMessages(previous, false),
			{
				role: 'user' as const,
				content: [
					`Task: ${opts.task}`,
					formatStableFactsBlock(facts),
					summarizeActionsForLlm(actions),
					recentTools,
					readLedger ? `### FILES ALREADY READ\n${readLedger}` : '',
					'',
					prompt,
				]
					.filter(Boolean)
					.join('\n'),
			},
		];
		const res = await slotFetch(opts, `${base}/chat/completions`, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				...(opts.apiKey ? { Authorization: `Bearer ${opts.apiKey}` } : {}),
			},
			signal: opts.abortSignal,
			body: JSON.stringify({
				model: opts.model,
				temperature: 0.1,
				stream: false,
				max_tokens: 1200,
				...llmContextOptions(getContextBudget(opts.numCtx)),
				...llmJsonOptions(opts.forceJson),
				...(tools.length ? { tools, tool_choice: 'none' } : {}),
				messages: compactMessages,
			}),
		});
		if (res.ok) {
			const data = await readChatCompletionResponse(res);
			rolling = data.choices?.[0]?.message?.content?.trim() ?? '';
			if (looksLikeStructuredSummary(rolling)) {
				await saveWorkRecord(opts.workspaceRoot, { body: rolling, task: opts.task, sessionId: opts.sessionId });
			}
		}
	} catch (err) {
		if (opts.abortSignal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
			rolling = summarizeActionsForLlm(actions);
		} else {
			rolling = '';
		}
	}

	if (!rolling) {
		return midCompactMessages(
			softCompactToolResults(
				previous as Parameters<typeof softCompactToolResults>[0],
				Math.floor(toolResultCharCap(getContextBudget(opts.numCtx)) * 0.55),
				3,
				1800
			),
			system,
			{ readLedger }
		) as ChatMessage[];
	}

	if (opts.sessionId && opts.sessionStore) {
		await opts.sessionStore.setRollingSummary(opts.sessionId, rolling);
		await opts.sessionStore.setStableFacts(opts.sessionId, facts);
	}

	const packet = await buildContextPacket({
		task: retrieveQueryForTask(opts.task, lastToolSymptom),
		facts,
		workspaceRoot: opts.workspaceRoot,
		includeRetrieve: true,
		includePrefetch: false,
		retrieveK: 4,
		rerankFn: makeRerankFn(opts),
		sessionId: opts.sessionId ?? undefined,
		budget: { ...DEFAULT_BUDGET, total: contextPacketTokenBudget(getContextBudget(opts.numCtx)) },
	});
	opts.onContextBadge?.(packet.badge);
	let webEvidence = '';
	if (knowledgePrefetchEnabled() && packet.retrieved.length === 0 && !opts.coachMode) {
		const kn = await buildKnowledgeMarkdown({
			task: opts.task,
			symptom: lastToolSymptom || undefined,
			allowWeb: !opts.humanInLoop,
			retrieve: () => Promise.resolve([]),
		});
		webEvidence = kn.markdown;
	}

	const prior =
		history.length > 0
			? `Earlier conversation:\n${history
					.slice(-6)
					.map(m => `${m.role}: ${clipData(m.content.trim(), 1200)}`)
					.join('\n')}`
			: '';

	// Keep the exact same system string (stable prefix); packet goes in the summary user message.
	// The current turn's images must survive the rebuild: the summary is text, but the
	// model still has to see what the user attached.
	const summaryText = [
		prior,
		`Current task:\n${opts.task}`,
		'',
		'### Context packet (compact)',
		packet.markdown,
		webEvidence,
		'',
		'### Rolling summary + facts',
		'STABLE FACTS (system message) hold the canonical paths and open errors.',
		rolling,
		readLedger ? `### FILES ALREADY READ\n${readLedger}` : '',
		(() => {
			const body = formatVerificationLedger(verificationLedger);
			return body ? `### VERIFICATION AND OPEN WORK\n${body}` : '';
		})(),
		recentTools ? `\nRecent tool results:\n${recentTools}` : '',
		stickyExtra,
		transcriptUsageBlock(activeTranscriptFile(opts)),
	]
		.filter(Boolean)
		.join('\n');
	const preferFrom = Math.max(1, previous.length - 14);
	const keepFrom = compactTailStart(previous, preferFrom);
	return rebuildAfterCompact(
		{ role: 'system', content: system },
		{ role: 'user', content: buildUserContent(summaryText, opts.images) },
		previous,
		keepFrom
	);
}

function makeRerankFn(opts: AgentLoopOptions): (prompt: string) => Promise<string> {
	return async (prompt: string) => {
		const base = (opts.baseUrl || defaultBase(opts.provider)).replace(/\/$/, '');
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), 4000);
		const onAbort = () => controller.abort();
		opts.abortSignal?.addEventListener('abort', onAbort);
		try {
			const res = await slotFetch(opts, `${base}/chat/completions`, {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					...(opts.apiKey ? { Authorization: `Bearer ${opts.apiKey}` } : {}),
				},
				signal: controller.signal,
				body: JSON.stringify({
					model: opts.model,
					temperature: 0,
					stream: false,
					max_tokens: 128,
					messages: [
						{
							role: 'system',
							content: 'You rank code snippets. Reply with JSON only.',
						},
						{ role: 'user', content: prompt },
					],
				}),
			});
			if (!res.ok) return '';
			const data = await readChatCompletionResponse(res);
			return data.choices?.[0]?.message?.content?.trim() ?? '';
		} finally {
			clearTimeout(timer);
			opts.abortSignal?.removeEventListener('abort', onAbort);
		}
	};
}

function isNativeAnthropic(opts: AgentLoopOptions): boolean {
	if (opts.provider !== 'anthropic') return false;
	const base = (opts.baseUrl || '').toLowerCase();
	// OpenAI-compatible Anthropic proxies keep /v1/chat/completions
	if (base.includes('openrouter') || base.includes('/openai') || base.includes('compatible')) {
		return false;
	}
	return true;
}

/**
 * Sequences this run's server takes at once: the probed llama.cpp `--parallel` when known,
 * otherwise `codeforge.ai.maxParallelRuns` (default 1).
 */
function modelSlotLimit(opts: AgentLoopOptions): number {
	const probed = opts.serverId && opts.model ? cachedLlamaSlots(opts.serverId, opts.model)?.parallel : undefined;
	if (probed && probed >= 1) return probed;
	const configured = readAiPref<number>('maxParallelRuns', 1);
	return typeof configured === 'number' && configured >= 1 ? Math.floor(configured) : 1;
}

/** A model request outside a round (compaction, rerank, prose fallback) takes the same slot as a round. */
function slotFetch(opts: AgentLoopOptions, url: string, init: RequestInit): Promise<Response> {
	return withModelSlot(
		`${opts.serverId ?? opts.provider}|${opts.model}`,
		modelSlotLimit(opts),
		() => fetch(url, init),
		init.signal ?? undefined
	);
}

/** Every model round takes a slot for its server and model, so parallel sub-runs queue instead of piling on. */
async function postAgentRound(
	opts: AgentLoopOptions,
	openaiUrl: string,
	messages: ChatMessage[],
	maxTokens = 8192,
	tools: typeof AGENT_TOOLS = AGENT_TOOLS,
	toolChoice: 'auto' | 'none' = 'auto',
	escalatedThinking = false,
	streamBaseline = '',
	keepReasoning?: boolean
): ReturnType<typeof postAgentRoundUnslotted> {
	return withModelSlot(
		`${opts.serverId ?? opts.provider}|${opts.model}`,
		modelSlotLimit(opts),
		() =>
			postAgentRoundUnslotted(
				opts,
				openaiUrl,
				messages,
				maxTokens,
				tools,
				toolChoice,
				escalatedThinking,
				streamBaseline,
				keepReasoning
			),
		opts.abortSignal
	);
}

async function postAgentRoundUnslotted(
	opts: AgentLoopOptions,
	openaiUrl: string,
	messages: ChatMessage[],
	maxTokens = 8192,
	tools: typeof AGENT_TOOLS = AGENT_TOOLS,
	/** Keep tool schemas but forbid calls (prefix-cache friendly wrap-up). */
	toolChoice: 'auto' | 'none' = 'auto',
	escalatedThinking = false,
	/** Prose already shown this turn (earlier rounds) — streamed text is appended to it. */
	streamBaseline = '',
	keepReasoning?: boolean
): Promise<{
	ok: boolean;
	status: number;
	errorText: string;
	data: ChatCompletionData;
	outboundPrefix?: OutboundPrefixSnapshot;
}> {
	if (isNativeAnthropic(opts)) {
		return postAnthropicRound(opts, messages, maxTokens, tools, toolChoice);
	}

	const withTools = !opts.proseToolsOnly && tools.length > 0 && toolChoice !== 'none';
	const toolRoundThinking = opts.modelProfile?.thinking?.toolRounds === true;
	const thinkingSupported = opts.modelProfile?.thinking?.supported;
	// Plano A: resolved purely from `opts.model`'s name today (no settings-schema change yet) —
	// `undefined` when nothing matches, in which case `universalThinkingFields` below falls back
	// to the original `llmThinkingRequestFields(thinkInput)` call unchanged.
	const familyProfile = resolveModelFamilyProfile({ modelId: opts.model });
	const thinkInput: ThinkingRoundInput & { tools?: typeof AGENT_TOOLS } = {
		model: opts.model,
		thinkingSupported,
		planMode: !!opts.planMode,
		withTools,
		proseToolsOnly: !!opts.proseToolsOnly,
		toolRoundThinking,
		escalatedThinking,
		reasoningEffort: opts.modelProfile?.thinking?.reasoningEffort,
		tools,
	};
	const profileSamp = opts.modelProfile?.sampling;
	const baseSampling = llmSamplingOptions(thinkInput, profileSamp);
	const sampling = {
		...baseSampling,
		...(opts.sampling ?? {}),
	};
	const samplingExtras: Record<string, number> = {};
	if (typeof sampling.top_k === 'number') samplingExtras.top_k = sampling.top_k;
	if (typeof sampling.presence_penalty === 'number') {
		samplingExtras.presence_penalty = sampling.presence_penalty;
	}
	if (typeof sampling.repeat_penalty === 'number') {
		samplingExtras.repeat_penalty = sampling.repeat_penalty;
	}
	if (typeof sampling.min_p === 'number') samplingExtras.min_p = sampling.min_p;
	if (typeof sampling.dry_multiplier === 'number') {
		samplingExtras.dry_multiplier = sampling.dry_multiplier;
	}
	const cappedTokens = toolAwareMaxTokens(
		maxTokens,
		thinkInput,
		opts.modelProfile
			? {
					...opts.modelProfile.completion,
					thinkingMaxTokens: opts.modelProfile.thinking.maxTokens,
				}
			: undefined
	);
	const disableThink = shouldDisableThinking(thinkInput);
	const enableThink = shouldEnableThinking(thinkInput);
	if (disableThink || enableThink) {
		const stamped = stampThinkTagOnLastUser(messages, disableThink);
		messages.splice(0, messages.length, ...stamped);
	}
	const outbound = outboundMessages(messages, keepReasoning ?? (toolRoundThinking || escalatedThinking));

	const toolPayload = opts.proseToolsOnly || tools.length === 0 ? {} : { tools, tool_choice: toolChoice };
	let sentTools: unknown = 'tools' in toolPayload ? toolPayload.tools : null;
	// Plano A: a profiled family may flag its streaming tool-call parser as fragile
	// (`ModelFamilyProfile.preferNonStreamTools`) — buffer the whole reply instead when this
	// round actually offers tools. `readChatCompletionResponse` already branches on the real
	// response content-type, so a buffered JSON reply needs no further changes downstream.
	const useStream = !(withTools && familyProfile?.preferNonStreamTools);

	let response = await fetch(openaiUrl, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			Accept: 'text/event-stream, application/json',
			...(opts.apiKey ? { Authorization: `Bearer ${opts.apiKey}` } : {}),
		},
		signal: opts.abortSignal,
		body: JSON.stringify({
			model: opts.model,
			messages: outbound,
			temperature: sampling.temperature,
			top_p: sampling.top_p,
			...samplingExtras,
			max_tokens: cappedTokens,
			stream: useStream,
			...(useStream ? { stream_options: { include_usage: true } } : {}),
			...toolPayload,
			...llmContextOptions(getContextBudget(opts.numCtx)),
			...requestCacheHints(opts),
			...llmJsonOptions(opts.forceJson),
			...universalThinkingFields(familyProfile?.thinkingFormat, thinkInput),
		}),
	});
	// Some gateways reject tool_choice:none — fall back to empty tools once.
	if (!response.ok && toolChoice === 'none' && tools.length > 0) {
		const errText = await response.text();
		if (/tool_choice|invalid|unsupported/i.test(errText) || response.status === 400) {
			response = await fetch(openaiUrl, {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					Accept: 'text/event-stream, application/json',
					...(opts.apiKey ? { Authorization: `Bearer ${opts.apiKey}` } : {}),
				},
				signal: opts.abortSignal,
				body: JSON.stringify({
					model: opts.model,
					messages: outbound,
					temperature: sampling.temperature,
					top_p: sampling.top_p,
					...samplingExtras,
					max_tokens: cappedTokens,
					stream: true,
					stream_options: { include_usage: true },
					...llmContextOptions(getContextBudget(opts.numCtx)),
					...requestCacheHints(opts),
					...llmJsonOptions(opts.forceJson),
					...universalThinkingFields(familyProfile?.thinkingFormat, {
						model: opts.model,
						thinkingSupported,
						planMode: !!opts.planMode,
						withTools: false,
						proseToolsOnly: !!opts.proseToolsOnly,
						reasoningEffort: opts.modelProfile?.thinking?.reasoningEffort,
					}),
				}),
			});
			sentTools = null;
		} else {
			return { ok: false, status: response.status, errorText: errText, data: {} };
		}
	}
	if (!response.ok) {
		return { ok: false, status: response.status, errorText: await response.text(), data: {} };
	}
	try {
		const data = await readChatCompletionResponse(
			response,
			partial => {
				// Stream visible prose into the pending bubble; skip tool-JSON spam.
				if (!partial || looksLikeToolJson(partial)) return;
				opts.onStreamingText?.(streamBaseline ? `${streamBaseline}\n\n${partial}` : partial);
			},
			{ profile: familyProfile, toolNames: tools.map(t => t.function.name) }
		);
		return {
			ok: true,
			status: 200,
			errorText: '',
			data,
			outboundPrefix: snapshotOutboundPrefix(outbound, sentTools),
		};
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		return { ok: false, status: 502, errorText: message, data: {} };
	}
}

/** llama.cpp / compatible server decode+prefill timings (OpenAI-compat extension). */
type ServerLlmTimings = {
	predicted_per_second?: number;
	prompt_per_second?: number;
	predicted_ms?: number;
	prompt_ms?: number;
	predicted_n?: number;
	prompt_n?: number;
};

type ChatCompletionData = {
	choices?: Array<{
		message?: {
			content?: string | null;
			tool_calls?: ToolCall[];
			reasoning_content?: string | null;
			reasoning?: string | null;
			thinking?: string | null;
		};
		finish_reason?: string | null;
		stop_reason?: string | null;
	}>;
	usage?: {
		prompt_tokens?: number;
		completion_tokens?: number;
		input_tokens?: number;
		output_tokens?: number;
		cached_tokens?: number;
		cache_read_input_tokens?: number;
		cache_creation_input_tokens?: number;
		prompt_tokens_details?: { cached_tokens?: number };
	};
	timings?: ServerLlmTimings;
	/** Client-measured decode window (first streamed token → end), ms. */
	generationMs?: number;
	/** Epoch ms of the first streamed token (content, reasoning or tool-call delta). Streaming only. */
	firstTokenAt?: number;
};

function pickServerTimings(raw: unknown): ServerLlmTimings | undefined {
	if (!raw || typeof raw !== 'object') return undefined;
	const t = raw as Record<string, unknown>;
	const num = (k: string): number | undefined => {
		const v = t[k];
		return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
	};
	const out: ServerLlmTimings = {
		predicted_per_second: num('predicted_per_second'),
		prompt_per_second: num('prompt_per_second'),
		predicted_ms: num('predicted_ms'),
		prompt_ms: num('prompt_ms'),
		predicted_n: num('predicted_n'),
		prompt_n: num('prompt_n'),
	};
	return Object.values(out).some(v => v !== undefined) ? out : undefined;
}

/**
 * Read a chat completion — prefers true SSE streaming with live deltas.
 * Falls back to buffered JSON / full SSE body when the server does not stream.
 */
async function readChatCompletionResponse(
	response: Response,
	onDelta?: (contentSoFar: string) => void,
	recovery?: FamilyRecoveryContext
): Promise<ChatCompletionData> {
	const ctype = (response.headers.get('content-type') || '').toLowerCase();
	const canStream =
		!!response.body &&
		typeof (response.body as { getReader?: unknown }).getReader === 'function' &&
		(ctype.includes('text/event-stream') ||
			ctype.includes('event-stream') ||
			ctype.includes('octet-stream') ||
			!ctype.includes('application/json'));

	if (canStream && response.body) {
		// Do not fall through to response.text(): the stream reader already
		// consumed the body, and a second read hides the real failure.
		return await streamSseChatCompletion(response.body, onDelta, recovery);
	}

	const text = await response.text();
	const trimmed = text.trim();
	if (trimmed.startsWith('data:') || trimmed.startsWith(':')) {
		const data = aggregateSseChatCompletion(trimmed, recovery);
		if (data.choices?.[0]?.message?.content) {
			onDelta?.(String(data.choices[0].message.content));
		}
		return data;
	}
	const parsed = JSON.parse(text) as ChatCompletionData & { timings?: unknown };
	const lifted = liftProseToolsFromCompletion(parsed, recovery);
	const timings = pickServerTimings(parsed.timings) ?? lifted.timings;
	return timings ? { ...lifted, timings } : lifted;
}

async function streamSseChatCompletion(
	body: ReadableStream<Uint8Array>,
	onDelta?: (contentSoFar: string) => void,
	recovery?: FamilyRecoveryContext
): Promise<ChatCompletionData> {
	const reader = body.getReader();
	const decoder = new TextDecoder();
	let buffer = '';
	let content = '';
	let reasoning = '';
	const toolMap = new Map<number, { id: string; type: 'function'; function: { name: string; arguments: string } }>();
	let usage: ChatCompletionData['usage'];
	let timings: ServerLlmTimings | undefined;
	let finishReason: string | null | undefined;
	let stopReason: string | null | undefined;
	let sawToolDelta = false;
	let retractedForTools = false;
	let firstTokenAt: number | undefined;

	const markFirstToken = () => {
		if (firstTokenAt === undefined) firstTokenAt = Date.now();
	};

	// Plano A: hold back a short tail of the live UI preview so a family marker split across
	// SSE chunks (`<tool_c` | `all>`) never flashes half-formed in `opts.onStatus`. `content`
	// itself (used for the final parse once the stream ends) always keeps every character —
	// only what we hand to `onDelta` as-we-go is buffered.
	const previewBuffer = new StreamBuffer({
		prefixSize: 96,
		maxSize: 512,
	});
	let shownContent = '';
	const emitPreview = (delta: string) => {
		if (!onDelta || sawToolDelta) return;
		const safe = previewBuffer.push(delta);
		if (safe) {
			shownContent += safe;
			onDelta(splitThinkContent(shownContent).content);
		}
	};

	const retractPreviewForTools = () => {
		if (retractedForTools) return;
		retractedForTools = true;
		shownContent = '';
		onDelta?.('');
	};

	const appendReasoning = (raw: unknown) => {
		if (typeof raw === 'string' && raw) {
			reasoning += raw;
			markFirstToken();
		}
	};

	const applyChunk = (payload: string) => {
		if (!payload || payload === '[DONE]') return;
		let chunk: {
			usage?: ChatCompletionData['usage'];
			timings?: unknown;
			choices?: Array<{
				finish_reason?: string | null;
				stop_reason?: string | null;
				delta?: {
					content?: string | null;
					reasoning_content?: string | null;
					reasoning?: string | null;
					thinking?: string | null;
					tool_calls?: Array<{
						index?: number;
						id?: string;
						type?: string;
						function?: { name?: string; arguments?: string };
					}>;
				};
				message?: {
					content?: string | null;
					tool_calls?: ToolCall[];
					reasoning_content?: string | null;
					reasoning?: string | null;
					thinking?: string | null;
				};
			}>;
		};
		try {
			chunk = JSON.parse(payload) as typeof chunk;
		} catch {
			return;
		}
		if (chunk.usage) usage = chunk.usage;
		const fromChunk = pickServerTimings(chunk.timings);
		if (fromChunk) timings = fromChunk;
		const choice = chunk.choices?.[0];
		if (!choice) return;
		if (choice.finish_reason) finishReason = choice.finish_reason;
		if (choice.stop_reason) stopReason = choice.stop_reason;
		if (choice.message) {
			if (choice.message.content) {
				content += choice.message.content;
				markFirstToken();
				if (!sawToolDelta) emitPreview(choice.message.content);
			}
			appendReasoning(choice.message.reasoning_content);
			appendReasoning(choice.message.reasoning);
			appendReasoning(choice.message.thinking);
			if (choice.message.tool_calls?.length) {
				sawToolDelta = true;
				retractPreviewForTools();
				markFirstToken();
				for (let i = 0; i < choice.message.tool_calls.length; i++) {
					const tc = choice.message.tool_calls[i];
					toolMap.set(i, {
						id: tc.id,
						type: 'function',
						function: {
							name: tc.function.name,
							arguments: tc.function.arguments || '',
						},
					});
				}
			}
			return;
		}
		const delta = choice.delta;
		if (!delta) return;
		if (typeof delta.content === 'string' && delta.content) {
			content += delta.content;
			markFirstToken();
			if (!sawToolDelta) emitPreview(delta.content);
		}
		appendReasoning(delta.reasoning_content);
		appendReasoning(delta.reasoning);
		appendReasoning(delta.thinking);
		for (const tc of delta.tool_calls ?? []) {
			sawToolDelta = true;
			retractPreviewForTools();
			markFirstToken();
			const idx = tc.index ?? 0;
			const prev = toolMap.get(idx) ?? {
				id: tc.id || `call_${idx}`,
				type: 'function' as const,
				function: { name: '', arguments: '' },
			};
			if (tc.id) prev.id = tc.id;
			if (tc.function?.name) prev.function.name += tc.function.name;
			if (tc.function?.arguments) prev.function.arguments += tc.function.arguments;
			toolMap.set(idx, prev);
		}
	};

	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		buffer += decoder.decode(value, { stream: true });
		const parts = buffer.split(/\r?\n/);
		buffer = parts.pop() ?? '';
		for (const line of parts) {
			const trimmed = line.trim();
			if (!trimmed.startsWith('data:')) continue;
			applyChunk(trimmed.slice(5).trim());
		}
	}
	if (buffer.trim()) {
		const trimmed = buffer.trim();
		if (trimmed.startsWith('data:')) applyChunk(trimmed.slice(5).trim());
	}
	if (!sawToolDelta) {
		const rest = previewBuffer.flush();
		if (rest) shownContent += rest;
		if (shownContent) onDelta?.(splitThinkContent(shownContent).content);
	}

	const generationMs = firstTokenAt !== undefined ? Math.max(1, Date.now() - firstTokenAt) : undefined;

	const tool_calls = [...toolMap.entries()]
		.sort((a, b) => a[0] - b[0])
		.map(([, v]) => v)
		.filter(t => t.function.name);

	if (!tool_calls.length && content.trim()) {
		const lifted = parseProseToolCalls(content, recovery);
		if (lifted.length) {
			return {
				choices: [
					{
						message: { content: null, tool_calls: lifted },
						finish_reason: finishReason,
						stop_reason: stopReason,
					},
				],
				usage,
				timings,
				generationMs,
				firstTokenAt,
			};
		}
	}

	return liftProseToolsFromCompletion(
		{
			choices: [
				{
					message: {
						content: content || null,
						tool_calls: tool_calls.length ? tool_calls : undefined,
						...(reasoning ? { reasoning_content: reasoning } : {}),
					},
					finish_reason: finishReason,
					stop_reason: stopReason,
				},
			],
			usage,
			timings,
			generationMs,
			firstTokenAt,
		},
		recovery
	);
}

/**
 * TabbyAPI / some OpenAI-compat servers ignore stream:false and return SSE
 * (text/event-stream). Aggregate chunks into a single chat.completion shape.
 */

/** Normalize message.content (string | parts[] | object) into plain text. */
function coerceMessageContent(raw: unknown): string {
	if (raw == null) return '';
	if (typeof raw === 'string') return raw;
	if (Array.isArray(raw)) {
		return raw
			.map(part => {
				if (typeof part === 'string') return part;
				if (part && typeof part === 'object') {
					const o = part as Record<string, unknown>;
					if (typeof o.text === 'string') return o.text;
					if (typeof o.content === 'string') return o.content;
				}
				return '';
			})
			.join('');
	}
	if (typeof raw === 'object') {
		// Some gateways return already-parsed JSON in `content`
		try {
			return JSON.stringify(raw);
		} catch {
			return '';
		}
	}
	return String(raw);
}

/** Lift prose {"tool_calls":[...]} from content into native tool_calls when missing. */
function liftProseToolsFromCompletion(data: ChatCompletionData, recovery?: FamilyRecoveryContext): ChatCompletionData {
	const choice = data.choices?.[0];
	const msg = choice?.message;
	if (!msg) return data;
	if (msg.tool_calls?.length) return data;
	const text = coerceMessageContent(msg.content).trim();
	if (!text) return data;
	const lifted = parseProseToolCalls(text, recovery);
	if (!lifted.length) return data;
	return {
		...data,
		choices: [
			{
				...choice,
				message: {
					...msg,
					content: null,
					tool_calls: lifted,
				},
			},
		],
	};
}

function aggregateSseChatCompletion(raw: string, recovery?: FamilyRecoveryContext): ChatCompletionData {
	let content = '';
	let reasoning = '';
	const toolMap = new Map<number, { id: string; type: 'function'; function: { name: string; arguments: string } }>();
	let usage: ChatCompletionData['usage'];
	let timings: ServerLlmTimings | undefined;
	let finishReason: string | null | undefined;
	let stopReason: string | null | undefined;

	const appendReasoning = (rawField: unknown) => {
		if (typeof rawField === 'string' && rawField) reasoning += rawField;
	};

	for (const line of raw.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed.startsWith('data:')) continue;
		const payload = trimmed.slice(5).trim();
		if (!payload || payload === '[DONE]') continue;
		let chunk: {
			usage?: ChatCompletionData['usage'];
			timings?: unknown;
			choices?: Array<{
				finish_reason?: string | null;
				stop_reason?: string | null;
				delta?: {
					content?: string | null;
					reasoning_content?: string | null;
					reasoning?: string | null;
					thinking?: string | null;
					tool_calls?: Array<{
						index?: number;
						id?: string;
						type?: string;
						function?: { name?: string; arguments?: string };
					}>;
				};
				message?: {
					content?: string | null;
					tool_calls?: ToolCall[];
					reasoning_content?: string | null;
					reasoning?: string | null;
					thinking?: string | null;
				};
			}>;
		};
		try {
			chunk = JSON.parse(payload) as typeof chunk;
		} catch {
			continue;
		}
		if (chunk.usage) {
			usage = chunk.usage;
		}
		const fromChunk = pickServerTimings(chunk.timings);
		if (fromChunk) timings = fromChunk;
		const choice = chunk.choices?.[0];
		if (!choice) continue;
		if (choice.finish_reason) finishReason = choice.finish_reason;
		if (choice.stop_reason) stopReason = choice.stop_reason;
		// Rare non-streaming chunk shaped as full message inside SSE
		if (choice.message) {
			if (choice.message.content) content += choice.message.content;
			appendReasoning(choice.message.reasoning_content);
			appendReasoning(choice.message.reasoning);
			appendReasoning(choice.message.thinking);
			if (choice.message.tool_calls?.length) {
				for (let i = 0; i < choice.message.tool_calls.length; i++) {
					const tc = choice.message.tool_calls[i];
					toolMap.set(i, {
						id: tc.id,
						type: 'function',
						function: {
							name: tc.function.name,
							arguments: tc.function.arguments || '',
						},
					});
				}
			}
			continue;
		}
		const delta = choice.delta;
		if (!delta) continue;
		if (typeof delta.content === 'string') {
			content += delta.content;
		}
		appendReasoning(delta.reasoning_content);
		appendReasoning(delta.reasoning);
		appendReasoning(delta.thinking);
		for (const tc of delta.tool_calls ?? []) {
			const idx = tc.index ?? 0;
			const prev = toolMap.get(idx) ?? {
				id: tc.id || `call_${idx}`,
				type: 'function' as const,
				function: { name: '', arguments: '' },
			};
			if (tc.id) prev.id = tc.id;
			if (tc.function?.name) prev.function.name += tc.function.name;
			if (tc.function?.arguments) prev.function.arguments += tc.function.arguments;
			toolMap.set(idx, prev);
		}
	}

	const tool_calls = [...toolMap.entries()]
		.sort((a, b) => a[0] - b[0])
		.map(([, v]) => v)
		.filter(t => t.function.name);

	// If the model streamed tool JSON only into content (no native tool_calls deltas)
	if (!tool_calls.length && content.trim()) {
		const lifted = parseProseToolCalls(content, recovery);
		if (lifted.length) {
			return {
				choices: [
					{
						message: { content: null, tool_calls: lifted },
						finish_reason: finishReason,
						stop_reason: stopReason,
					},
				],
				usage,
				timings,
			};
		}
	}

	return {
		choices: [
			{
				message: {
					content: content || null,
					tool_calls: tool_calls.length ? tool_calls : undefined,
					...(reasoning ? { reasoning_content: reasoning } : {}),
				},
				finish_reason: finishReason,
				stop_reason: stopReason,
			},
		],
		usage,
		timings,
	};
}

/** OpenAI-style history, including tool rows, converted to Anthropic tool_use / tool_result pairs. */
export function toAnthropicChatMessages(messages: ChatMessage[]): Array<Record<string, unknown>> {
	const converted: Array<Record<string, unknown>> = [];
	for (const m of messages) {
		if (m.role === 'system') continue;
		if (m.role === 'user') {
			converted.push({ role: 'user', content: toAnthropicContent(m.content) });
			continue;
		}
		if (m.role === 'assistant') {
			const content: Array<Record<string, unknown>> = [];
			const text = contentToPlainText(m.content);
			if (text) {
				content.push({ type: 'text', text });
			}
			for (const tc of m.tool_calls ?? []) {
				let input: Record<string, unknown> = {};
				try {
					input = JSON.parse(tc.function.arguments || '{}') as Record<string, unknown>;
				} catch {
					input = {};
				}
				content.push({
					type: 'tool_use',
					id: tc.id,
					name: tc.function.name,
					input,
				});
			}
			converted.push({ role: 'assistant', content: content.length ? content : [{ type: 'text', text: '' }] });
			continue;
		}
		if (m.role === 'tool') {
			const resultBlock: Record<string, unknown> = {
				type: 'tool_result',
				tool_use_id: m.tool_call_id,
				content: contentToPlainText(m.content),
			};
			const last = converted[converted.length - 1];
			const lastContent = last?.content;
			const canMerge =
				last &&
				last.role === 'user' &&
				Array.isArray(lastContent) &&
				(lastContent as Array<Record<string, unknown>>).length > 0 &&
				(lastContent as Array<Record<string, unknown>>).every(c => c.type === 'tool_result');
			if (canMerge) {
				(lastContent as Array<Record<string, unknown>>).push(resultBlock);
			} else {
				converted.push({
					role: 'user',
					content: [resultBlock],
				});
			}
		}
	}
	return filterAnthropicToolResults(converted);
}

async function postAnthropicRound(
	opts: AgentLoopOptions,
	messages: ChatMessage[],
	maxTokens = 8192,
	activeTools: typeof AGENT_TOOLS = AGENT_TOOLS,
	toolChoice: 'auto' | 'none' = 'auto'
): Promise<{
	ok: boolean;
	status: number;
	errorText: string;
	data: {
		choices?: Array<{ message?: { content?: string | null; tool_calls?: ToolCall[] } }>;
		usage?: {
			input_tokens?: number;
			output_tokens?: number;
			cache_read_input_tokens?: number;
			cache_creation_input_tokens?: number;
		};
	};
	outboundPrefix?: OutboundPrefixSnapshot;
}> {
	const system = messages
		.filter(m => m.role === 'system')
		.map(m => contentToPlainText(m.content))
		.join('\n');
	const safeConverted = toAnthropicChatMessages(messages);

	const tools = anthropicToolsWithCache(
		activeTools.map(t => ({
			name: t.function.name,
			description: t.function.description,
			input_schema: t.function.parameters,
		}))
	);

	const response = await fetch('https://api.anthropic.com/v1/messages', {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			'x-api-key': opts.apiKey,
			'anthropic-version': '2023-06-01',
		},
		signal: opts.abortSignal,
		body: JSON.stringify({
			model: opts.model,
			max_tokens: maxTokens,
			system: anthropicSystemBlocks(system),
			messages: safeConverted,
			...(activeTools.length
				? {
						tools,
						tool_choice: toolChoice === 'none' ? { type: 'none' } : { type: 'auto' },
					}
				: {}),
		}),
	});

	if (!response.ok) {
		return { ok: false, status: response.status, errorText: await response.text(), data: {} };
	}

	const raw = (await response.json()) as {
		content?: Array<{ type: string; text?: string; id?: string; name?: string; input?: Record<string, unknown> }>;
		usage?: {
			input_tokens?: number;
			output_tokens?: number;
			cache_read_input_tokens?: number;
			cache_creation_input_tokens?: number;
		};
	};

	const textParts = (raw.content ?? []).filter(c => c.type === 'text').map(c => c.text ?? '');
	const toolUses = (raw.content ?? []).filter(c => c.type === 'tool_use');
	const tool_calls: ToolCall[] = toolUses.map((t, i) => ({
		id: t.id ?? `ant_${i}`,
		type: 'function',
		function: {
			name: t.name ?? 'unknown',
			arguments: JSON.stringify(t.input ?? {}),
		},
	}));

	const anthropicTools = activeTools.length ? tools : null;
	return {
		ok: true,
		status: 200,
		errorText: '',
		data: {
			choices: [
				{
					message: {
						content: textParts.join('\n'),
						tool_calls: tool_calls.length ? tool_calls : undefined,
					},
				},
			],
			usage: raw.usage,
		},
		outboundPrefix: snapshotOutboundPrefix(safeConverted, {
			system: anthropicSystemBlocks(system),
			tools: anthropicTools,
		}),
	};
}

function isBrokenToolHistoryError(status: number, errText: string): boolean {
	if (status < 400) return false;
	return /no user query found|multi_step_tool_call_failed|argo exception|tool_use ids were found without|without\s+`?tool_result|each `tool_use` block must have|tool_use.*tool_result|tool_result.*tool_use|tool_call_id|messages with role ['"]tool['"]|did not find (a )?tool (response|result)|tool_calls must be followed|unclosed tool|missing tool (call )?result|invalid.*tool.*message|tool call result/i.test(
		errText
	);
}

/** Ensure every tool_call from the last assistant turn has a matching tool message. */
function ensureToolResultsForCalls(messages: ChatMessage[], toolCalls: ToolCall[], reason: string): void {
	const have = new Set(messages.filter(m => m.role === 'tool' && m.tool_call_id).map(m => m.tool_call_id as string));
	for (const call of toolCalls) {
		if (have.has(call.id)) continue;
		messages.push({
			role: 'tool',
			tool_call_id: call.id,
			name: call.function.name,
			content: reason,
		});
		have.add(call.id);
	}
}

/** Gateway (llama-server) rejected tool call because arguments JSON was cut mid-stream or malformed. */
function isTruncatedToolCallError(status: number, errText: string): boolean {
	if (status < 400) return false;
	return (
		/invalid tool call arguments|unexpected end of json|tool call arguments|failed to parse tool call|missing closing quote|json\.exception\.parse_error|parse error at line/i.test(
			errText
		) || /<\/?new_string>|<parameter\s*=/i.test(errText)
	);
}

/** Drop trailing commas before } or ] (common local-model JSON). */
function stripTrailingCommas(text: string): string {
	return text.replace(/,\s*([}\]])/g, '$1');
}

/**
 * Parse tool arguments; attempt light repair when local models truncate trailing braces/quotes.
 */
export function parseToolArguments(raw: string): Record<string, unknown> {
	const text = raw.trim() || '{}';
	const candidates = [
		text,
		stripTrailingCommas(text),
		repairJsonStringEscapes(text),
		repairJsonStringEscapes(stripTrailingCommas(text)),
		balanceJsonBrackets(text),
		balanceJsonBrackets(stripTrailingCommas(repairJsonStringEscapes(text))),
	];
	for (const c of candidates) {
		try {
			const v = JSON.parse(c) as unknown;
			if (v && typeof v === 'object' && !Array.isArray(v)) {
				return v as Record<string, unknown>;
			}
		} catch {
			/* next */
		}
	}
	let repaired = stripTrailingCommas(repairJsonStringEscapes(text));
	// Close an open JSON string if content was cut mid-file.
	const quoteCount = (repaired.match(/(?<!\\)"/g) || []).length;
	if (quoteCount % 2 === 1) {
		repaired += '"';
	}
	const opens = (repaired.match(/\{/g) || []).length;
	const closes = (repaired.match(/\}/g) || []).length;
	if (opens > closes) {
		repaired += '}'.repeat(opens - closes);
	}
	try {
		return JSON.parse(stripTrailingCommas(repaired)) as Record<string, unknown>;
	} catch (err) {
		throw new Error(err instanceof Error ? err.message : 'unexpected end of JSON input');
	}
}

function sanitizeMessages(messages: ChatMessage[], keepCurrentTurnReasoning = false): ChatMessage[] {
	return outboundMessages(
		messages.map(m => {
			const content = typeof m.content === 'string' ? stripThinkBlocks(m.content) : (m.content ?? '');
			const next: ChatMessage = { role: m.role, content };
			if (m.tool_call_id) next.tool_call_id = m.tool_call_id;
			if (m.name) next.name = m.name;
			if (m.reasoning_content) next.reasoning_content = m.reasoning_content;
			if (m.tool_calls?.length) {
				next.tool_calls = m.tool_calls.map(tc => {
					const args = toWireToolArguments(tc.function.arguments ?? '', parseToolArguments);
					return args === tc.function.arguments
						? tc
						: { ...tc, function: { ...tc.function, arguments: args } };
				});
			}
			return next;
		}),
		keepCurrentTurnReasoning
	);
}

function buildUserContent(
	task: string,
	images?: Array<{ mime: string; dataUrl: string; label?: string }>
): string | ContentPart[] {
	if (!images?.length) return task;
	const parts: ContentPart[] = [{ type: 'text', text: task }];
	for (const img of images) {
		parts.push({ type: 'image_url', image_url: { url: img.dataUrl } });
	}
	return parts;
}

function contentToPlainText(content: string | ContentPart[]): string {
	if (typeof content === 'string') return content;
	return content
		.map(p => (p.type === 'text' ? p.text : p.type === 'image_url' ? '[image]' : ''))
		.filter(Boolean)
		.join('\n');
}

function toAnthropicContent(content: string | ContentPart[]): string | Array<Record<string, unknown>> {
	if (typeof content === 'string') return content;
	return content.map(p => {
		if (p.type === 'text') return { type: 'text', text: p.text };
		const url = p.image_url.url;
		const m = /^data:([^;]+);base64,(.+)$/i.exec(url);
		if (m) {
			return {
				type: 'image',
				source: { type: 'base64', media_type: m[1], data: m[2] },
			};
		}
		return { type: 'image', source: { type: 'url', url } };
	});
}

/**
 * Vision tokens charged per attached image in the prompt estimate. The real count
 * depends on the model's image resolution; this is a fixed planning value, and the
 * server's reported prompt tokens take over (see lastRealPromptTokens) once known.
 */
const IMAGE_TOKEN_ESTIMATE = 1024;

/**
 * Prompt-size estimate for compaction decisions. An image's data URL is megabytes
 * of base64: counting its characters as text made one attachment look like a
 * 200k-token prompt, which forced a hard compaction before the first request and
 * dropped the image. Images are counted as a fixed token cost instead.
 */
export function estimateTokens(messages: ChatMessage[]): number {
	let chars = 0;
	let images = 0;
	for (const m of messages) {
		if (Array.isArray(m.content)) {
			for (const part of m.content) {
				if (part.type === 'image_url') images++;
				else chars += part.text.length;
			}
			chars += JSON.stringify({ ...m, content: undefined }).length;
		} else {
			chars += JSON.stringify(m).length;
		}
	}
	return Math.ceil(chars / 4) + images * IMAGE_TOKEN_ESTIMATE;
}

function truncateHistory(text: string, max: number): string {
	const t = text.trim();
	return t.length <= max ? t : t.slice(0, max - 1) + '…';
}

async function runProseToolFallback(
	opts: AgentLoopOptions,
	messages: ChatMessage[],
	actions: string[]
): Promise<string> {
	messages.push({
		role: 'user',
		content:
			'Your API does not support native tools. Reply with ONLY a JSON array of tool calls like ' +
			'[{"name":"write","arguments":{"path":"file.ts","content":"..."}}] ' +
			'or a final plaintext answer if no tools are needed.',
	});

	const base = (opts.baseUrl || defaultBase(opts.provider)).replace(/\/$/, '');
	const response = await slotFetch(opts, `${base}/chat/completions`, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			Accept: 'application/json',
			...(opts.apiKey ? { Authorization: `Bearer ${opts.apiKey}` } : {}),
		},
		signal: opts.abortSignal,
		body: JSON.stringify({
			model: opts.model,
			messages,
			temperature: 0.1,
			stream: false,
			max_tokens: 2048,
		}),
	});

	if (!response.ok) {
		throw new Error(`LLM error ${response.status}: ${await response.text()}`);
	}

	const recovery: FamilyRecoveryContext = {
		profile: resolveModelFamilyProfile({ modelId: opts.model }),
		toolNames: actions,
	};
	const data = await readChatCompletionResponse(response, undefined, recovery);
	const text = data.choices?.[0]?.message?.content ?? '';
	const calls = parseProseToolCalls(text, recovery);

	if (!calls.length) {
		return text || '(empty)';
	}

	for (const call of calls) {
		let args: Record<string, unknown> = {};
		try {
			args = JSON.parse(call.function.arguments || '{}') as Record<string, unknown>;
		} catch {
			args = {};
		}
		if (MUTATING.has(call.function.name)) {
			const approval = await ApprovalDialog.show({
				sessionTitle: opts.sessionTitle,
				tool: call.function.name,
				arguments: summarizeArgs(call.function.name, args),
				risk: 'medium',
				reason: describeMutation(call.function.name, args),
			});
			if (!approval.approved) {
				actions.push(`${call.function.name} denied`);
				continue;
			}
		}
		const output = await executeTool(opts, call.function.name, args, call.id, opts.depth ?? 0);
		actions.push(
			output.startsWith('Error:')
				? `${call.function.name} failed`
				: `${call.function.name} ${String(args.path ?? '')}`.trim()
		);
	}

	const failed = actions.filter(a => /\b(failed|denied|blocked)\b/i.test(a));
	if (!actions.length) return text;
	if (failed.length) {
		return `Finished with failures.\n${summarizeActionsForLlm(actions)}`;
	}
	return `Done.\n${summarizeActionsForLlm(actions)}`;
}

function uniqHandoffPaths(paths: string[]): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const p of paths) {
		const n = String(p ?? '')
			.trim()
			.replace(/\\/g, '/');
		if (!n) continue;
		const k = n.toLowerCase();
		if (seen.has(k)) continue;
		seen.add(k);
		out.push(n);
		if (out.length >= 24) break;
	}
	return out;
}

async function gatherRepoSnapshotForHandoff(workspaceRoot?: string) {
	if (!workspaceRoot) return null;
	try {
		const [headRes, statusRes] = await Promise.all([
			execFileAsync('git', ['rev-parse', 'HEAD'], {
				cwd: workspaceRoot,
				windowsHide: true,
				maxBuffer: 64 * 1024,
			}),
			execFileAsync('git', ['status', '--short', '--branch'], {
				cwd: workspaceRoot,
				windowsHide: true,
				maxBuffer: 512 * 1024,
			}),
		]);
		return (
			parseRepoSnapshot({
				head: (headRes.stdout || '').trim(),
				statusShort: (statusRes.stdout || statusRes.stderr || '').trim(),
			}) ?? null
		);
	} catch {
		return null;
	}
}

/** Compact action stats for LLM context (not a raw tool log). */
function summarizeActionsForLlm(actions: string[]): string {
	if (!actions.length) {
		return 'Progress: (no tools yet)';
	}
	const writes = actions.filter(a => a.startsWith('write ') || a.startsWith('edit ') || a.startsWith('apply_patch '));
	const deletes = actions.filter(a => a.startsWith('delete '));
	const shellsOk = actions.filter(
		a => a.startsWith('shell ') && a !== 'shell failed' && !/blocked|denied|threw/.test(a)
	);
	const fails = actions.filter(
		a =>
			/\b(failed|denied|threw|bad-args)\b/.test(a) ||
			/blocked \(plan mode\)|blocked \(hook\)|blocked \(too large\)|rejected \(diff\)/.test(a)
	);
	const patterns = new Map<string, number>();
	for (const f of fails) {
		const key = shortenActionLabel(f);
		patterns.set(key, (patterns.get(key) || 0) + 1);
	}
	const failSummary = [...patterns.entries()]
		.sort((a, b) => b[1] - a[1])
		.slice(0, 6)
		.map(([k, n]) => (n > 1 ? `${k}×${n}` : k))
		.join('; ');
	const recentWrites = [...new Set(writes.map(shortenActionLabel))].slice(-6);
	return [
		`Progress: writes=${writes.length}, deletes=${deletes.length}, shell_ok=${shellsOk.length}, fails=${fails.length}, total=${actions.length}`,
		recentWrites.length ? `Recent writes: ${recentWrites.join('; ')}` : '',
		failSummary ? `Failure patterns: ${failSummary}` : '',
	]
		.filter(Boolean)
		.join('\n');
}

function shortenActionLabel(a: string): string {
	if (a === 'shell failed') return 'shell failed';
	if (/blocked/.test(a)) {
		return a.replace(/\s*\([^)]*\)/g, '').slice(0, 40);
	}
	if (a.startsWith('write ') || a.startsWith('edit ')) {
		const verb = a.startsWith('edit ') ? 'edit' : 'write';
		const p = a.slice(verb.length + 1).replace(/\\/g, '/');
		const bits = p.split('/').filter(Boolean);
		return `${verb} ${bits.slice(-2).join('/')}`;
	}
	if (a.startsWith('delete ')) {
		const p = a.slice(7).replace(/\\/g, '/');
		const bits = p.split('/').filter(Boolean);
		return `delete ${bits.slice(-2).join('/')}`;
	}
	if (a.startsWith('shell ')) {
		const cmd = a.slice(6);
		if (/^type\s|^Get-Content\b|^cat\s/i.test(cmd)) return 'shell type(file)';
		if (/dotnet\s+build/i.test(cmd)) return 'shell dotnet build';
		if (/dotnet\s+test/i.test(cmd)) return 'shell dotnet test';
		if (/^dir\b|^ls\b/i.test(cmd)) return 'shell list';
		if (/^if exist\b/i.test(cmd)) return 'shell if-exist';
		return `shell ${cmd.slice(0, 36)}${cmd.length > 36 ? '…' : ''}`;
	}
	return a.slice(0, 48);
}

function normalizeToolCalls(raw: ToolCall[] | undefined): ToolCall[] {
	if (!raw?.length) return [];
	return raw
		.map((tc, i) => {
			const name = tc.function?.name;
			if (!name) return null;
			const rawArgs = tc.function.arguments as unknown;
			const argumentsJson =
				rawArgs && typeof rawArgs === 'object' ? JSON.stringify(rawArgs) : String(rawArgs ?? '{}');
			return {
				id: tc.id || `call_${i}`,
				type: 'function' as const,
				function: {
					name,
					arguments: argumentsJson || '{}',
				},
			};
		})
		.filter((x): x is ToolCall => Boolean(x));
}

function stripMarkdownFences(text: string): string {
	return text
		.replace(/```(?:json|javascript|js|ts)?\s*/gi, '')
		.replace(/```/g, '')
		.trim();
}

/** Repair invalid JSON escapes like c:\Teste → c:\\Teste inside quoted strings. */
function repairJsonStringEscapes(text: string): string {
	let out = '';
	let inString = false;
	let escaped = false;
	for (let i = 0; i < text.length; i++) {
		const ch = text[i];
		if (escaped) {
			out += ch;
			escaped = false;
			continue;
		}
		if (ch === '\\' && inString) {
			const next = text[i + 1];
			if (next && '"\\/bfnrtu'.includes(next)) {
				out += ch;
				escaped = true;
			} else {
				// Invalid escape (e.g. \T in Windows paths) → double the backslash
				out += '\\\\';
			}
			continue;
		}
		if (ch === '"') {
			inString = !inString;
		}
		out += ch;
	}
	return out;
}

function extractJsonObjectSpan(text: string): string | null {
	const obj = text.indexOf('{');
	const arr = text.indexOf('[');
	if (obj < 0 && arr < 0) return null;
	// Take from the first structure to the end so truncated closers can be balanced.
	const start = obj < 0 ? arr : arr < 0 ? obj : Math.min(obj, arr);
	return text.slice(start).trim();
}

/** Insert missing }/] when local models truncate or under-close tool JSON. */
function balanceJsonBrackets(text: string): string {
	let out = '';
	let inString = false;
	let escaped = false;
	const stack: string[] = [];
	for (let i = 0; i < text.length; i++) {
		const ch = text[i];
		if (escaped) {
			out += ch;
			escaped = false;
			continue;
		}
		if (ch === '\\' && inString) {
			out += ch;
			escaped = true;
			continue;
		}
		if (ch === '"') {
			inString = !inString;
			out += ch;
			continue;
		}
		if (inString) {
			out += ch;
			continue;
		}
		if (ch === '{' || ch === '[') {
			stack.push(ch);
			out += ch;
			continue;
		}
		if (ch === '}' || ch === ']') {
			const expect = ch === '}' ? '{' : '[';
			while (stack.length && stack[stack.length - 1] !== expect) {
				const top = stack.pop()!;
				out += top === '{' ? '}' : ']';
			}
			if (stack.length && stack[stack.length - 1] === expect) {
				stack.pop();
				out += ch;
			}
			continue;
		}
		out += ch;
	}
	if (inString) {
		out += '"';
	}
	while (stack.length) {
		const top = stack.pop()!;
		out += top === '{' ? '}' : ']';
	}
	return out;
}

function tryParseJsonObject(text: string): Record<string, unknown> | null {
	const candidates = [
		text,
		stripTrailingCommas(text),
		repairJsonStringEscapes(text),
		repairJsonStringEscapes(stripTrailingCommas(text)),
		balanceJsonBrackets(text),
		balanceJsonBrackets(stripTrailingCommas(repairJsonStringEscapes(text))),
	];
	for (const c of candidates) {
		try {
			let v: unknown = JSON.parse(c);
			// Double-encoded JSON string
			if (typeof v === 'string') {
				const inner = v.trim();
				if (inner.startsWith('{') || inner.startsWith('[')) {
					v = JSON.parse(balanceJsonBrackets(repairJsonStringEscapes(stripTrailingCommas(inner))));
				}
			}
			if (v && typeof v === 'object' && !Array.isArray(v)) {
				return v as Record<string, unknown>;
			}
		} catch {
			/* next */
		}
	}
	return null;
}

function tryParseJsonArray(text: string): unknown[] | null {
	const candidates = [
		text,
		stripTrailingCommas(text),
		repairJsonStringEscapes(text),
		repairJsonStringEscapes(stripTrailingCommas(text)),
		balanceJsonBrackets(text),
		balanceJsonBrackets(stripTrailingCommas(repairJsonStringEscapes(text))),
	];
	for (const c of candidates) {
		try {
			let v: unknown = JSON.parse(c);
			if (typeof v === 'string') {
				const inner = v.trim();
				if (inner.startsWith('[')) {
					v = JSON.parse(balanceJsonBrackets(repairJsonStringEscapes(stripTrailingCommas(inner))));
				}
			}
			if (Array.isArray(v)) return v as unknown[];
		} catch {
			/* next */
		}
	}
	return null;
}

/** Strip closed + trailing unclosed think blocks before lifting tool calls from content. */
function stripThinkForProtocol(text: string): string {
	return stripThinkBlocks(text)
		.replace(/<think\b[^>]*>[\s\S]*$/i, '')
		.trim();
}

/**
 * Walk top-level JSON values glued back-to-back (e.g. `{...}{...}`).
 */
function splitGluedJsonValues(text: string): string[] {
	const out: string[] = [];
	let i = 0;
	while (i < text.length) {
		while (i < text.length && /\s/.test(text[i])) i++;
		if (i >= text.length) break;
		const startCh = text[i];
		if (startCh !== '{' && startCh !== '[') break;
		const open = startCh;
		const close = open === '{' ? '}' : ']';
		let depth = 0;
		let inString = false;
		let escaped = false;
		let end = -1;
		for (let j = i; j < text.length; j++) {
			const ch = text[j];
			if (escaped) {
				escaped = false;
				continue;
			}
			if (ch === '\\' && inString) {
				escaped = true;
				continue;
			}
			if (ch === '"') {
				inString = !inString;
				continue;
			}
			if (inString) continue;
			if (ch === open) depth++;
			else if (ch === close) {
				depth--;
				if (depth === 0) {
					end = j;
					break;
				}
			}
		}
		if (end < 0) {
			out.push(text.slice(i));
			break;
		}
		out.push(text.slice(i, end + 1));
		i = end + 1;
	}
	return out;
}

/**
 * Plano A: the per-family grammar context a `parseProseToolCalls` caller may supply so a
 * non-Qwen leaked tool-call shape (Kimi sentinels, Mistral `[TOOL_CALLS]`, Harmony channels…)
 * gets one more recovery attempt when every pre-existing JSON/XML heuristic below finds
 * nothing. Omitted (the default at most call sites) — this function's behavior is unchanged.
 */
export interface FamilyRecoveryContext {
	profile?: ModelFamilyProfile;
	toolNames?: Iterable<string>;
}

export function parseProseToolCalls(text: string, recovery?: FamilyRecoveryContext): ToolCall[] {
	const cleaned = stripMarkdownFences(stripThinkForProtocol(text));
	const span = extractJsonObjectSpan(cleaned) ?? cleaned;

	const asToolCall = (name: string, args: unknown, id: string, index: number): ToolCall | null => {
		if (!name) return null;
		let argumentsJson: string;
		if (typeof args === 'string') {
			const repaired = tryParseJsonObject(args);
			argumentsJson = repaired ? JSON.stringify(repaired) : args;
		} else {
			argumentsJson = JSON.stringify(args && typeof args === 'object' ? args : {});
		}
		return {
			id: id || `prose_${index}`,
			type: 'function',
			function: { name, arguments: argumentsJson || '{}' },
		};
	};

	const fromArray = (arr: unknown[]): ToolCall[] =>
		arr
			.map((item, i) => {
				if (!item || typeof item !== 'object') return null;
				const o = item as Record<string, unknown>;
				const fn = o.function as Record<string, unknown> | undefined;
				if (fn && typeof fn.name === 'string') {
					return asToolCall(fn.name, fn.arguments, String(o.id ?? ''), i);
				}
				if (typeof o.name === 'string') {
					return asToolCall(o.name, o.arguments ?? o.args, String(o.id ?? ''), i);
				}
				return null;
			})
			.filter((x): x is ToolCall => Boolean(x));

	const liftObject = (obj: Record<string, unknown>, indexBase: number): ToolCall[] => {
		if (Array.isArray(obj.tool_calls)) {
			return fromArray(obj.tool_calls).map((c, i) => ({
				...c,
				id: c.id || `prose_${indexBase + i}`,
			}));
		}
		if (typeof obj.tool_calls === 'string') {
			const arr = tryParseJsonArray(obj.tool_calls);
			if (arr?.length) {
				return fromArray(arr).map((c, i) => ({
					...c,
					id: c.id || `prose_${indexBase + i}`,
				}));
			}
		}
		if (typeof obj.name === 'string' && (obj.arguments !== undefined || obj.args !== undefined)) {
			const one = asToolCall(
				obj.name,
				obj.arguments ?? obj.args,
				String(obj.id ?? `prose_${indexBase}`),
				indexBase
			);
			return one ? [one] : [];
		}
		if (obj.function && typeof obj.function === 'object') {
			const fn = obj.function as Record<string, unknown>;
			const one = asToolCall(
				String(fn.name ?? ''),
				fn.arguments,
				String(obj.id ?? `prose_${indexBase}`),
				indexBase
			);
			return one ? [one] : [];
		}
		return [];
	};

	// Glued tool JSON: `{...}{...}` or multiple tool_call objects.
	const glued = splitGluedJsonValues(span);
	if (glued.length > 1) {
		const gluedCalls: ToolCall[] = [];
		for (const piece of glued) {
			const pieceObj = tryParseJsonObject(piece);
			if (pieceObj) gluedCalls.push(...liftObject(pieceObj, gluedCalls.length));
			else {
				const arr = tryParseJsonArray(piece);
				if (arr?.length) gluedCalls.push(...fromArray(arr));
			}
		}
		if (gluedCalls.length) return gluedCalls;
	}

	const obj = tryParseJsonObject(span);
	if (obj) {
		const lifted = liftObject(obj, 0);
		if (lifted.length) return lifted;
	}

	const asArray = tryParseJsonArray(span);
	if (asArray?.length) {
		const calls = fromArray(asArray);
		if (calls.length) return calls;
	}

	// Regex fallback: write({ path, content }) dumped as almost-JSON
	const writeMatch =
		/"name"\s*:\s*"write"[\s\S]*?"path"\s*:\s*"((?:\\.|[^"\\])*)"[\s\S]*?"content"\s*:\s*"((?:\\.|[^"\\])*)"/i.exec(
			cleaned
		) || /write[\s\S]*?"path"\s*:\s*"((?:\\.|[^"\\])*)"[\s\S]*?"content"\s*:\s*"((?:\\.|[^"\\])*)"/i.exec(cleaned);
	if (writeMatch) {
		const unescape = (s: string) => {
			try {
				return JSON.parse(`"${s}"`) as string;
			} catch {
				return s.replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
			}
		};
		return [
			{
				id: 'prose_write_0',
				type: 'function',
				function: {
					name: 'write',
					arguments: JSON.stringify({
						path: unescape(writeMatch[1]),
						content: unescape(writeMatch[2]),
					}),
				},
			},
		];
	}

	const shellMatch = /"name"\s*:\s*"shell"[\s\S]*?"command"\s*:\s*"((?:\\.|[^"\\])*)"/i.exec(cleaned);
	if (shellMatch) {
		const unescape = (s: string) => {
			try {
				return JSON.parse(`"${s}"`) as string;
			} catch {
				return s.replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
			}
		};
		return [
			{
				id: 'prose_shell_0',
				type: 'function',
				function: {
					name: 'shell',
					arguments: JSON.stringify({ command: unescape(shellMatch[1]) }),
				},
			},
		];
	}

	const listMatch = /"name"\s*:\s*"list"[\s\S]*?"path"\s*:\s*"((?:\\.|[^"\\])*)"/i.exec(cleaned);
	if (listMatch) {
		const unescape = (s: string) => {
			try {
				return JSON.parse(`"${s}"`) as string;
			} catch {
				return s.replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
			}
		};
		const recursive = /"recursive"\s*:\s*true/i.test(cleaned);
		return [
			{
				id: 'prose_list_0',
				type: 'function',
				function: {
					name: 'list',
					arguments: JSON.stringify({
						path: unescape(listMatch[1]),
						recursive,
					}),
				},
			},
		];
	}

	const writeBlock = /```write\s+([^\n]+)\n([\s\S]*?)```/i.exec(text);
	if (writeBlock) {
		return [
			{
				id: 'prose_write_0',
				type: 'function',
				function: {
					name: 'write',
					arguments: JSON.stringify({
						path: writeBlock[1].trim(),
						content: writeBlock[2],
					}),
				},
			},
		];
	}

	// Qwen/Hermes XML tool markup → native tool_calls
	const fromXml = parseXmlToolCalls(cleaned);
	if (fromXml.length) return fromXml;

	// Plano A: one more pass through the profiled model's own family grammars (Kimi sentinels,
	// Mistral `[TOOL_CALLS]`, Harmony channels, DeepSeek-R1/GLM/Granite/… — see
	// `universal/families/`) for shapes none of the heuristics above recognize. No-op unless the
	// caller resolved a family profile and passed the tools actually offered this turn.
	const familyNames = recovery?.toolNames ? new Set(recovery.toolNames) : undefined;
	if (familyNames?.size && recovery?.profile?.grammars.length) {
		const recovered = universalRecoverToolCalls({
			text: cleaned,
			toolNames: familyNames,
			hasNativeToolCalls: false,
			families: recovery.profile.grammars,
			mode: recovery.profile.mode,
		});
		if (recovered.calls.length) return recovered.calls;
	}

	return [];
}

function looksLikeToolJson(text: string): boolean {
	return (
		/"tool_calls"\s*:/i.test(text) ||
		/"name"\s*:\s*"(write|shell|read|list|edit)"/i.test(text) ||
		looksLikeXmlToolMarkup(text)
	);
}

/** Empty / `{}` / tiny JSON that local models emit under forceJson instead of tools. */
function isTrivialAssistantContent(text: string): boolean {
	const t = (text || '').trim();
	if (!t) return true;
	if (/^\{[\s,]*\}$/.test(t)) return true;
	if (/^\[[\s,]*\]$/.test(t)) return true;
	if (/^null$/i.test(t)) return true;
	if (t.length <= 8 && !/"tool_calls"|write|shell|list|read/i.test(t)) return true;
	return false;
}

function describeMutation(name: string, args: Record<string, unknown>): string {
	switch (name) {
		case 'write':
			return `Write file ${String(args.path)}`;
		case 'edit':
			return `Edit ${String(args.path)}`;
		case 'apply_patch':
			return `Apply patch${args.path ? ` ${String(args.path)}` : ''}`;
		case 'dotnet':
			return `Run: ${dotnetCommandLine(args) || `dotnet ${String(args.action ?? '')}`}`;
		case 'delete':
			return `Delete ${String(args.path)}`;
		case 'rename':
			return `Rename ${String(args.oldPath)} → ${String(args.newPath)}`;
		case 'shell':
			return `Run shell: ${String(args.command)}`;
		case 'web_download':
			return `Download ${String(args.url)} to ${String(args.path)}`;
		default:
			return isSystemTool(name) ? describeSystemCall(name, args) : `Execute ${name}`;
	}
}

function summarizeArgs(name: string, args: Record<string, unknown>): Record<string, unknown> {
	if (name === 'write') {
		const content = String(args.content ?? '');
		return {
			path: args.path,
			contentPreview: content.length > 400 ? content.slice(0, 400) + '…' : content,
			bytes: content.length,
		};
	}
	if (name === 'edit') {
		const clip = (s: unknown) => {
			const t = String(s ?? '');
			return t.length > 300 ? `${t.slice(0, 300)}…[+${t.length - 300} chars]` : t;
		};
		return {
			path: args.path,
			old_string: clip(args.old_string),
			new_string: clip(args.new_string),
			...(args.replace_all ? { replace_all: true } : {}),
		};
	}
	if (name === 'apply_patch') {
		const patch = String(args.patch ?? args.patchText ?? '');
		return {
			path: args.path,
			patchPreview: patch.length > 400 ? `${patch.slice(0, 400)}…` : patch,
			bytes: patch.length,
		};
	}
	return args;
}

function shellCardDescription(name: string, args: Record<string, unknown>): string | undefined {
	if (name !== 'shell' && name !== 'dotnet') return undefined;
	const sentence = String(args.description ?? '')
		.replace(/\s+/g, ' ')
		.trim();
	return sentence || undefined;
}

/** Short label for the chat timeline (Cursor-like: "Shell npm test", not "shell ok"). */
/** Cursor-style live activity label (Reading…, Grepping…, Running…). */
function formatToolActivityLabel(name: string, args: Record<string, unknown>): string {
	const primary = String(
		args.path ??
			args.oldPath ??
			args.newPath ??
			args.command ??
			args.pattern ??
			args.query ??
			args.tool ??
			args.task ??
			args.id ??
			''
	)
		.replace(/\s+/g, ' ')
		.trim();
	const clipped = primary ? (primary.length > 64 ? primary.slice(0, 61) + '…' : primary) : '';
	switch (name) {
		case 'read':
		case 'open':
			return clipped ? `Reading ${clipped}` : 'Reading…';
		case 'list':
			return clipped ? `Listing ${clipped}` : 'Listing…';
		case 'search':
			return clipped ? `Grepping ${clipped}` : 'Grepping…';
		case 'search_history':
			return clipped ? `Searching chats ${clipped}` : 'Searching chats…';
		case 'retrieve':
			return clipped ? `Searching ${clipped}` : 'Searching…';
		case 'write':
			return clipped ? `Writing ${clipped}` : 'Writing…';
		case 'edit':
			return clipped ? `Editing ${clipped}` : 'Editing…';
		case 'delete':
			return clipped ? `Deleting ${clipped}` : 'Deleting…';
		case 'rename':
			return clipped ? `Renaming ${clipped}` : 'Renaming…';
		case 'shell':
		case 'dotnet': {
			const sentence = String(args.description ?? '')
				.replace(/\s+/g, ' ')
				.trim();
			return sentence || 'Running command';
		}
		case 'todo_write':
			return 'Planning…';
		case 'submit_and_exit':
			return 'Submitting…';
		case 'update_status':
			return 'Updating status…';
		case 'symbols':
		case 'definition':
		case 'references':
		case 'outline':
			return clipped ? `Inspecting ${clipped}` : 'Inspecting…';
		default: {
			const title = name
				.replace(/_/g, ' ')
				.replace(/\b\w/g, c => c.toUpperCase())
				.replace(/^Mcp /, 'MCP ');
			return clipped ? `${title} ${clipped}` : `${title}…`;
		}
	}
}

/**
 * Detail shown under a timeline row — keep the useful error, drop sandbox chrome and lesson footers
 * (lessons stay in the tool result the model sees).
 */
function cleanToolDetailForUi(output: string): string {
	let text = (output || '').trim();
	if (!text) return '';
	text = text.replace(/\n*\(lesson —[\s\S]*$/i, '').trim();
	const lines = text.split(/\r?\n/).filter(line => {
		const t = line.trim();
		if (!t) return false;
		if (/^cwd:\s/i.test(t)) return false;
		if (/^sandbox:\s/i.test(t)) return false;
		if (/^exit\s+\d+\s*$/i.test(t)) return false;
		if (/^\(no output\)$/i.test(t)) return false;
		if (/^\(failed — cwd:/i.test(t)) return false;
		if (/^\[Aborted/i.test(t) || /^\[Timeout\]/i.test(t)) return true;
		return true;
	});
	const body = lines.join('\n').trim();
	const exit = /^exit\s+(\d+)/im.exec(output);
	if (exit && Number(exit[1]) !== 0) {
		const err = body || '(no output)';
		return `exit ${exit[1]}\n${err}`.slice(0, 400);
	}
	return body.slice(0, 400);
}

/** Shell exit≠0 must not be cached as success / treated as OK progress. */
function isToolSuccess(name: string, output: string): boolean {
	if (/^(Error:|FAILED:|Not run:|NotRun:)/i.test(output.trim()) || /^FILE_NOT_FOUND:/i.test(output.trim())) {
		return false;
	}
	// Text rules for patch tools only — shell/search may mention "hunk" in docs.
	if (name === 'edit' || name === 'write' || name === 'apply_patch') {
		if (/old_string was not found/i.test(output) || /hunk \d+:|apply_patch:/i.test(output)) {
			return false;
		}
	}
	if (name.startsWith('git_') && /Git is unavailable|Git tool failed/i.test(output)) {
		return false;
	}
	if (name === 'shell' || name === 'dotnet') {
		const m = /^exit\s+(\d+)/m.exec(output);
		if (m && Number(m[1]) !== 0) {
			return false;
		}
		if (/Shell failed with empty stdout/i.test(output)) {
			return false;
		}
	}
	return true;
}

/** Enrich failed shell results so the model can decide without guessing. */
function enrichShellFailure(command: string, output: string, workspaceRoot?: string): string {
	const cwd = workspaceRoot || '(workspace root unknown)';
	let body = (output || '').trim();
	if (body.length > 0 && !/exit\s*code/i.test(body) && !/^exit\s+\d+/m.test(body)) {
		body = [body, '', `(failed — cwd: ${cwd}; command: ${command})`].join('\n');
	} else if (!body.length) {
		body = [
			`Shell failed with empty stdout/stderr.`,
			`cwd: ${cwd}`,
			`command: ${command}`,
			'(empty output usually means the program was not found or was killed)',
		].join('\n');
	}
	if (commandNotFound(body)) {
		return appendKindLine(body, 'command_not_found');
	}
	if (/\[Timeout\]/i.test(body) || /^exit\s+124\b/m.test(body)) {
		return appendKindLine(body, 'timeout');
	}
	return body;
}

function defaultBase(provider: string): string {
	if (provider === 'ollama') return 'http://localhost:11434/v1';
	if (provider === 'lmstudio') return 'http://localhost:1234/v1';
	if (provider === 'vllm') return 'http://localhost:8000/v1';
	return 'https://api.openai.com/v1';
}

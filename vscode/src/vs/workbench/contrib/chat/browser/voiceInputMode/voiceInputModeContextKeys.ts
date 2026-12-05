/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ContextKeyExpr, ContextKeyExpression } from '../../../../../platform/contextkey/common/contextkey.js';
import { ChatContextKeys } from '../../common/actions/chatContextKeys.js';

/** Voice Mode is on when chat is enabled and `agents.voice.enabled` is true. */
export const VoiceModeEnabled = ContextKeyExpr.and(
	ChatContextKeys.enabled,
	ContextKeyExpr.equals('config.agents.voice.enabled', true),
)!;

const VoiceModeButtonShown = ContextKeyExpr.notEquals('config.agents.voice.showButton', false);
/** Mirrors `ChatSpeechToTextConfigured` (built-in on-device dictation available). */
const DictationConfigured = ContextKeyExpr.and(ChatContextKeys.enabled, ContextKeyExpr.has(ChatContextKeys.speechToTextConfigured.key))!;
const DictationButtonShown = ContextKeyExpr.notEquals('config.dictation.showButton', false);
const VisibleVoiceMode = ContextKeyExpr.and(VoiceModeEnabled, VoiceModeButtonShown)!;
const VisibleDictation = ContextKeyExpr.and(DictationConfigured, DictationButtonShown)!;

/**
 * When the segmented voice/dictation pill should render. The pill only earns its
 * place when both dictation and Voice Mode are available; otherwise the single
 * standalone control for the lone available mode is clearer.
 */
export const SegmentedVoiceInputModePillActive: ContextKeyExpression = ContextKeyExpr.and(
	VisibleVoiceMode,
	VisibleDictation,
)!;

/** Standalone voice/dictation controls show when the pill does not apply. */
export const SegmentedVoiceInputModePillInactive: ContextKeyExpression = SegmentedVoiceInputModePillActive.negate();

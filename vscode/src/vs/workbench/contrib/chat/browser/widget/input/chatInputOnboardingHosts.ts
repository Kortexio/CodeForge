/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { DisposableStore, IDisposable } from '../../../../../../base/common/lifecycle.js';
import { IDictationOnboardingService } from '../../speechToText/dictationOnboarding.js';
import { ChatInputNoticeHost, ChatInputNoticeLane } from './chatInputNoticeHost.js';

/**
 * Docks the dictation introduction above one chat input. It claims the
 * onboarding lane directly, so the host arbitrates it against a notification:
 * the newest claim leads, and the other comes back when the newer one goes away.
 *
 * Kept out of `chatInputNoticeHost` so the arbitration primitive stays unaware of
 * the feature using the space it hands out.
 *
 * `voiceModeOnboardingService` is accepted so existing callers keep compiling
 * after Copilot Voice onboarding was removed. It is not registered.
 */
export function registerChatInputOnboardingHosts(
	host: ChatInputNoticeHost,
	containers: { readonly voice?: HTMLElement; readonly dictation: HTMLElement },
	focusRoot: HTMLElement,
	focusInput: () => void,
	_voiceModeOnboardingService: unknown,
	dictationOnboardingService: IDictationOnboardingService,
): IDisposable {
	const claimNotice = (options: Parameters<ChatInputNoticeHost['occupy']>[1]) => host.occupy(ChatInputNoticeLane.Onboarding, options);

	const store = new DisposableStore();
	store.add(dictationOnboardingService.registerHost({
		container: containers.dictation,
		focusRoot,
		focus: focusInput,
		claimNotice,
	}));
	return store;
}

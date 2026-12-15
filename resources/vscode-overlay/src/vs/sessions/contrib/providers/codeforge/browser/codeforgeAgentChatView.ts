/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Kortexio. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, clearNode, getWindow, size } from '../../../../../base/browser/dom.js';
import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Emitter } from '../../../../../base/common/event.js';
import { DisposableStore, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ExtensionIdentifier } from '../../../../../platform/extensions/common/extensions.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IExtensionService } from '../../../../../workbench/services/extensions/common/extensions.js';
import {
	IOverlayWebview,
	IWebviewService,
	WebviewContentPurpose,
} from '../../../../../workbench/contrib/webview/browser/webview.js';
import {
	IWebviewViewService,
	WebviewView,
} from '../../../../../workbench/contrib/webviewView/browser/webviewViewService.js';
import { AbstractChatView, ChatViewKind } from '../../../../browser/parts/chatView.js';
import { IChat, ISession } from '../../../../services/sessions/common/session.js';

/** Same view id the CodeForge extension registers for the Agent sidebar. */
export const CODEFORGE_CHAT_VIEW_ID = 'codeforge.chat';
const CODEFORGE_EXTENSION_ID = new ExtensionIdentifier('kortexio.codeforge');

/**
 * Agents Window leaf that hosts the existing CodeForge Agent webview
 * (`codeforge.chat`) instead of the native NewChatWidget / ChatWidget.
 * The extension is unchanged; this only resolves that view type into the sessions grid.
 *
 * {@link kind} mirrors the native leaf so sessionView / chatGroupView reuse logic
 * still swaps correctly (newSession → newChatInSession → chat).
 */
export class CodeForgeAgentChatView extends AbstractChatView {

	static readonly TYPE = 'sessions.codeforgeAgent';

	override readonly kind: ChatViewKind;

	private readonly _container: HTMLElement;
	private readonly _status: HTMLElement;
	private readonly _webview = this._register(new MutableDisposable<IOverlayWebview>());
	private readonly _webviewDisposables = this._register(new DisposableStore());
	private readonly _onDispose = this._register(new Emitter<void>());
	private readonly _onDidChangeVisibility = this._register(new Emitter<boolean>());
	private _activated = false;
	private _visible = true;
	private _setTitle: string | undefined;
	private _description: string | undefined;

	constructor(
		kind: ChatViewKind,
		@IWebviewService private readonly webviewService: IWebviewService,
		@IWebviewViewService private readonly webviewViewService: IWebviewViewService,
		@IExtensionService private readonly extensionService: IExtensionService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		this.kind = kind;
		this.element.classList.add('chat-view-codeforge-agent');
		this.element.style.width = '100%';
		this.element.style.height = '100%';
		this.element.style.position = 'relative';

		this._container = $('.codeforge-agent-chat-host');
		this._container.style.width = '100%';
		this._container.style.height = '100%';
		this._container.style.position = 'relative';
		this._container.style.minHeight = '200px';
		this._container.tabIndex = 0;
		this._container.setAttribute('role', 'document');
		this.element.appendChild(this._container);

		this._status = $('.codeforge-agent-chat-status');
		this._status.style.position = 'absolute';
		this._status.style.inset = '0';
		this._status.style.display = 'flex';
		this._status.style.alignItems = 'center';
		this._status.style.justifyContent = 'center';
		this._status.style.padding = '24px';
		this._status.style.textAlign = 'center';
		this._status.style.color = 'var(--vscode-descriptionForeground)';
		this._status.style.zIndex = '1';
		this._status.textContent = 'Loading CodeForge Agent…';
		this._container.appendChild(this._status);

		this._register(addDisposableListener(this._container, 'focus', e => {
			if (e.target === this._container) {
				this._webview.value?.focus();
			}
		}));

		this.activate();
	}

	override setChat(_chat: IChat, _historyKey?: string, _session?: ISession): void {
		// Session list still opens a chat resource; the Agent webview owns transcript + composer.
		this.activate();
		this._onDidChangeVisibility.fire(this._visible);
	}

	override focus(): void {
		this._webview.value?.focus();
		this._container.focus();
	}

	override setVisible(visible: boolean): void {
		this._visible = visible;
		this._onDidChangeVisibility.fire(visible);
		if (visible) {
			this.activate();
			this._webview.value?.claim(this, getWindow(this.element), undefined);
			this.layoutWebview();
		} else {
			this._webview.value?.release(this);
		}
	}

	override setActive(_active: boolean): void {
		// no-op — Agent webview does not use native chat activation chrome
	}

	protected override doLayout(width: number, height: number, _top: number, _left: number): void {
		size(this._container, width, height);
		this.layoutWebview();
	}

	override toJSON(): object {
		return { type: CodeForgeAgentChatView.TYPE };
	}

	private setStatus(text: string | undefined): void {
		if (!text) {
			this._status.style.display = 'none';
			clearNode(this._status);
			return;
		}
		this._status.style.display = 'flex';
		this._status.textContent = text;
	}

	private activate(): void {
		if (this._activated) {
			return;
		}
		this._activated = true;
		this.setStatus('Loading CodeForge Agent…');

		const webview = this.webviewService.createWebviewOverlay({
			providedViewType: CODEFORGE_CHAT_VIEW_ID,
			title: 'Agent',
			options: { purpose: WebviewContentPurpose.WebviewView },
			contentOptions: {
				allowScripts: true,
			},
			extension: { id: CODEFORGE_EXTENSION_ID },
		});
		this._webview.value = webview;
		if (this._visible) {
			webview.claim(this, getWindow(this.element), undefined);
		}
		this.layoutWebview();

		this._webviewDisposables.add(toDisposable(() => {
			this._webview.value?.release(this);
		}));

		const source = this._webviewDisposables.add(new CancellationTokenSource());
		this._webviewDisposables.add(toDisposable(() => source.cancel()));

		// Do not use ProgressService with location `codeforge.chat` — that id is only a
		// valid progress location while the sidebar ViewPane owns it; here it throws
		// "Bad progress location" and aborts before resolve (blank Agents leaf).
		void (async () => {
			try {
				this.logService.info(`[CodeForgeAgentChatView] activating onView:${CODEFORGE_CHAT_VIEW_ID} kind=${this.kind}`);
				await this.extensionService.whenInstalledExtensionsRegistered();
				await this.extensionService.activateByEvent(`onView:${CODEFORGE_CHAT_VIEW_ID}`);
				if (source.token.isCancellationRequested) {
					return;
				}

				const self = this;
				const webviewView: WebviewView = {
					webview,
					onDidChangeVisibility: this._onDidChangeVisibility.event,
					onDispose: this._onDispose.event,

					get title(): string | undefined { return self._setTitle; },
					set title(value: string | undefined) { self._setTitle = value; },

					get description(): string | undefined { return self._description; },
					set description(value: string | undefined) { self._description = value; },

					get badge() { return undefined; },
					set badge(_badge) { /* Agents leaf has no view badge chrome */ },

					dispose: () => {
						self._activated = false;
						self._webview.clear();
						self._webviewDisposables.clear();
					},

					show: (preserveFocus) => {
						if (!preserveFocus) {
							self.focus();
						}
					},
				};

				await this.webviewViewService.resolve(CODEFORGE_CHAT_VIEW_ID, webviewView, source.token);
				if (source.token.isCancellationRequested) {
					return;
				}

				this.setStatus(undefined);
				if (this._visible) {
					webview.claim(this, getWindow(this.element), undefined);
					this.layoutWebview();
					// Overlay layout often needs a second pass after the host is in the grid.
					getWindow(this.element).requestAnimationFrame(() => this.layoutWebview());
				}
				this._onDidChangeVisibility.fire(this._visible);
				this.logService.info('[CodeForgeAgentChatView] codeforge.chat resolved');
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				this.logService.error(`[CodeForgeAgentChatView] failed to host codeforge.chat: ${message}`);
				this.setStatus(`CodeForge Agent failed to load.\n${message}`);
				this._activated = false;
			}
		})();
	}

	private layoutWebview(): void {
		const webview = this._webview.value;
		if (!webview || !this._container.isConnected) {
			return;
		}
		webview.setAnchorElement(this._container, this.element);
	}

	override dispose(): void {
		this._onDispose.fire();
		super.dispose();
	}
}

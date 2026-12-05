/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/aiCustomizationManagement.css';
import * as DOM from '../../../../../base/browser/dom.js';
import { IMouseEvent } from '../../../../../base/browser/mouseEvent.js';
import { Disposable, DisposableStore, isDisposable, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { Emitter } from '../../../../../base/common/event.js';
import { localize } from '../../../../../nls.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IListRenderer, IListVirtualDelegate } from '../../../../../base/browser/ui/list/list.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { Switch } from '../../../../../base/browser/ui/toggle/switch.js';
import { defaultButtonStyles, defaultInputBoxStyles, getButtonStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { mcpAccessConfig, McpAccessValue } from '../../../../../platform/mcp/common/mcpManagement.js';
import { IMcpGalleryManifestService } from '../../../../../platform/mcp/common/mcpGalleryManifest.js';
import { IMcpWorkbenchService, IWorkbenchMcpServer, McpConnectionState, McpServerDefinition, McpServerInstallState, IMcpService, IMcpServer, McpServerTransportType } from '../../../../contrib/mcp/common/mcpTypes.js';
import { IMcpRegistry } from '../../../mcp/common/mcpRegistryTypes.js';
import { MCP_PLUGIN_COLLECTION_ID_PREFIX } from '../../../mcp/common/discovery/pluginMcpDiscovery.js';
import { ExtensionIdentifier } from '../../../../../platform/extensions/common/extensions.js';
import { ContributionEnablementState, isContributionDisabled, isContributionEnabled } from '../../common/enablement.js';
import { McpCommandIds } from '../../../../contrib/mcp/common/mcpCommandIds.js';
import { autorun, derived, IObservable } from '../../../../../base/common/observable.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { URI } from '../../../../../base/common/uri.js';
import { InputBox, MessageType } from '../../../../../base/browser/ui/inputbox/inputBox.js';
import { IContextMenuService, IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Delayer } from '../../../../../base/common/async.js';
import { Action, IAction, Separator } from '../../../../../base/common/actions.js';
import { getContextMenuActions } from '../../../../contrib/mcp/browser/mcpServerActions.js';
import { LocalMcpServerScope } from '../../../../services/mcp/common/mcpWorkbenchManagementService.js';
import { IAgentPluginService } from '../../common/plugins/agentPluginService.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { mcpServerIcon } from './aiCustomizationIcons.js';
import { formatDisplayName, truncateToFirstLine } from './aiCustomizationListWidget.js';
import { getDefaultHoverDelegate } from '../../../../../base/browser/ui/hover/hoverDelegateFactory.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { IAICustomizationWorkspaceService } from '../../common/aiCustomizationWorkspaceService.js';
import { AgentPluginItemKind, IAgentPluginItem } from '../agentPluginEditor/agentPluginItems.js';
import { getCustomizationDisabledLabel, ICustomizationHarnessService } from '../../common/customizationHarnessService.js';
import { type CustomizationDisabledReason } from '../../../../../platform/agentHost/common/customizationEnablement.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { getErrorMessage } from '../../../../../base/common/errors.js';
import { status } from '../../../../../base/browser/ui/aria/aria.js';
import { IMcpServerConfiguration, McpServerType } from '../../../../../platform/mcp/common/mcpPlatformTypes.js';
import { createWorkbenchMcpServerDetailInput, IMcpServerDetailInput } from './embeddedMcpServerDetail.js';
import { createCustomizationCardPrimaryAction, CustomizationCardListController, layoutVirtualizedSectionList, layoutVirtualizedSections, renderVirtualizedSectionLoadingPlaceholder, setVirtualizedRowActionsTabbable, setupCollapsibleSection } from './customizationCardList.js';
import { DomScrollableElement } from '../../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { ScrollbarVisibility } from '../../../../../base/common/scrollable.js';
import { WorkbenchList } from '../../../../../platform/list/browser/listService.js';

const $ = DOM.$;

const PLUGIN_COLLECTION_PREFIX = MCP_PLUGIN_COLLECTION_ID_PREFIX;
const MCP_SECTION_ITEM_HEIGHT = 66;

const COPILOT_EXTENSION_IDS = ['github.copilot', 'github.copilot-chat'];

function isCopilotExtension(id: ExtensionIdentifier): boolean {
	return COPILOT_EXTENSION_IDS.some(copilotId => ExtensionIdentifier.equals(id, copilotId));
}

function getPluginUriFromCollectionId(collectionId: string | undefined): string | undefined {
	return collectionId?.startsWith(PLUGIN_COLLECTION_PREFIX) ? collectionId.slice(PLUGIN_COLLECTION_PREFIX.length) : undefined;
}

/**
 * Represents an individual MCP server item in the list.
 */
interface IMcpServerItemEntry {
	readonly type: 'server-item';
	readonly server: IWorkbenchMcpServer;
	readonly localServer?: IMcpServer;
	/**
	 * Whether this entry originates from a marketplace browse result. Marketplace rows always use
	 * the gallery row presentation (with an Install/Installed button), even when the server is
	 * already installed, so installed and not-installed results look consistent.
	 */
	readonly marketplace?: boolean;
}

/**
 * Represents a built-in MCP server provided by an extension or plugin.
 */
interface IMcpBuiltinItemEntry {
	readonly type: 'builtin-item';
	readonly id: string;
	readonly label: string;
	readonly description: string;
	readonly collectionId?: string;
	readonly localServer?: IMcpServer;
}

export function isMcpServerCollectionVisible(collectionId: string, hiddenCollectionIds: readonly string[] | undefined): boolean {
	return !hiddenCollectionIds?.includes(collectionId);
}

type IMcpInstalledEntry = IMcpServerItemEntry | IMcpBuiltinItemEntry;

interface IMcpMarketplaceEntry {
	readonly type: 'marketplace-item';
	readonly server: IWorkbenchMcpServer;
}

type IMcpSectionEntry = IMcpInstalledEntry | IMcpMarketplaceEntry;

interface IMcpSectionList {
	readonly list: WorkbenchList<IMcpSectionEntry>;
	readonly entries: readonly IMcpSectionEntry[];
	readonly container: HTMLElement;
	readonly key: string;
}

class McpSectionDelegate implements IListVirtualDelegate<IMcpSectionEntry> {
	getHeight(): number {
		return MCP_SECTION_ITEM_HEIGHT;
	}

	getTemplateId(element: IMcpSectionEntry): string {
		return element.type === 'marketplace-item' ? 'mcpMarketplaceItem' : 'mcpServerItem';
	}
}

interface IMcpInstalledPresentation {
	readonly entry: IMcpInstalledEntry;
}

export type McpStatusKind = McpConnectionState.Kind | 'disabled';

export function getToggledMcpEnablementState(state: ContributionEnablementState): ContributionEnablementState {
	switch (state) {
		case ContributionEnablementState.EnabledWorkspace:
			return ContributionEnablementState.DisabledWorkspace;
		case ContributionEnablementState.DisabledWorkspace:
			return ContributionEnablementState.EnabledWorkspace;
		case ContributionEnablementState.EnabledProfile:
			return ContributionEnablementState.DisabledProfile;
		case ContributionEnablementState.DisabledProfile:
			return ContributionEnablementState.EnabledProfile;
	}
}

interface IMcpServerItemTemplateData {
	readonly container: HTMLElement;
	readonly typeIcon: HTMLElement;
	readonly name: HTMLElement;
	readonly statusBadge: HTMLElement;
	readonly description: HTMLElement;
	readonly actions: HTMLElement;
	readonly elementDisposables: DisposableStore;
	readonly actionDisposables: DisposableStore;
	/** Which row the actions currently belong to, so a recycled template cannot reuse another row's. */
	renderedRowKey?: string;
	/** What the actions currently show, so an unchanged status does not rebuild them. */
	renderedStatusSignature?: string;
	currentIndex: number;
}

/**
 * Renderer for local MCP server list items.
 */
/**
 * Renderer for local MCP server list items.
 *
 * Exported for testing: the guard that keeps a row's actions alive across no-op updates is only
 * observable by driving the renderer itself.
 */
export class McpServerItemRenderer implements IListRenderer<IMcpServerItemEntry | IMcpBuiltinItemEntry, IMcpServerItemTemplateData> {
	readonly templateId = 'mcpServerItem';
	private readonly _templates = new Set<IMcpServerItemTemplateData>();
	private _focusedIndex = -1;

	constructor(
		private readonly _afterShowOutput: () => Promise<void>,
		private readonly _renderManagementActions: (element: IMcpInstalledEntry, actions: HTMLElement, disposables: DisposableStore, updateTabbability: () => void) => void,
		@IAICustomizationWorkspaceService private readonly workspaceService: IAICustomizationWorkspaceService,
		@IAgentPluginService private readonly agentPluginService: IAgentPluginService,
		@IHoverService private readonly hoverService: IHoverService,
	) { }

	renderTemplate(container: HTMLElement): IMcpServerItemTemplateData {
		container.classList.add('mcp-server-item');

		const typeIcon = DOM.append(container, $('.mcp-server-icon'));
		typeIcon.classList.add(...ThemeIcon.asClassNameArray(mcpServerIcon));

		const details = DOM.append(container, $('.mcp-server-details'));
		const nameRow = DOM.append(details, $('.mcp-server-name-row'));
		const name = DOM.append(nameRow, $('.mcp-server-name'));
		const statusBadge = DOM.append(nameRow, $('.plugin-list-item-status.mcp-runtime-status-badge'));
		statusBadge.setAttribute('aria-hidden', 'true');

		const description = DOM.append(details, $('.mcp-server-description'));

		const actions = DOM.append(container, $('.mcp-server-actions'));

		const template = {
			container,
			typeIcon,
			name,
			statusBadge,
			description,
			actions,
			elementDisposables: new DisposableStore(),
			actionDisposables: new DisposableStore(),
			currentIndex: -1,
		};
		this._templates.add(template);
		return template;
	}

	renderElement(element: IMcpServerItemEntry | IMcpBuiltinItemEntry, index: number, templateData: IMcpServerItemTemplateData): void {
		templateData.currentIndex = index;
		// Tearing down the actions is what makes a click land on a node that is about to be
		// replaced, so only do it when this template starts showing a different row. Whether the
		// same row's actions need rebuilding is decided by `updateStatus` from its own signature.
		const rowKey = getMcpRowKey(element);
		if (templateData.renderedRowKey !== rowKey) {
			templateData.renderedRowKey = rowKey;
			templateData.renderedStatusSignature = undefined;
			templateData.actionDisposables.clear();
			DOM.clearNode(templateData.actions);
		}
		// Always re-created: these capture `element`, which is a fresh object on every refresh.
		templateData.elementDisposables.clear();

		if (element.type === 'builtin-item') {
			templateData.container.classList.add('builtin');
			templateData.container.classList.toggle('has-detail', false);
			templateData.name.textContent = formatDisplayName(element.label);
			if (element.description) {
				templateData.description.textContent = truncateToFirstLine(element.description);
				templateData.description.style.display = '';
			} else {
				templateData.description.textContent = '';
				templateData.description.style.display = 'none';
			}
			this.updateKnownServerStatus(templateData, element);

			// Add hover with plugin provenance for plugin-sourced builtin items
			const pluginUriStr = getPluginUriFromCollectionId(element.collectionId);
			if (pluginUriStr) {
				templateData.elementDisposables.add(this.hoverService.setupDelayedHover(templateData.container, () => {
					const plugin = this.agentPluginService.plugins.get().find(p => p.uri.toString() === pluginUriStr);
					if (plugin) {
						return {
							content: `${element.label}\n${localize('fromPlugin', "Plugin: {0}", plugin.label)}`,
							appearance: { compact: true, skipFadeInAnimation: true },
						};
					}
					return { content: element.label, appearance: { compact: true, skipFadeInAnimation: true } };
				}));
			}
			return;
		}

		templateData.container.classList.remove('builtin');
		templateData.name.textContent = formatDisplayName(element.server.label);
		const description = element.server.description?.trim();
		// Marketplace (gallery) entries are always clickable so users can install/inspect them,
		// even when no description is returned by the gallery. Installed rows only opt-in to the
		// detail view when there is something extra to show.
		const isGallery = !element.server.local;
		const hasDetail = !!description || isGallery;
		templateData.container.classList.toggle('has-detail', hasDetail);
		if (description) {
			templateData.description.textContent = truncateToFirstLine(description);
			templateData.description.style.display = '';
		} else {
			templateData.description.textContent = '';
			templateData.description.style.display = 'none';
		}

		if (this.workspaceService.isSessionsWindow) {
			this.updateKnownServerStatus(templateData, element);
		} else {
			templateData.elementDisposables.add(autorun(reader => {
				const disabled = element.localServer ? isContributionDisabled(element.localServer.enablement.read(reader)) : false;
				const connectionState = element.localServer?.connectionState.read(reader);
				templateData.container.classList.toggle('disabled', disabled);
				this.updateStatus(templateData, element, disabled ? 'disabled' : connectionState?.state);
			}));
		}
	}

	private updateKnownServerStatus(templateData: IMcpServerItemTemplateData, element: IMcpServerItemEntry | IMcpBuiltinItemEntry): void {
		templateData.elementDisposables.add(autorun(reader => {
			const localDisabled = element.localServer ? isContributionDisabled(element.localServer.enablement.read(reader)) : false;
			templateData.container.classList.toggle('disabled', localDisabled);
			this.updateStatus(templateData, element, localDisabled ? 'disabled' : undefined);
		}));
	}

	private updateStatus(templateData: IMcpServerItemTemplateData, element: IMcpServerItemEntry | IMcpBuiltinItemEntry, state: McpStatusKind | undefined, disabledReason?: CustomizationDisabledReason): void {
		const presentation = getMcpStatusPresentation(state, disabledReason);
		templateData.statusBadge.className = 'plugin-list-item-status mcp-runtime-status-badge';
		if (presentation) {
			templateData.statusBadge.textContent = presentation.label;
			templateData.statusBadge.classList.add(presentation.className);
			templateData.statusBadge.style.display = '';
		} else {
			templateData.statusBadge.textContent = '';
			templateData.statusBadge.style.display = 'none';
		}
		const label = getMcpEntryLabel(element);
		const localServer = element.localServer;

		// This runs from an autorun over the server's connection state, and an erroring server
		// re-runs it about twice a second with byte-identical content. Rebuilding regardless meant
		// a node replaced between mousedown and mouseup never saw the click, so `Show Output` did
		// nothing on precisely the rows that needed it.
		const signature = getMcpStatusRenderSignature({
			rowKey: getMcpRowKey(element),
			label,
			state,
			statusLabel: presentation?.label,
			statusClassName: presentation?.className,
			statusIconId: presentation?.icon?.id,
			localServerId: localServer?.definition.id,
		});
		if (templateData.renderedStatusSignature === signature) {
			return;
		}
		templateData.renderedStatusSignature = signature;

		templateData.actionDisposables.clear();
		DOM.clearNode(templateData.actions);

		if (!presentation) {
			this._renderManagementActions(element, templateData.actions, templateData.actionDisposables, () => this.updateActionsTabbability(templateData));
			this.updateActionsTabbability(templateData);
			return;
		}

		if (!presentation.icon) {
			this._renderManagementActions(element, templateData.actions, templateData.actionDisposables, () => this.updateActionsTabbability(templateData));
			this.updateActionsTabbability(templateData);
			return;
		}

		const showOutput = state === McpConnectionState.Kind.Error
			? getMcpServerOutputHandler(localServer, this._afterShowOutput)
			: undefined;
		if (showOutput) {
			const showOutputLabel = localize('showMcpServerOutput', "Show output for {0}", label);
			const statusButton = templateData.actionDisposables.add(new Button(templateData.actions, {
				title: showOutputLabel,
				ariaLabel: showOutputLabel,
			}));
			statusButton.icon = presentation.icon;
			statusButton.element.classList.add('mcp-server-status', 'mcp-server-status-action', presentation.className);
			registerMcpInlineButtonAction(templateData.actionDisposables, statusButton, showOutput);
		} else {
			const statusElement = DOM.append(templateData.actions, $('.mcp-server-status'));
			statusElement.classList.add(presentation.className, ...ThemeIcon.asClassNameArray(presentation.icon));
			statusElement.setAttribute('aria-hidden', 'true');
			templateData.actionDisposables.add(this.hoverService.setupManagedHover(getDefaultHoverDelegate('element'), statusElement, presentation.label));
		}
		this._renderManagementActions(element, templateData.actions, templateData.actionDisposables, () => this.updateActionsTabbability(templateData));
		this.updateActionsTabbability(templateData);
	}

	setFocusedIndex(index: number): void {
		this._focusedIndex = index;
		for (const template of this._templates) {
			this.updateActionsTabbability(template);
		}
	}

	private updateActionsTabbability(templateData: IMcpServerItemTemplateData): void {
		setVirtualizedRowActionsTabbable(templateData.actions, templateData.currentIndex === this._focusedIndex);
	}

	disposeTemplate(templateData: IMcpServerItemTemplateData): void {
		this._templates.delete(templateData);
		templateData.elementDisposables.dispose();
		templateData.actionDisposables.dispose();
	}
}

interface IMcpMarketplaceItemTemplateData {
	readonly container: HTMLElement;
	readonly name: HTMLElement;
	readonly description: HTMLElement;
	readonly installButton: Button;
	readonly elementDisposables: DisposableStore;
	readonly templateDisposables: DisposableStore;
	currentIndex: number;
}

class McpMarketplaceItemRenderer implements IListRenderer<IMcpMarketplaceEntry, IMcpMarketplaceItemTemplateData> {
	readonly templateId = 'mcpMarketplaceItem';
	private readonly _templates = new Set<IMcpMarketplaceItemTemplateData>();
	private _focusedIndex = -1;

	constructor(
		private readonly _install: (server: IWorkbenchMcpServer, button: Button) => Promise<void>,
	) { }

	renderTemplate(container: HTMLElement): IMcpMarketplaceItemTemplateData {
		container.classList.add('plugin-list-item', 'plugin-marketplace-home-row');
		const details = DOM.append(container, $('.plugin-list-item-details'));
		const name = DOM.append(DOM.append(details, $('.plugin-list-item-name-row')), $('.plugin-list-item-name'));
		const description = DOM.append(details, $('.plugin-list-item-description'));
		const actionContainer = DOM.append(container, $('.plugin-list-item-action'));
		const installButton = new Button(actionContainer, defaultButtonStyles);
		installButton.element.classList.add('plugin-list-item-install-button');
		const templateDisposables = new DisposableStore();
		templateDisposables.add(installButton);
		templateDisposables.add(DOM.addDisposableGenericMouseDownListener(installButton.element, event => DOM.EventHelper.stop(event, true)));
		const template = { container, name, description, installButton, elementDisposables: new DisposableStore(), templateDisposables, currentIndex: -1 };
		this._templates.add(template);
		return template;
	}

	renderElement(element: IMcpMarketplaceEntry, index: number, templateData: IMcpMarketplaceItemTemplateData): void {
		templateData.elementDisposables.clear();
		templateData.currentIndex = index;
		templateData.name.textContent = element.server.label;
		templateData.description.textContent = truncateToFirstLine(element.server.description || localize('mcpNoDescription', "No description provided."));
		templateData.installButton.label = localize('install', "Install");
		templateData.installButton.enabled = true;
		templateData.installButton.element.tabIndex = index === this._focusedIndex ? 0 : -1;
		templateData.elementDisposables.add(templateData.installButton.onDidClick(event => {
			DOM.EventHelper.stop(event, true);
			void this._install(element.server, templateData.installButton);
		}));
	}

	setFocusedIndex(index: number): void {
		this._focusedIndex = index;
		for (const template of this._templates) {
			template.installButton.element.tabIndex = template.currentIndex === index ? 0 : -1;
		}
	}

	disposeElement(_element: IMcpMarketplaceEntry, _index: number, templateData: IMcpMarketplaceItemTemplateData): void {
		templateData.elementDisposables.clear();
	}

	disposeTemplate(templateData: IMcpMarketplaceItemTemplateData): void {
		this._templates.delete(templateData);
		templateData.elementDisposables.dispose();
		templateData.templateDisposables.dispose();
	}
}

/** Registers an inline MCP button without allowing its pointer or click events to open the containing list row. */
export function registerMcpInlineButtonAction(store: Pick<DisposableStore, 'add'>, button: Button, action: () => void | Promise<void>): void {
	store.add(DOM.addDisposableGenericMouseDownListener(button.element, event => DOM.EventHelper.stop(event, true)));
	store.add(button.onDidClick(event => {
		DOM.EventHelper.stop(event, true);
		void action();
	}));
}

/** Resolves the output action for a local MCP server. */
export function getMcpServerOutputHandler(localServer: Pick<IMcpServer, 'showOutput'> | undefined, closeCustomizationEditor?: () => Promise<void>): (() => Promise<void>) | undefined {
	if (!localServer) {
		return undefined;
	}
	return async () => {
		await closeCustomizationEditor?.();
		await localServer.showOutput();
	};
}

export interface IMcpStatusPresentation {
	readonly label: string;
	readonly className: string;
	readonly icon?: ThemeIcon;
}

export function getMcpStatusPresentation(state: McpStatusKind | undefined, disabledReason?: CustomizationDisabledReason): IMcpStatusPresentation | undefined {
	if (state === undefined) {
		return undefined;
	}
	if (state === 'disabled') {
		return { label: getCustomizationDisabledLabel(disabledReason), className: 'disabled', icon: Codicon.circleSlash };
	}
	switch (state) {
		case McpConnectionState.Kind.Running:
			return { label: localize('running', "Running"), className: 'running', icon: Codicon.check };
		case McpConnectionState.Kind.Starting:
			return { label: localize('starting', "Starting"), className: 'starting', icon: ThemeIcon.modify(Codicon.loading, 'spin') };
		case McpConnectionState.Kind.Error:
			return { label: localize('error', "Error"), className: 'error', icon: Codicon.error };
		case McpConnectionState.Kind.Stopped:
		default:
			return { label: localize('stopped', "Stopped"), className: 'stopped' };
	}
}

/**
 * Which row a template is currently showing. List entries are recreated on every refresh, so
 * object identity says nothing about whether this is still the same server in the same place.
 */
function getMcpRowKey(entry: IMcpInstalledEntry): string {
	switch (entry.type) {
		case 'server-item':
			return `server:${entry.server.id}:${entry.marketplace ? 1 : 0}`;
		case 'builtin-item':
			return `builtin:${entry.id}`;
	}
}

/** Everything the status actions of a row are built from: what they show, and what they act on. */
export interface IMcpStatusRenderInput {
	/** Identifies the row, so a recycled template never mistakes one server's actions for another's. */
	readonly rowKey: string;
	/** The server's name, which appears in the button titles and aria labels. */
	readonly label: string;
	/** Decides which actions exist at all: output on error. */
	readonly state: McpStatusKind | undefined;
	readonly statusLabel: string | undefined;
	readonly statusClassName: string | undefined;
	readonly statusIconId: string | undefined;
	/** The local server the output action is bound to. */
	readonly localServerId: string | undefined;
}

/**
 * Reduces a row's status actions to a comparable value, so they are rebuilt only when they would
 * actually differ. Rebuilding replaces the button nodes, and a node replaced between mousedown and
 * mouseup never receives the click.
 *
 * Must cover every value the actions are built from -- what they render and what they act on --
 * or a change that matters is dropped. The tests enforce completeness at compile time.
 */
export function getMcpStatusRenderSignature(input: IMcpStatusRenderInput): string {
	return JSON.stringify([
		input.rowKey,
		input.label,
		input.state ?? null,
		input.statusLabel ?? null,
		input.statusClassName ?? null,
		input.statusIconId ?? null,
		input.localServerId ?? null,
	]);
}

function getMcpEntryLabel(element: IMcpInstalledEntry): string {
	return element.type === 'builtin-item' ? element.label : element.server.label;
}

function getMcpStatusKind(entry: IMcpInstalledEntry, isSessionsWindow: boolean): McpStatusKind | undefined {
	if (entry.localServer && isContributionDisabled(entry.localServer.enablement.get())) {
		return 'disabled';
	}
	if (entry.type === 'server-item' && !isSessionsWindow) {
		return entry.localServer?.connectionState.get().state;
	}
	return undefined;
}

function getMcpEntryAriaLabel(element: IMcpInstalledEntry, isSessionsWindow: boolean): string {
	const label = getMcpEntryLabel(element);
	const statusKind = getMcpStatusKind(element, isSessionsWindow);
	const status = getMcpStatusPresentation(statusKind, undefined);
	return status
		? localize('mcpServerAriaLabelWithStatus', "{0}, {1}", label, status.label)
		: label;
}

function normalizeMcpMatchKey(value: string | undefined): string | undefined {
	return value || undefined;
}

function getUniqueMcpMatchKeys(values: readonly (string | undefined)[]): string[] {
	const keys = new Set<string>();
	for (const value of values) {
		const key = normalizeMcpMatchKey(value);
		if (key) {
			keys.add(key);
		}
	}
	return [...keys];
}

class LocalMcpServerMatcher {
	private readonly byKey = new Map<string, IMcpServer[]>();

	constructor(servers: readonly IMcpServer[]) {
		for (const server of servers) {
			for (const key of getRuntimeServerMatchKeys(server)) {
				let matches = this.byKey.get(key);
				if (!matches) {
					matches = [];
					this.byKey.set(key, matches);
				}
				matches.push(server);
			}
		}
	}

	find(keys: readonly (string | undefined)[]): IMcpServer | undefined {
		for (const key of getUniqueMcpMatchKeys(keys)) {
			const matches = this.byKey.get(key);
			if (matches?.length === 1) {
				return matches[0];
			}
		}
		return undefined;
	}
}

function getWorkbenchServerMatchKeys(server: IWorkbenchMcpServer): string[] {
	return getUniqueMcpMatchKeys([server.id, server.name, server.label]);
}

function getRuntimeServerMatchKeys(server: IMcpServer): string[] {
	return getUniqueMcpMatchKeys([server.definition.id, server.definition.label]);
}

export function updateMcpCardRuntimePresentation(
	statusBadge: HTMLElement,
	primaryAction: HTMLElement,
	description: HTMLElement,
	statusKind: McpStatusKind | undefined,
	disabledReason: CustomizationDisabledReason | undefined,
	ariaLabel: string,
	descriptionText: string,
): void {
	const statusPresentation = getMcpStatusPresentation(statusKind, disabledReason);
	statusBadge.className = 'plugin-list-item-status mcp-runtime-status-badge';
	statusBadge.style.display = statusPresentation ? '' : 'none';
	statusBadge.textContent = statusPresentation?.label ?? '';
	if (statusPresentation) {
		statusBadge.classList.add(statusPresentation.className);
	}
	primaryAction.setAttribute('aria-label', ariaLabel);
	description.textContent = descriptionText;
}

export function shouldLoadMcpGallerySnapshot(visible: boolean, query: string, itemCount: number, failed: boolean, loading: boolean, accessEnabled: boolean): boolean {
	return accessEnabled && visible && !query.trim() && itemCount === 0 && !failed && !loading;
}

export function setPrimaryMcpServerEnablement(
	mcpService: IMcpService,
	localServerId: string | undefined,
	enabled: boolean,
): void {
	if (!localServerId) {
		throw new Error('Cannot update MCP enablement without a durable server target.');
	}
	const current = mcpService.enablementModel.readEnabled(localServerId);
	const next = getToggledMcpEnablementState(current);
	if (isContributionEnabled(next) !== enabled) {
		throw new Error(`Unexpected MCP enablement transition for ${localServerId}.`);
	}
	mcpService.enablementModel.setEnabled(localServerId, next);
}

export function isPrimaryMcpServerEnabled(
	mcpService: IMcpService,
	localServerId: string | undefined,
): boolean {
	if (!localServerId) {
		return true;
	}
	return isContributionEnabled(mcpService.enablementModel.readEnabled(localServerId));
}

/** Creates durable profile/workspace actions for a locally backed built-in server row. */
export function getLocalMcpServerEnablementActions(mcpService: IMcpService, serverId: string, isEmptyWorkbench: boolean, options: { readonly includeWorkspace?: boolean } = {}): IAction[] {
	const includeWorkspace = options.includeWorkspace ?? true;
	const disabled = isContributionDisabled(mcpService.enablementModel.readEnabled(serverId));
	const actions: IAction[] = [];
	if (disabled) {
		actions.push(new Action('mcpServer.builtin.enable', localize('builtinMcpServerEnable', "Enable"), undefined, true, () => {
			mcpService.enablementModel.setEnabled(serverId, ContributionEnablementState.EnabledProfile);
		}));
		if (includeWorkspace && !isEmptyWorkbench) {
			actions.push(new Action('mcpServer.builtin.enableWorkspace', localize('builtinMcpServerEnableForWorkspace', "Enable (Workspace)"), undefined, true, () => {
				mcpService.enablementModel.setEnabled(serverId, ContributionEnablementState.EnabledWorkspace);
			}));
		}
	} else {
		actions.push(new Action('mcpServer.builtin.disable', localize('builtinMcpServerDisable', "Disable"), undefined, true, () => {
			mcpService.enablementModel.setEnabled(serverId, ContributionEnablementState.DisabledProfile);
		}));
		if (includeWorkspace && !isEmptyWorkbench) {
			actions.push(new Action('mcpServer.builtin.disableWorkspace', localize('builtinMcpServerDisableForWorkspace', "Disable (Workspace)"), undefined, true, () => {
				mcpService.enablementModel.setEnabled(serverId, ContributionEnablementState.DisabledWorkspace);
			}));
		}
	}
	return actions;
}

/** Creates enablement actions for a built-in MCP server row. */
export function getBuiltinMcpServerEnablementActions(mcpService: IMcpService, serverId: string, isEmptyWorkbench: boolean): IAction[] {
	return getLocalMcpServerEnablementActions(mcpService, serverId, isEmptyWorkbench);
}

export function getServerItemContextMenuActions(menuActionGroups: readonly (readonly IAction[])[]): IAction[] {
	const actions: IAction[] = [];
	for (const menuActions of menuActionGroups) {
		actions.push(...menuActions);
		if (menuActions.length > 0) {
			actions.push(new Separator());
		}
	}
	if (actions.at(-1) instanceof Separator) {
		actions.pop();
	}
	return actions;
}

function createBuiltinEntry(server: IMcpServer): IMcpBuiltinItemEntry {
	return {
		type: 'builtin-item',
		id: `builtin-${server.definition.id}`,
		label: server.definition.label,
		description: '',
		collectionId: server.collection.id,
		localServer: server,
	};
}

export function createInstalledMcpServerDetailInput(entry: IMcpInstalledEntry): IMcpServerDetailInput {
	if (entry.type === 'server-item') {
		return createWorkbenchMcpServerDetailInput(entry.server);
	}

	const localServer = entry.localServer;
	const localDefinitions = localServer?.readDefinitions().get();
	const localDefinition = localDefinitions?.server;
	const collectionOrigin = localDefinitions?.collection?.presentation?.origin;
	const localSource = localDefinition?.presentation?.origin ?? (collectionOrigin ? { uri: collectionOrigin } : undefined);

	return {
		id: getMcpRowKey(entry),
		name: getMcpEntryLabel(entry),
		label: getMcpEntryLabel(entry),
		installState: McpServerInstallState.Installed,
		config: localDefinition ? getMcpServerConfiguration(localDefinition) : undefined,
		source: localSource,
	};
}

function getMcpServerConfiguration(definition: McpServerDefinition): IMcpServerConfiguration {
	const launch = definition.launch;
	if (launch.type === McpServerTransportType.HTTP) {
		return {
			type: McpServerType.REMOTE,
			url: launch.uri.toString(true),
			headers: launch.headers.length > 0 ? Object.fromEntries(launch.headers) : undefined,
			oauth: launch.oauth,
			dev: definition.devMode,
		};
	}
	return {
		type: McpServerType.LOCAL,
		command: launch.command,
		args: launch.args,
		env: launch.env,
		envFile: launch.envFile,
		cwd: launch.cwd,
		sandboxEnabled: definition.sandboxEnabled,
		dev: definition.devMode,
	};
}

/**
 * Widget that displays a list of MCP servers with marketplace browsing.
 */
export class McpListWidget extends Disposable {

	readonly element: HTMLElement;

	private readonly _onDidSelectServer = this._register(new Emitter<IMcpServerDetailInput>());
	readonly onDidSelectServer = this._onDidSelectServer.event;

	private readonly _onDidChangeItemCount = this._register(new Emitter<number>());
	readonly onDidChangeItemCount = this._onDidChangeItemCount.event;

	private readonly _onDidRequestShowPlugin = this._register(new Emitter<IAgentPluginItem>());
	readonly onDidRequestShowPlugin = this._onDidRequestShowPlugin.event;

	private sectionTitleHeader!: HTMLElement;
	private sectionLink!: HTMLAnchorElement;
	private searchAndButtonContainer!: HTMLElement;
	private searchInput!: InputBox;
	private cardContainer!: HTMLElement;
	private cardScrollable!: DomScrollableElement;
	private cardScrollableNode!: HTMLElement;
	private sectionLayoutContainer: HTMLElement | undefined;
	private emptyContainer!: HTMLElement;
	private emptyText!: HTMLElement;
	private emptySubtext!: HTMLElement;
	private disabledContainer!: HTMLElement;
	private disabledIcon!: HTMLElement;
	private disabledMessage!: HTMLElement;
	private readonly disabledLinkListener = this._register(new MutableDisposable());
	private installedAddButton!: Button | undefined;

	private filteredServers: IWorkbenchMcpServer[] = [];
	private filteredBuiltinCount = 0;
	private installedEntries: IMcpInstalledPresentation[] = [];
	private gallerySnapshotServers: IWorkbenchMcpServer[] = [];
	private galleryServers: IWorkbenchMcpServer[] = [];
	private searchQuery: string = '';
	private gallerySnapshotFailed = false;
	private gallerySnapshotLoading = false;
	private gallerySearchLoading = false;
	private visible = false;
	private mcpAccessEnabled = false;
	private firstCardFocusElement: HTMLElement | undefined;
	private availableSection: HTMLElement | undefined;
	private narrowLayout = false;
	private wideLayout = false;
	private lastHeight: number = 0;
	private lastWidth: number = 0;
	private lastHeaderHeight = 0;
	private _layoutDeferred = false;
	private readonly revealLastItemScheduler = this._register(new MutableDisposable());
	private readonly sectionScrollPositions = new Map<string, number>();
	private galleryCts: CancellationTokenSource | undefined;
	private readonly cardDisposables = this._register(new DisposableStore());
	private readonly pendingSectionLayout = this._register(new MutableDisposable());
	private readonly cardListControllers = new WeakMap<HTMLElement, CustomizationCardListController>();
	private sectionLists: IMcpSectionList[] = [];
	private collapsedSections: Set<string> | undefined = new Set<string>();
	private readonly delayedFilter = new Delayer<void>(200);
	private readonly delayedGallerySearch = new Delayer<void>(400);

	constructor(
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IMcpWorkbenchService private readonly mcpWorkbenchService: IMcpWorkbenchService,
		@IMcpService private readonly mcpService: IMcpService,
		@IMcpRegistry private readonly mcpRegistry: IMcpRegistry,
		@ICommandService private readonly commandService: ICommandService,
		@IOpenerService private readonly openerService: IOpenerService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
		@IAgentPluginService private readonly agentPluginService: IAgentPluginService,
		@IDialogService private readonly dialogService: IDialogService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@ICustomizationHarnessService private readonly customizationHarnessService: ICustomizationHarnessService,
		@IAICustomizationWorkspaceService private readonly workspaceService: IAICustomizationWorkspaceService,
		@INotificationService private readonly notificationService: INotificationService,
		@IMcpGalleryManifestService mcpGalleryManifestService: IMcpGalleryManifestService,
	) {
		super();
		this.element = $('.mcp-list-widget.plugin-list-widget');
		this.create();
		const resizeObserver = this._register(new DOM.DisposableResizeObserver(
			'McpListWidget',
			() => this.updateResponsiveLayout(this.element.offsetWidth),
			DOM.getWindow(this.element),
		));
		this._register(resizeObserver.observe(this.element));
		this.updateAccessState();
		this._register(mcpGalleryManifestService.onDidChangeMcpGalleryManifest(() => {
			this.galleryCts?.dispose(true);
			this.galleryCts = undefined;
			this.gallerySnapshotServers = [];
			this.galleryServers = [];
			this.gallerySnapshotFailed = false;
			this.gallerySnapshotLoading = false;
			if (this.searchQuery.trim()) {
				void this.queryMcpSearch();
			} else {
				void this.refresh();
			}
		}));
		void mcpGalleryManifestService.getMcpGalleryManifest();
		void this.refresh();
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(mcpAccessConfig)) {
				this.updateAccessState();
			}
		}));
		this._register({
			dispose: () => {
				this.delayedFilter.cancel();
				this.delayedGallerySearch.cancel();
				this.galleryCts?.dispose(true);
			}
		});
	}

	private create(): void {
		// Section title header (title + description with inline learn more) at the top.
		this.sectionTitleHeader = DOM.append(this.element, $('.section-title-header'));
		const titleRow = DOM.append(this.sectionTitleHeader, $('.section-title-row'));
		const sectionTitle = DOM.append(titleRow, $('h2.section-title'));
		sectionTitle.textContent = localize('mcpServers', "MCP Servers");
		const sectionTitleDescription = DOM.append(this.sectionTitleHeader, $('p.section-title-description'));
		const sectionTitleDescriptionText = DOM.append(sectionTitleDescription, $('span.section-title-description-text'));
		sectionTitleDescriptionText.textContent = localize('mcpServersDescription', "An open standard that lets AI use external tools and services. MCP servers provide tools for file operations, databases, APIs, and more.");
		// Real whitespace text node between description and link so the gap collapses
		// when the link wraps to a new line (a CSS margin-left would push it inward).
		sectionTitleDescription.appendChild(document.createTextNode(' '));
		this.sectionLink = DOM.append(sectionTitleDescription, $('a.section-title-link')) as HTMLAnchorElement;
		this.sectionLink.textContent = localize('learnMoreMcp', "Learn more about MCP servers");
		this.sectionLink.href = 'https://code.visualstudio.com/docs/agent-customization/mcp-servers?referrer=in-product';
		this._register(DOM.addDisposableListener(this.sectionLink, 'click', (e) => {
			e.preventDefault();
			const href = this.sectionLink.href;
			if (href) {
				this.openerService.open(URI.parse(href));
			}
		}));

		// Re-layout when the header height changes so the list's allotted
		// height stays in sync with the actual on-screen header size. Only
		// relayout when the header height actually changed to avoid redundant
		// work on DPR changes or width-only resizes.
		const targetWindow = DOM.getWindow(this.element);
		const headerObserver = this._register(new DOM.DisposableResizeObserver(
			'McpListWidget.sectionTitleHeader',
			() => {
				if (this.lastWidth <= 0 || this.lastHeight <= 0) {
					return;
				}
				const headerHeight = this.sectionTitleHeader.offsetHeight;
				if (headerHeight === this.lastHeaderHeight) {
					return;
				}
				this.layout(this.lastHeight, this.lastWidth);
			},
			targetWindow,
		));
		this._register(headerObserver.observe(this.sectionTitleHeader));

		// Search and button container
		this.searchAndButtonContainer = DOM.append(this.element, $('.list-search-and-button-container'));

		// Search container
		const searchContainer = DOM.append(this.searchAndButtonContainer, $('.list-search-container'));
		this.searchInput = this._register(new InputBox(searchContainer, this.contextViewService, {
			placeholder: localize('searchMcpPlaceholder', "Type to search..."),
			inputBoxStyles: defaultInputBoxStyles,
		}));

		this._register(this.searchInput.onDidChange(() => {
			this.searchQuery = this.searchInput.value;
			this.galleryCts?.dispose(true);
			this.galleryCts = undefined;
			this.searchInput.hideMessage();
			const query = this.searchQuery.toLowerCase().trim();
			this.galleryServers = query
				? this.gallerySnapshotServers.filter(server => this.matchesGalleryServerQuery(server, query))
				: [...this.gallerySnapshotServers];
			this.delayedFilter.trigger(() => this.filterServers());
			if (!this.mcpAccessEnabled) {
				this.gallerySearchLoading = false;
				this.delayedGallerySearch.cancel();
				return;
			}
			if (query) {
				this.gallerySearchLoading = true;
				this.delayedGallerySearch.trigger(() => this.queryMcpSearch());
			} else {
				this.gallerySearchLoading = false;
				this.delayedGallerySearch.cancel();
				if (this.visible && this.gallerySnapshotServers.length === 0) {
					this.delayedGallerySearch.trigger(() => this.queryGallerySnapshot());
				}
			}
		}));

		// Empty state
		this.emptyContainer = DOM.append(this.element, $('.mcp-empty-state'));
		const emptyHeader = DOM.append(this.emptyContainer, $('.empty-state-header'));
		this.emptyText = DOM.append(emptyHeader, $('.empty-text'));
		this.emptySubtext = DOM.append(this.emptyContainer, $('.empty-subtext'));

		// Disabled (access blocked) state — shown when chat.mcp.access is set to none,
		// either by user setting or by enterprise policy.
		this.disabledContainer = DOM.append(this.element, $('.mcp-disabled-state'));
		const disabledHeader = DOM.append(this.disabledContainer, $('.empty-state-header'));
		this.disabledIcon = DOM.append(disabledHeader, $('.empty-icon'));
		const disabledText = DOM.append(disabledHeader, $('.empty-text'));
		disabledText.textContent = localize('mcpAccessDisabledTitle', "MCP servers are disabled");
		this.disabledMessage = DOM.append(this.disabledContainer, $('.empty-subtext'));

		this.cardContainer = $('.plugin-card-container');
		this.cardScrollable = this._register(new DomScrollableElement(this.cardContainer, {
			horizontal: ScrollbarVisibility.Hidden,
			vertical: ScrollbarVisibility.Auto,
			useShadows: false,
		}));
		this._register(DOM.addDisposableListener(this.cardContainer, DOM.EventType.SCROLL, () => {
			this.cardScrollable.setScrollPosition({ scrollTop: this.cardContainer.scrollTop });
		}));
		this.cardScrollableNode = this.cardScrollable.getDomNode();
		this.cardScrollableNode.classList.add('plugin-card-scrollable');
		this.cardScrollableNode.style.display = 'none';
		this.element.appendChild(this.cardScrollableNode);
		const cardResizeObserver = this._register(new DOM.DisposableResizeObserver(
			'McpListWidget.cardScrollable',
			() => this.cardScrollable.scanDomNode(),
		));
		this._register(cardResizeObserver.observe(this.cardScrollableNode));

		// Listen to MCP service changes
		this._register(this.mcpWorkbenchService.onChange(() => {
			this.refresh();
		}));
		this._register(autorun(reader => {
			const servers = this.mcpService.servers.read(reader);
			for (const server of servers) {
				server.enablement.read(reader);
			}
			this.refresh();
		}));
		this._register(autorun(reader => {
			this.customizationHarnessService.activeSessionResource.read(reader);
			this.refresh();
		}));

	}

	private async refresh(): Promise<void> {
		this.filterServers();
		if (shouldLoadMcpGallerySnapshot(this.visible, this.searchQuery, this.gallerySnapshotServers.length, this.gallerySnapshotFailed, this.gallerySnapshotLoading, this.mcpAccessEnabled)) {
			await this.queryGallerySnapshot();
		}
	}

	setVisible(visible: boolean): void {
		if (this.visible === visible) {
			return;
		}
		this.visible = visible;
		if (visible) {
			void this.refresh();
		}
	}

	private updateAccessState(): void {
		const inspect = this.configurationService.inspect<string>(mcpAccessConfig);
		const value = inspect.value ?? inspect.defaultValue;
		const disabled = value === McpAccessValue.None;
		const policyLocked = inspect.policyValue === McpAccessValue.None;
		const accessChanged = this.mcpAccessEnabled === disabled;
		this.mcpAccessEnabled = !disabled;

		this.element.classList.toggle('access-disabled', disabled);

		if (disabled) {
			this.delayedGallerySearch.cancel();
			this.galleryCts?.dispose(true);
			this.galleryCts = undefined;
			this.gallerySnapshotLoading = false;
			this.gallerySearchLoading = false;
			this.searchInput.hideMessage();
			this.disabledIcon.className = 'empty-icon';
			this.disabledIcon.classList.add(...ThemeIcon.asClassNameArray(policyLocked ? Codicon.shield : mcpServerIcon));

			DOM.clearNode(this.disabledMessage);
			this.disabledLinkListener.clear();
			if (policyLocked) {
				this.disabledMessage.textContent = localize('mcpAccessDisabledByPolicy', "Access to MCP servers is disabled by your organization. Contact your organization administrator for more information.");
			} else {
				this.disabledMessage.appendChild(document.createTextNode(localize('mcpAccessDisabledBySettingPrefix', "MCP servers are disabled in settings. ")));
				const link = DOM.append(this.disabledMessage, $('a.mcp-disabled-settings-link')) as HTMLAnchorElement;
				link.textContent = localize('mcpAccessDisabledSettingLink', "Configure in settings.");
				link.href = '#';
				link.setAttribute('role', 'button');
				this.disabledLinkListener.value = DOM.addDisposableListener(link, 'click', (e) => {
					e.preventDefault();
					this.commandService.executeCommand('workbench.action.openSettings', `@id:${mcpAccessConfig}`);
				});
			}
		} else if (accessChanged && this.visible) {
			if (this.searchQuery.trim()) {
				void this.queryMcpSearch();
			} else {
				void this.refresh();
			}
		}
	}

	public showBrowseMarketplace(): void {
		if (!this.mcpAccessEnabled) {
			return;
		}
		this.searchInput.value = '';
		this.searchQuery = '';
		void this.queryGallerySnapshot(true);
	}

	private async queryGallerySnapshot(revealMarketplace = false): Promise<void> {
		if (!this.mcpAccessEnabled) {
			return;
		}
		this.galleryCts?.dispose(true);
		const cts = this.galleryCts = new CancellationTokenSource();
		this.gallerySnapshotLoading = true;
		if (!revealMarketplace && !this.searchQuery.trim()) {
			this.renderMcpHome();
		}

		try {
			const pager = await this.mcpWorkbenchService.queryGallery(undefined, cts.token);
			if (this.galleryCts !== cts || cts.token.isCancellationRequested || !this.mcpAccessEnabled || this.searchQuery.trim()) {
				return;
			}

			this.gallerySnapshotServers = pager.firstPage.items;
			this.galleryServers = [...this.gallerySnapshotServers];
			this.gallerySnapshotFailed = false;
			this.gallerySnapshotLoading = false;
			this.renderMcpHome();
			if (revealMarketplace) {
				this.availableSection?.scrollIntoView({ block: 'start' });
			}
		} catch {
			if (this.galleryCts === cts && !cts.token.isCancellationRequested && this.mcpAccessEnabled) {
				this.gallerySnapshotServers = [];
				this.galleryServers = [];
				this.gallerySnapshotFailed = true;
				this.gallerySnapshotLoading = false;
				this.renderMcpHome();
			}
		} finally {
			if (this.galleryCts === cts) {
				this.gallerySnapshotLoading = false;
			}
		}
	}

	private async queryMcpSearch(): Promise<void> {
		const query = this.searchQuery.trim();
		if (!query || !this.mcpAccessEnabled) {
			return;
		}

		this.galleryCts?.dispose(true);
		const cts = this.galleryCts = new CancellationTokenSource();
		this.gallerySearchLoading = true;
		try {
			const pager = await this.mcpWorkbenchService.queryGallery({ text: query }, cts.token);
			if (this.galleryCts !== cts || cts.token.isCancellationRequested || !this.mcpAccessEnabled || this.searchQuery.trim() !== query) {
				return;
			}
			this.galleryServers = pager.firstPage.items;
			this.searchInput.hideMessage();
		} catch {
			if (this.galleryCts === cts && !cts.token.isCancellationRequested && this.mcpAccessEnabled && this.searchQuery.trim() === query) {
				this.galleryServers = this.gallerySnapshotServers.filter(server => this.matchesGalleryServerQuery(server, query.toLowerCase()));
				this.searchInput.showMessage({
					content: localize('mcpSearchMarketplaceUnavailable', "Marketplace results are unavailable. Showing installed MCP servers only."),
					type: MessageType.WARNING,
				});
			}
		} finally {
			if (this.galleryCts === cts && this.mcpAccessEnabled && this.searchQuery.trim() === query) {
				this.gallerySearchLoading = false;
				this.filterServers();
			}
		}
	}

	private showCardSurface(): void {
		this.emptyContainer.style.display = 'none';
		this.cardScrollableNode.style.display = '';
	}

	private showEmptySurface(message: string, detail: string): void {
		this.cardScrollableNode.style.display = 'none';
		this.emptyContainer.style.display = 'flex';
		this.emptyText.textContent = message;
		this.emptySubtext.textContent = detail;
	}

	private createCardScrollContent(...classNames: string[]): HTMLElement {
		const content = DOM.append(this.cardContainer, $('.plugin-card-scroll.plugin-card-scroll-content'));
		content.classList.add(...classNames);
		this.sectionLayoutContainer = classNames.includes('distributed-section-layout') ? content : undefined;
		const resizeObserver = this.cardDisposables.add(new DOM.DisposableResizeObserver(
			'McpListWidget.cardScrollContent',
			() => this.scheduleMcpSectionLayout(),
		));
		this.cardDisposables.add(resizeObserver.observe(content));
		return content;
	}

	private addSurfaceActivation(surface: HTMLElement, label: string, callback: () => void, ...classNames: string[]): HTMLButtonElement {
		const primaryAction = createCustomizationCardPrimaryAction(surface, label, ...classNames);
		this.firstCardFocusElement ??= primaryAction;
		this.cardDisposables.add(DOM.addDisposableListener(primaryAction, 'click', callback));
		return primaryAction;
	}

	private renderCardSection(parent: HTMLElement, title: string, description: string | undefined, className: string, count?: number, renderActions?: (header: HTMLElement) => void): HTMLElement {
		const section = DOM.append(parent, $('.plugin-card-section'));
		section.classList.add(className);
		const header = DOM.append(section, $('.plugin-card-section-header'));
		const text = DOM.append(header, $('.plugin-card-section-text'));
		const headingRow = DOM.append(text, $('.plugin-card-section-heading-row'));
		const heading = DOM.append(headingRow, $('h3.plugin-card-section-title'));
		heading.textContent = title;
		if (count !== undefined) {
			const countElement = DOM.append(headingRow, $('.plugin-card-section-count'));
			countElement.textContent = String(count);
		}
		if (description) {
			const descriptionElement = DOM.append(text, $('.plugin-card-section-description'));
			descriptionElement.textContent = description;
		}
		renderActions?.(header);
		const list = DOM.append(section, $('.plugin-card-grid'));
		list.dataset.virtualizedSectionKey = className;
		const collapsedSections = this.collapsedSections ??= new Set<string>();
		setupCollapsibleSection(
			headingRow,
			list,
			title,
			this.cardDisposables,
			collapsedSections.has(className),
			collapsed => {
				if (collapsed) {
					collapsedSections.add(className);
				} else {
					collapsedSections.delete(className);
				}
				this.scheduleMcpSectionLayout();
			},
		);
		this.cardListControllers.set(list, this.cardDisposables.add(new CustomizationCardListController(list, title)));
		return list;
	}

	private createMcpSectionList(container: HTMLElement, label: string, entries: readonly IMcpSectionEntry[]): void {
		const key = container.dataset.virtualizedSectionKey ?? label;
		container.style.height = `${MCP_SECTION_ITEM_HEIGHT}px`;
		container.classList.add('virtualized-section-list');
		this.cardListControllers.get(container)?.dispose();
		this.cardListControllers.delete(container);
		container.removeAttribute('role');
		container.removeAttribute('aria-label');
		const itemRenderer = this.instantiationService.createInstance(
			McpServerItemRenderer,
			() => Promise.resolve(),
			(entry, actions, disposables, updateTabbability) => this.renderMcpListActions(entry, actions, disposables, updateTabbability),
		);
		const marketplaceRenderer = new McpMarketplaceItemRenderer((server, button) => this.installMarketplaceServer(server, button));
		const list = this.cardDisposables.add(this.instantiationService.createInstance(
			WorkbenchList<IMcpSectionEntry>,
			`McpManagementList.${label}`,
			container,
			new McpSectionDelegate(),
			[itemRenderer, marketplaceRenderer],
			{
				multipleSelectionSupport: false,
				setRowLineHeight: false,
				horizontalScrolling: false,
				accessibilityProvider: {
					getAriaLabel: entry => entry.type === 'marketplace-item'
						? localize('marketplaceMcpServerRowAriaLabel', "{0}. Available to install from the MCP marketplace.", entry.server.label)
						: this.getMcpEntryAriaLabel(entry),
					getWidgetAriaLabel: () => label,
					getSetSize: (_entry, _index, listLength) => listLength,
					getPosInSet: (_entry, index) => index + 1,
				},
				openOnSingleClick: true,
				identityProvider: {
					getId: entry => entry.type === 'marketplace-item' ? `marketplace:${entry.server.id}` : getMcpRowKey(entry),
				},
			},
		));
		list.splice(0, 0, entries);
		list.scrollTop = this.sectionScrollPositions.get(key) ?? 0;
		this.cardDisposables.add(list.onDidOpen(event => {
			const entry = event.element;
			if (!entry) {
				return;
			}
			this._onDidSelectServer.fire(entry.type === 'marketplace-item'
				? createWorkbenchMcpServerDetailInput(entry.server)
				: createInstalledMcpServerDetailInput(entry));
		}));
		this.cardDisposables.add(list.onContextMenu(event => {
			if (event.element && event.element.type !== 'marketplace-item') {
				this.showMcpServerActions(event.element, event.anchor);
			}
		}));
		this.cardDisposables.add(list.onDidChangeFocus(event => {
			const index = event.indexes[0] ?? -1;
			itemRenderer.setFocusedIndex(index);
			marketplaceRenderer.setFocusedIndex(index);
		}));
		this.cardDisposables.add(list.onDidFocus(() => {
			if (list.getFocus().length === 0 && entries.length > 0) {
				list.setFocus([0]);
			}
		}));
		this.sectionLists.push({ list, entries, container, key });
	}

	private captureSectionScrollPositions(): void {
		for (const section of this.sectionLists) {
			this.sectionScrollPositions.set(section.key, section.list.scrollTop);
		}
	}

	private getMcpEntryAriaLabel(entry: IMcpInstalledEntry): IObservable<string> {
		return derived(this, reader => {
			const label = getMcpEntryLabel(entry);
			let statusKind: McpStatusKind | undefined;
			if (entry.localServer && isContributionDisabled(entry.localServer.enablement.read(reader))) {
				statusKind = 'disabled';
			} else if (entry.type === 'server-item' && !this.workspaceService.isSessionsWindow) {
				statusKind = entry.localServer?.connectionState.read(reader).state;
			}
			const status = getMcpStatusPresentation(statusKind, undefined);
			return status ? localize('mcpServerAriaLabelWithStatus', "{0}, {1}", label, status.label) : label;
		});
	}

	private renderMcpListActions(entry: IMcpInstalledEntry, actions: HTMLElement, disposables: DisposableStore, updateTabbability: () => void): void {
		const label = getMcpEntryLabel(entry);
		let enabled = this.isInstalledEntryEnabled(entry);
		const switchElement = DOM.append(actions, $('button.plugin-enable-switch')) as HTMLButtonElement;
		switchElement.type = 'button';
		switchElement.setAttribute('role', 'switch');
		DOM.append(switchElement, $('.plugin-enable-switch-thumb'));
		const update = () => {
			enabled = this.isInstalledEntryEnabled(entry);
			const toggleLabel = enabled ? localize('disableMcpServerAria', "Disable {0}", label) : localize('enableMcpServerAria', "Enable {0}", label);
			switchElement.disabled = false;
			switchElement.classList.toggle('checked', enabled);
			switchElement.setAttribute('aria-checked', String(enabled));
			switchElement.setAttribute('aria-label', toggleLabel);
			switchElement.title = toggleLabel;
			updateTabbability();
		};
		update();
		disposables.add(DOM.addDisposableGenericMouseDownListener(switchElement, event => DOM.EventHelper.stop(event, true)));
		disposables.add(DOM.addDisposableListener(switchElement, 'click', event => {
			DOM.EventHelper.stop(event, true);
			enabled = !enabled;
			this.setInstalledEntryEnabled(entry, enabled);
			update();
			status(enabled ? localize('mcpServerEnabledStatus', "{0} enabled.", label) : localize('mcpServerDisabledStatus', "{0} disabled.", label));
		}));
		if (entry.localServer) {
			disposables.add(autorun(reader => {
				entry.localServer?.enablement.read(reader);
				update();
			}));
		}

		const more = disposables.add(new Button(actions, {
			...getButtonStyles({ buttonSecondaryBackground: undefined, buttonSecondaryBorder: undefined }),
			secondary: true,
			supportIcons: true,
			ariaLabel: localize('mcpMoreActionsAria', "More actions for {0}", label),
		}));
		more.element.classList.add('plugin-card-icon-button');
		more.label = `$(${Codicon.ellipsis.id})`;
		registerMcpInlineButtonAction(disposables, more, () => this.showMcpServerActions(entry, more.element));
	}

	private layoutMcpSectionLists(): void {
		const content = this.sectionLayoutContainer;
		if (!content) {
			return;
		}
		const heights = layoutVirtualizedSections(content, this.sectionLists.map(section => ({
			container: section.container,
			contentHeight: section.entries.length * MCP_SECTION_ITEM_HEIGHT,
			minimumHeight: MCP_SECTION_ITEM_HEIGHT,
		})));
		for (let index = 0; index < this.sectionLists.length; index++) {
			const section = this.sectionLists[index];
			const height = heights[index];
			layoutVirtualizedSectionList(section.list, section.container, height, section.container.clientWidth || undefined);
		}
	}

	private scheduleMcpSectionLayout(): void {
		this.pendingSectionLayout.value = DOM.scheduleAtNextAnimationFrame(DOM.getWindow(this.element), () => {
			this.layoutMcpSectionLists();
			this.cardScrollable.scanDomNode();
		});
	}

	private renderMcpHome(): void {
		if (this.searchQuery.trim()) {
			return;
		}

		this.captureSectionScrollPositions();
		this.cardDisposables.clear();
		this.sectionLists = [];
		this.installedAddButton = undefined;
		this.firstCardFocusElement = undefined;
		this.availableSection = undefined;
		DOM.clearNode(this.cardContainer);
		this.showCardSurface();

		const content = this.createCardScrollContent('distributed-section-layout');
		this.renderFeaturedServers(content);

		const installedList = this.renderCardSection(
			content,
			localize('installedMcpServersSection', "Installed"),
			undefined,
			'installed-mcp-servers-section',
			this.installedEntries.length,
			header => this.renderInstalledSectionActions(header),
		);
		installedList.classList.add('plugin-inventory-list');
		if (this.installedEntries.length === 0) {
			const empty = DOM.append(installedList, $('.plugin-inventory-empty'));
			empty.textContent = localize('noInstalledMcpServers', "No MCP servers are installed.");
		} else {
			this.createMcpSectionList(installedList, localize('installedMcpServersSection', "Installed"), this.installedEntries.map(presentation => presentation.entry));
		}

		this.renderAvailableServers(content, this.getAvailableGalleryServers(), true);
		this.scheduleMcpSectionLayout();
	}

	private renderInstalledSectionActions(header: HTMLElement): void {
		const actions = DOM.append(header, $('.plugin-card-section-actions'));
		const addLabel = localize('addServer', "Add Server");
		const add = this.installedAddButton = this.cardDisposables.add(new Button(actions, { ...defaultButtonStyles, secondary: true, ariaLabel: addLabel }));
		add.element.classList.add('plugin-installed-action');
		add.label = this.narrowLayout ? localize('addServerNarrow', "Add") : addLabel;
		this.firstCardFocusElement ??= add.element;
		this.cardDisposables.add(add.onDidClick(() => this.commandService.executeCommand(McpCommandIds.AddConfiguration)));
	}

	private renderFeaturedServers(parent: HTMLElement): void {
		const featured = this.getAvailableGalleryServers().slice(0, 3);
		if (featured.length === 0) {
			if (this.gallerySnapshotFailed) {
				const grid = this.renderCardSection(
					parent,
					localize('mcpMarketplaceUnavailable', "Featured MCP servers could not be loaded"),
					localize('mcpMarketplaceUnavailableDescription', "Check your connection, then try loading marketplace results again."),
					'plugin-discovery-section',
				);
				const retry = this.cardDisposables.add(new Button(grid, { ...defaultButtonStyles, secondary: true, ariaLabel: localize('retryMcpMarketplace', "Retry Loading MCP Servers") }));
				retry.label = localize('retry', "Retry");
				this.cardDisposables.add(retry.onDidClick(() => {
					this.gallerySnapshotFailed = false;
					void this.queryGallerySnapshot();
				}));
			}
			return;
		}

		const grid = this.renderCardSection(
			parent,
			localize('featuredMcpServers', "Featured"),
			localize('featuredMcpServersDescription', "Discover MCP servers that connect agents to popular tools and services."),
			'plugin-discovery-section',
		);
		grid.classList.add('plugin-inventory-list');
		this.createMcpSectionList(grid, localize('featuredMcpServers', "Featured"), featured.map(server => ({ type: 'marketplace-item', server })));
	}

	private renderAvailableServers(parent: HTMLElement, servers: readonly IWorkbenchMcpServer[], showDescription: boolean): void {
		const availableList = this.renderCardSection(
			parent,
			localize('availableMcpServersSection', "Available"),
			showDescription ? localize('availableMcpServersSectionDescription', "Browse and install MCP servers from the marketplace.") : undefined,
			'available-mcp-servers-section',
			servers.length,
		);
		this.availableSection = availableList.parentElement ?? undefined;
		availableList.classList.add('plugin-inventory-list');
		if (servers.length === 0) {
			if (this.gallerySnapshotLoading) {
				renderVirtualizedSectionLoadingPlaceholder(availableList, localize('loadingMcpMarketplace', "Loading marketplace MCP servers..."), MCP_SECTION_ITEM_HEIGHT);
			} else {
				const empty = DOM.append(availableList, $('.plugin-inventory-empty'));
				empty.textContent = localize('noAvailableMcpServers', "No marketplace MCP servers are available.");
			}
			this.cardListControllers.get(availableList)?.finalize();
			return;
		}
		this.createMcpSectionList(availableList, localize('availableMcpServersSection', "Available"), servers.map(server => ({ type: 'marketplace-item', server })));
	}

	protected appendInstalledServerRow(parent: HTMLElement, presentation: IMcpInstalledPresentation): void {
		const entry = presentation.entry;
		const label = getMcpEntryLabel(entry);
		const row = DOM.append(parent, $('.plugin-list-item.plugin-home-row.mcp-installed-home-row'));
		const enabled = this.isInstalledEntryEnabled(entry);
		row.classList.toggle('disabled', !enabled);

		const primaryAction = this.addSurfaceActivation(row, getMcpEntryAriaLabel(entry, this.workspaceService.isSessionsWindow), () => this._onDidSelectServer.fire(createInstalledMcpServerDetailInput(entry)));

		const details = DOM.append(primaryAction, $('.plugin-list-item-details'));
		const nameRow = DOM.append(details, $('.plugin-list-item-name-row'));
		const name = DOM.append(nameRow, $('.plugin-list-item-name'));
		name.textContent = formatDisplayName(label);
		name.title = label;
		const statusBadge = DOM.append(nameRow, $('.plugin-list-item-status.mcp-runtime-status-badge'));
		const description = DOM.append(details, $('.plugin-list-item-description'));

		const actions = DOM.append(row, $('.plugin-list-item-action'));
		const getEntry = () => entry;
		const toggle = this.appendInstalledServerToggle(actions, getEntry);
		const more = this.cardDisposables.add(new Button(actions, { ...getButtonStyles({ buttonSecondaryBackground: undefined, buttonSecondaryBorder: undefined }), secondary: true, supportIcons: true, ariaLabel: localize('mcpMoreActionsAria', "More actions for {0}", label) }));
		more.element.classList.add('plugin-card-icon-button');
		more.label = `$(${Codicon.ellipsis.id})`;
		this.cardDisposables.add(more.onDidClick(() => this.showMcpServerActions(entry, more.element)));
		this.cardListControllers.get(parent)?.addItem({
			row,
			primaryAction,
			label,
			actions: [toggle.element, more.element],
			contextMenuAction: more.element,
		});

		this.cardDisposables.add(autorun(reader => {
			entry.localServer?.connectionState.read(reader);
			updateMcpCardRuntimePresentation(
				statusBadge,
				primaryAction,
				description,
				getMcpStatusKind(entry, this.workspaceService.isSessionsWindow),
				undefined,
				getMcpEntryAriaLabel(entry, this.workspaceService.isSessionsWindow),
				this.getInstalledEntryDescription(entry),
			);
			toggle.update();
			row.classList.toggle('disabled', !this.isInstalledEntryEnabled(entry));
		}));
	}

	private appendInstalledServerToggle(parent: HTMLElement, getEntry: () => IMcpInstalledEntry): { readonly element: HTMLButtonElement; update(): void } {
		const label = getMcpEntryLabel(getEntry());
		let enabled = this.isInstalledEntryEnabled(getEntry());
		const toggle = this.cardDisposables.add(new Switch({ ariaLabel: label, checked: enabled }));
		const switchElement = toggle.domNode;
		DOM.append(parent, switchElement);
		const updateLabel = () => {
			const toggleLabel = enabled
				? localize('disableMcpServerAria', "Disable {0}", label)
				: localize('enableMcpServerAria', "Enable {0}", label);
			toggle.setAriaLabel(toggleLabel);
		};
		updateLabel();
		this.cardDisposables.add(toggle.onChange(checked => {
			enabled = checked;
			updateLabel();
			this.setInstalledEntryEnabled(getEntry(), enabled);
			status(enabled
				? localize('mcpServerEnabledStatus', "{0} enabled.", label)
				: localize('mcpServerDisabledStatus', "{0} disabled.", label));
		}));
		const update = () => {
			enabled = this.isInstalledEntryEnabled(getEntry());
			toggle.disabled = false;
			toggle.checked = enabled;
			updateLabel();
		};
		update();
		return { element: switchElement, update };
	}

	protected appendMarketplaceServerRow(parent: HTMLElement, server: IWorkbenchMcpServer): void {
		const row = DOM.append(parent, $('.plugin-list-item.plugin-home-row.plugin-marketplace-home-row'));
		const primaryAction = this.addSurfaceActivation(row, localize('marketplaceMcpServerRowAriaLabel', "{0}. Available to install from the MCP marketplace.", server.label), () => this._onDidSelectServer.fire(createWorkbenchMcpServerDetailInput(server)));
		const details = DOM.append(primaryAction, $('.plugin-list-item-details'));
		const nameRow = DOM.append(details, $('.plugin-list-item-name-row'));
		const name = DOM.append(nameRow, $('.plugin-list-item-name'));
		name.textContent = server.label;
		name.title = server.label;
		const description = DOM.append(details, $('.plugin-list-item-description'));
		description.textContent = truncateToFirstLine(server.description || localize('mcpNoDescription', "No description provided."));
		const actions = DOM.append(row, $('.plugin-list-item-action'));
		const install = this.cardDisposables.add(new Button(actions, { ...defaultButtonStyles, ariaLabel: localize('installMcpServerAria', "Install {0}", server.label) }));
		install.element.classList.add('plugin-list-item-install-button');
		install.label = localize('install', "Install");
		this.cardDisposables.add(install.onDidClick(() => this.installMarketplaceServer(server, install)));
		this.cardListControllers.get(parent)?.addItem({
			row,
			primaryAction,
			label: server.label,
			actions: [install.element],
		});
	}

	private async installMarketplaceServer(server: IWorkbenchMcpServer, button: Button): Promise<void> {
		button.label = localize('installing', "Installing...");
		button.enabled = false;
		try {
			await this.mcpWorkbenchService.install(server);
			status(localize('mcpServerInstalledStatus', "{0} installed.", server.label));
			await this.refresh();
		} catch (error) {
			button.label = localize('install', "Install");
			button.enabled = true;
			this.notificationService.error(localize('mcpInstallFailed', "Unable to install MCP server: {0}", getErrorMessage(error)));
		}
	}

	private getAvailableGalleryServers(): IWorkbenchMcpServer[] {
		const installedKeys = new Set<string>();
		for (const presentation of this.installedEntries) {
			const entry = presentation.entry;
			if (entry.type === 'server-item') {
				for (const key of getWorkbenchServerMatchKeys(entry.server)) {
					installedKeys.add(key.toLowerCase());
				}
			} else {
				installedKeys.add(entry.label.toLowerCase());
				if (entry.localServer) {
					for (const key of getRuntimeServerMatchKeys(entry.localServer)) {
						installedKeys.add(key.toLowerCase());
					}
				}
			}
		}
		return this.galleryServers.filter(server =>
			server.installState === McpServerInstallState.Uninstalled
			&& !getWorkbenchServerMatchKeys(server).some(key => installedKeys.has(key.toLowerCase()))
		);
	}

	private matchesGalleryServerQuery(server: IWorkbenchMcpServer, query: string): boolean {
		return server.label.toLowerCase().includes(query)
			|| server.description.toLowerCase().includes(query)
			|| server.publisherDisplayName?.toLowerCase().includes(query) === true;
	}

	private getInstalledEntryDescription(entry: IMcpInstalledEntry): string {
		const description = entry.type === 'server-item' ? entry.server.description : entry.description;
		return truncateToFirstLine(description || localize('mcpNoDescription', "No description provided."));
	}

	private isInstalledEntryEnabled(entry: IMcpInstalledEntry): boolean {
		const localServer = entry.localServer;
		const serverId = localServer?.definition.id ?? (entry.type === 'server-item' ? entry.server.id : undefined);
		return isPrimaryMcpServerEnabled(this.mcpService, serverId);
	}

	private setInstalledEntryEnabled(entry: IMcpInstalledEntry, enabled: boolean): void {
		const localServer = entry.localServer;
		const serverId = localServer?.definition.id ?? (entry.type === 'server-item' ? entry.server.id : undefined);
		setPrimaryMcpServerEnablement(this.mcpService, serverId, enabled);
	}

	private updateSearchResults(): void {
		const available = this.getAvailableGalleryServers();
		if (this.installedEntries.length === 0 && available.length === 0) {
			this.showEmptySurface(
				this.gallerySearchLoading
					? localize('searchingMcpMarketplace', "Searching the MCP marketplace...")
					: localize('noMatchingServers', "No servers match '{0}'", this.searchQuery),
				this.gallerySearchLoading ? '' : localize('tryDifferentSearch', "Try a different search term"),
			);
			return;
		}

		this.captureSectionScrollPositions();
		this.cardDisposables.clear();
		this.sectionLists = [];
		this.installedAddButton = undefined;
		this.firstCardFocusElement = undefined;
		this.availableSection = undefined;
		DOM.clearNode(this.cardContainer);
		this.showCardSurface();
		const content = this.createCardScrollContent('plugin-search-results', 'distributed-section-layout');
		if (this.installedEntries.length > 0) {
			const installedList = this.renderCardSection(content, localize('installedSearchHeader', "Installed"), undefined, 'installed-mcp-servers-section', this.installedEntries.length);
			installedList.classList.add('plugin-inventory-list');
			this.createMcpSectionList(installedList, localize('installedSearchHeader', "Installed"), this.installedEntries.map(presentation => presentation.entry));
		}
		if (available.length > 0) {
			this.renderAvailableServers(content, available, false);
		}
		this.scheduleMcpSectionLayout();
	}

	private filterServers(render = true): void {
		const query = this.searchQuery.toLowerCase().trim();
		const localServerMatcher = new LocalMcpServerMatcher(this.mcpService.servers.get());

		if (query) {
			this.filteredServers = this.mcpWorkbenchService.local.filter(server =>
				server.label.toLowerCase().includes(query) ||
				(server.description?.toLowerCase().includes(query))
			);
		} else {
			this.filteredServers = [...this.mcpWorkbenchService.local];
		}

		// Find extension-provided servers not in the local list (e.g. GitHub MCP)
		const localIds = new Set(this.filteredServers.map(s => s.id));
		const hiddenCollectionIds = this.customizationHarnessService.getActiveDescriptor().hiddenMcpServerCollectionIds;
		const builtinServers = this.mcpService.servers.get()
			.filter(s => !localIds.has(s.definition.id))
			.filter(s => isMcpServerCollectionVisible(s.collection.id, hiddenCollectionIds))
			.filter(s => !query || s.definition.label.toLowerCase().includes(query));

		const groups: { entries: IMcpServerItemEntry[] }[] = [
			{ entries: [] },
			{ entries: [] },
		];

		for (const server of this.filteredServers) {
			const entry: IMcpServerItemEntry = {
				type: 'server-item',
				server,
				localServer: localServerMatcher.find(getWorkbenchServerMatchKeys(server)),
			};
			const scope = server.local?.scope;
			if (scope === LocalMcpServerScope.Workspace) {
				groups[0].entries.push(entry);
			} else {
				// User, RemoteUser, or unknown → group under User
				groups[1].entries.push(entry);
			}
		}

		// Add plugin-provided, extension-provided, and built-in servers.
		// Servers from the Copilot extension (github.copilot / github.copilot-chat)
		// are treated as built-in; servers from other extensions go under "Extensions".
		const collectionSources = new Map(this.mcpRegistry.collections.get().map(c => [c.id, c.source]));
		const pluginServers: IMcpServer[] = [];
		const extensionServers: IMcpServer[] = [];
		const otherBuiltinServers: IMcpServer[] = [];
		for (const server of builtinServers) {
			const source = collectionSources.get(server.collection.id);
			if (server.collection.id.startsWith(PLUGIN_COLLECTION_PREFIX)) {
				pluginServers.push(server);
			} else if (source instanceof ExtensionIdentifier && !isCopilotExtension(source)) {
				extensionServers.push(server);
			} else {
				otherBuiltinServers.push(server);
			}
		}
		this.installedEntries = [
			...groups.flatMap(group => group.entries.map(entry => ({ entry }))),
			...pluginServers.map(server => ({ entry: createBuiltinEntry(server) })),
			...extensionServers.map(server => ({ entry: createBuiltinEntry(server) })),
			...otherBuiltinServers.map(server => ({ entry: createBuiltinEntry(server) })),
		];

		// Compute sidebar badge directly from the data arrays (same source as group headers)
		this.filteredBuiltinCount = builtinServers.length;
		this._onDidChangeItemCount.fire(this.itemCount);
		if (render) {
			this.renderFilteredServers();
		}
	}

	private renderFilteredServers(): void {
		if (this.searchQuery.trim()) {
			this.updateSearchResults();
		} else {
			this.renderMcpHome();
		}
	}

	/**
	 * Gets the total item count from the underlying data arrays
	 * (the same source used to build group headers).
	 */
	get itemCount(): number {
		return this.filteredServers.length + this.filteredBuiltinCount;
	}

	/**
	 * Re-fires the current item count. Call after subscribing to onDidChangeItemCount
	 * to ensure the subscriber receives the latest count.
	 */
	fireItemCount(): void {
		this._onDidChangeItemCount.fire(this.itemCount);
	}

	isInBrowseMode(): boolean {
		return false;
	}

	exitBrowseMode(): void { }

	/**
	 * Layouts the widget.
	 */
	layout(height: number, width: number): void {
		this.lastHeight = height;
		this.lastWidth = width;
		if (!this.visible || this.element.parentElement?.style.display === 'none') {
			return;
		}

		this.element.style.height = `${height}px`;
		this.updateResponsiveLayout(width);
		const availableHeight = this.element.clientHeight || height;

		// Measure sibling elements to calculate the list height.
		// When offsetHeight returns 0 the container may have just become visible
		// after display:none and the browser hasn't reflowed yet — defer layout
		// once so measurements are accurate. Only retry once to avoid an endless
		// loop when the widget is created while permanently hidden.
		const searchBarHeight = this.searchAndButtonContainer.offsetHeight;
		if (searchBarHeight === 0 && !this._layoutDeferred) {
			this._layoutDeferred = true;
			DOM.getWindow(this.element).requestAnimationFrame(() => {
				try {
					this.layout(this.lastHeight, this.lastWidth);
				} finally {
					this._layoutDeferred = false;
				}
			});
			return;
		}
		const headerHeight = this.sectionTitleHeader.offsetHeight;
		this.lastHeaderHeight = headerHeight;
		const listHeight = Math.max(0, availableHeight - searchBarHeight - headerHeight);

		this.cardScrollableNode.style.height = `${listHeight}px`;
		this.scheduleMcpSectionLayout();
	}

	/**
	 * Focuses the search input.
	 */
	focusSearch(): void {
		this.searchInput.focus();
	}

	/**
	 * Scrolls the list so the last item is visible.
	 */
	revealLastItem(): void {
		const reveal = () => {
			const section = this.sectionLists.at(-1);
			if (section?.entries.length) {
				section.list.reveal(section.entries.length - 1);
			}
			this.cardScrollable.scanDomNode();
			this.cardScrollable.setScrollPosition({ scrollTop: this.cardContainer.scrollHeight });
		};
		reveal();
		this.revealLastItemScheduler.value = DOM.scheduleAtNextAnimationFrame(DOM.getWindow(this.element), reveal);
	}

	/**
	 * Focuses the list.
	 */
	focus(): void {
		if (this.cardScrollableNode.style.display !== 'none') {
			if (this.firstCardFocusElement) {
				this.firstCardFocusElement.focus();
			} else {
				const section = this.sectionLists[0];
				if (section?.entries.length) {
					section.list.setFocus([0]);
					section.list.domFocus();
				}
			}
		}
	}

	private updateResponsiveLayout(width: number): void {
		const narrow = width < 500;
		const wide = width >= 600;
		if (this.narrowLayout === narrow && this.wideLayout === wide) {
			return;
		}
		this.narrowLayout = narrow;
		this.wideLayout = wide;
		this.element.classList.toggle('narrow-layout', narrow);
		this.element.classList.toggle('wide-layout', wide);
		if (this.installedAddButton) {
			this.installedAddButton.label = narrow ? localize('addServerNarrow', "Add") : localize('addServer', "Add Server");
		}
	}

	private showMcpServerActions(entry: IMcpInstalledEntry, anchor: HTMLElement | IMouseEvent): void {
		const disposables = new DisposableStore();
		const actions = this.getMcpServerActions(entry, disposables);
		if (actions.length === 0) {
			disposables.dispose();
			return;
		}
		this.contextMenuService.showContextMenu({
			getAnchor: () => anchor,
			getActions: () => actions,
			onHide: () => disposables.dispose(),
		});
	}

	private getMcpServerActions(entry: IMcpInstalledEntry, disposables: DisposableStore): IAction[] {
		if (entry.type === 'builtin-item') {
			const collectionId = entry.collectionId;
			const pluginUriStr = getPluginUriFromCollectionId(collectionId);
			const plugin = pluginUriStr ? this.agentPluginService.plugins.get().find(p => p.uri.toString() === pluginUriStr) : undefined;

			const actions: IAction[] = [];

			if (entry.localServer) {
				const isEmptyWorkbench = this.workspaceService.getActiveProjectRoot() === undefined;
				const enablementActions = getBuiltinMcpServerEnablementActions(
					this.mcpService,
					entry.localServer.definition.id,
					isEmptyWorkbench,
				);
				if (enablementActions.length > 0) {
					if (actions.length > 0) {
						actions.push(new Separator());
					}
					for (const enablementAction of enablementActions) {
						if (isDisposable(enablementAction)) {
							disposables.add(enablementAction);
						}
						actions.push(enablementAction);
					}
				}
			}

			if (plugin) {
				if (actions.length > 0) {
					actions.push(new Separator());
				}
				actions.push(disposables.add(new Action(
					'mcpServer.showPlugin',
					localize('showPlugin', "Show Plugin"),
					undefined,
					true,
					async () => {
						const item = {
							kind: AgentPluginItemKind.Installed as const,
							name: plugin.label,
							description: plugin.fromMarketplace?.description ?? '',
							marketplace: plugin.fromMarketplace?.marketplace,
							plugin,
						};
						this._onDidRequestShowPlugin.fire(item);
					}
				)));
				actions.push(disposables.add(new Action(
					'mcpServer.uninstallPlugin',
					localize('uninstallPlugin', "Uninstall Plugin"),
					undefined,
					true,
					async () => {
						const result = await this.dialogService.confirm({
							message: localize('confirmUninstallPluginMcp', "This MCP server is provided by the plugin '{0}'", plugin.label),
							detail: localize('confirmUninstallPluginMcpDetail', "Individual MCP servers from a plugin cannot be removed separately. Would you like to uninstall the entire plugin?"),
							primaryButton: localize('uninstallPluginBtn', "Uninstall Plugin"),
							type: 'question',
						});
						if (result.confirmed) {
							await plugin.remove?.();
						}
					}
				)));
			}
			return actions;
		}

		const mcpServer = this.mcpWorkbenchService.local.find(local => local.id === entry.server.id) || entry.server;

		const groups: IAction[][] = getContextMenuActions(mcpServer, false, this.instantiationService);
		for (const menuActions of groups) {
			for (const menuAction of menuActions) {
				if (isDisposable(menuAction)) {
					disposables.add(menuAction);
				}
			}
		}
		return getServerItemContextMenuActions(groups);
	}
}

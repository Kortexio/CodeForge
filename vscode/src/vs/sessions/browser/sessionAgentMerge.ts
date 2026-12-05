/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../base/common/codicons.js';
import { constObservable, IObservable } from '../../base/common/observable.js';
import { themeColorFromId, ThemeIcon } from '../../base/common/themables.js';
import { AgentMergeConfiguration, AgentMergeSettingId, defaultAgentMergeConfiguration, isAgentMergeMergePullRequest } from '../../platform/agentHost/common/agentMerge.js';
import { IConfigurationService } from '../../platform/configuration/common/configuration.js';
import { ISessionsProvidersService } from '../services/sessions/browser/sessionsProvidersService.js';
import { ISession } from '../services/sessions/common/session.js';

const noAgentMergeConfiguration = constObservable<ISessionAgentMergeConfiguration | undefined>(undefined);
const openPullRequestIcon = { ...Codicon.gitPullRequest, color: themeColorFromId('charts.green') };

/** Effective Agent Merge state used by client presentation. */
export interface ISessionAgentMergeConfiguration {
	readonly enabled: boolean;
	readonly actions: AgentMergeConfiguration;
}

/** Returns the Agent Merge state observable for a session. Agent host providers no longer publish per-session merge state. */
export function getSessionAgentMergeStateObservable(_session: ISession, _sessionsProvidersService: ISessionsProvidersService): IObservable<undefined> {
	return constObservable(undefined);
}

/** Returns effective Agent Merge actions for a session. Without an agent host provider there is no session merge configuration. */
export function getSessionAgentMergeConfigurationObservable(_session: ISession, _sessionsProvidersService: ISessionsProvidersService, _configurationService: IConfigurationService): IObservable<ISessionAgentMergeConfiguration | undefined> {
	return noAgentMergeConfiguration;
}

/** Hides pull-request blockers that an enabled Agent Merge session owns. */
export function getAgentMergeAwarePullRequestIcon(icon: ThemeIcon, agentMerge: ISessionAgentMergeConfiguration | undefined, blockers?: { readonly hasFailingChecks?: boolean; readonly hasMergeConflicts?: boolean; readonly hasUnresolvedComments?: boolean }): ThemeIcon {
	if (!agentMerge?.enabled) {
		return icon;
	}
	if (icon.id === Codicon.gitPullRequestComment.id) {
		return agentMerge.actions.addressReviews ? openPullRequestIcon : icon;
	}
	if (icon.id === Codicon.gitPullRequestError.id) {
		const hasKnownBlocker = blockers?.hasFailingChecks === true || blockers?.hasMergeConflicts === true || blockers?.hasUnresolvedComments === true;
		if (blockers && !hasKnownBlocker) {
			return icon;
		}
		const handlesBlockers = blockers
			? (!blockers.hasFailingChecks || agentMerge.actions.fixCI)
			&& (!blockers.hasMergeConflicts || agentMerge.actions.resolveConflicts)
			&& (!blockers.hasUnresolvedComments || agentMerge.actions.addressReviews)
			: agentMerge.actions.fixCI && agentMerge.actions.resolveConflicts && agentMerge.actions.addressReviews;
		return handlesBlockers ? openPullRequestIcon : icon;
	}
	return icon;
}

/** Whether the pull-request icon represents blockers Agent Merge can own. */
export function isAgentMergePullRequestIcon(icon: ThemeIcon): boolean {
	return icon.id === Codicon.gitPullRequestError.id || icon.id === Codicon.gitPullRequestComment.id;
}

/** Reads the effective global Agent Merge configuration. */
export function getGlobalAgentMergeConfiguration(configurationService: IConfigurationService): AgentMergeConfiguration {
	const mergePullRequest = configurationService.getValue<unknown>(AgentMergeSettingId.MergePullRequest);
	return {
		addressReviews: configurationService.getValue<boolean>(AgentMergeSettingId.AddressReviews) ?? defaultAgentMergeConfiguration.addressReviews,
		fixCI: configurationService.getValue<boolean>(AgentMergeSettingId.FixCI) ?? defaultAgentMergeConfiguration.fixCI,
		resolveConflicts: configurationService.getValue<boolean>(AgentMergeSettingId.ResolveConflicts) ?? defaultAgentMergeConfiguration.resolveConflicts,
		// Tolerate the retired boolean form until every profile has run its migration.
		mergePullRequest: isAgentMergeMergePullRequest(mergePullRequest)
			? mergePullRequest
			: typeof mergePullRequest === 'boolean'
				? (mergePullRequest ? 'always' : 'never')
				: defaultAgentMergeConfiguration.mergePullRequest,
		mergeMethod: configurationService.getValue<AgentMergeConfiguration['mergeMethod']>(AgentMergeSettingId.MergeMethod) ?? defaultAgentMergeConfiguration.mergeMethod,
		replyAttribution: configurationService.getValue<boolean>(AgentMergeSettingId.ReplyAttribution) ?? defaultAgentMergeConfiguration.replyAttribution,
	};
}

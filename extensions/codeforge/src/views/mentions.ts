/**
 * Composer @-mentions — pure helpers for the popup and host resolution.
 * File/folder/selection become attachments; codebase/web become turn instructions.
 */

export type MentionKind = 'file' | 'folder' | 'selection' | 'codebase' | 'web' | 'note';

export type MentionItem = {
	kind: MentionKind;
	/** Shown in the popup. */
	label: string;
	/** Inserted into the composer after @ (without the leading @). */
	insert: string;
	/** Workspace-relative path for file/folder. */
	path?: string;
	detail?: string;
};

export type MentionQuery = {
	/** Text after @ up to the cursor (no spaces). */
	query: string;
	/** Index of @ in the full string. */
	atIndex: number;
	/** Cursor / end of query. */
	endIndex: number;
};

export type MentionChoiceResult = {
	/** Composer text with the @token replaced by a readable chip token. */
	text: string;
	/** Attachment payload for file/folder/selection (host fills content). */
	attachmentHint?: {
		kind: 'file' | 'folder' | 'selection';
		label: string;
		path?: string;
	};
	/** Instruction appended for the agent this turn (not an attachment). */
	instruction?: string;
};

const FOLDER_FILE_CAP = 40;

/** Detect an in-progress @mention at the cursor. */
export function parseMentionQuery(text: string, cursor: number): MentionQuery | null {
	const before = String(text || '').slice(0, Math.max(0, cursor));
	const m = before.match(/(^|[\s\n])@([^\s@]*)$/);
	if (!m) return null;
	const atIndex = before.length - m[2].length - 1;
	return {
		query: m[2],
		atIndex,
		endIndex: cursor,
	};
}

export function builtInMentionItems(): MentionItem[] {
	return [
		{ kind: 'codebase', label: 'Codebase', insert: 'codebase', detail: 'Retrieve relevant snippets' },
		{ kind: 'web', label: 'Web', insert: 'web', detail: 'Search the web this turn' },
		{ kind: 'selection', label: 'Selection', insert: 'selection', detail: 'Active editor selection' },
	];
}

/**
 * Filter open tabs + builtins by the query after @.
 * Open-tab paths are offered as file items.
 */
export function filterMentionItems(
	query: string,
	openPaths: string[],
	extra: MentionItem[] = []
): MentionItem[] {
	const q = String(query || '').toLowerCase();
	const fromTabs: MentionItem[] = openPaths
		.map(p => p.replace(/\\/g, '/').replace(/^\.\//, ''))
		.filter(Boolean)
		.map(p => ({
			kind: 'file' as const,
			label: p.split('/').pop() || p,
			insert: p,
			path: p,
			detail: p,
		}));
	const folderHints: MentionItem[] = [];
	for (const p of fromTabs) {
		const parts = (p.path || '').split('/');
		if (parts.length > 1) {
			const folder = parts.slice(0, -1).join('/');
			if (folder && !folderHints.some(f => f.path === folder)) {
				folderHints.push({
					kind: 'folder',
					label: folder.split('/').pop() || folder,
					insert: folder + '/',
					path: folder,
					detail: 'Folder (up to ' + FOLDER_FILE_CAP + ' files)',
				});
			}
		}
	}
	const all = [...fromTabs, ...folderHints, ...builtInMentionItems(), ...extra];
	if (!q) return all.slice(0, 20);
	return all
		.filter(item => {
			const hay = `${item.label} ${item.insert} ${item.path || ''} ${item.detail || ''}`.toLowerCase();
			return hay.includes(q);
		})
		.slice(0, 20);
}

export function folderFileCap(): number {
	return FOLDER_FILE_CAP;
}

/** Replace the @token with a readable marker and describe host follow-up. */
export function applyMentionChoice(
	text: string,
	query: MentionQuery,
	item: MentionItem
): MentionChoiceResult {
	const before = text.slice(0, query.atIndex);
	const after = text.slice(query.endIndex);
	const token = `@${item.insert}`;
	const next = `${before}${token}${after.startsWith(' ') || after.startsWith('\n') || !after ? after : ' ' + after}`;

	if (item.kind === 'file' || item.kind === 'folder' || item.kind === 'selection') {
		return {
			text: next,
			attachmentHint: {
				kind: item.kind,
				label: item.label,
				path: item.path,
			},
		};
	}
	if (item.kind === 'codebase') {
		return {
			text: next,
			instruction:
				'Use retrieve (and search if needed) against the workspace index for this turn before answering.',
		};
	}
	if (item.kind === 'web') {
		return {
			text: next,
			instruction: 'Use web_search this turn when external facts are needed.',
		};
	}
	if (item.kind === 'note') {
		return {
			text: next,
			instruction: `Include workspace note "${item.path || item.insert}" in context for this turn.`,
		};
	}
	return { text: next };
}

/** True when a mention kind must not become a PendingAttachment. */
export function mentionIsInstructionOnly(kind: MentionKind): boolean {
	return kind === 'codebase' || kind === 'web' || kind === 'note';
}

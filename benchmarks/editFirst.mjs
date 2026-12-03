/**
 * edit-first metric for headless bench runs.
 *
 * `editFirstStep` is the 1-based index, among the tool calls of the turn, of the first
 * call that changed the workspace through a file mutation tool. A run with no such call
 * gets `null`.
 *
 * Counting rules (kept in one place so the bench and its tests agree):
 * - Only `kind === 'tool'` activities count. Checkpoints, context rows and protocol rows do not.
 * - A call emits a `running` row and then a completion row (`ok` / `failed`) with the same
 *   toolCallId. Only the completion row is a call here; the `running` row is skipped so one call is
 *   one index. (`steps` in the headless result counts both rows; this index does not.)
 * - A mutation is a completion row for write, edit, apply_patch, delete or rename. A failed or
 *   refused call still counts as the call that was made, so it can be the first mutation.
 * - shell and dotnet can change files but are not file-edit tools, so they are not mutations here.
 */

export const EDIT_FIRST_TOOLS = Object.freeze(['write', 'edit', 'apply_patch', 'delete', 'rename']);

const MUTATION_SET = new Set(EDIT_FIRST_TOOLS);

/**
 * @param {Array<{ kind?: string, tool?: string, toolStatus?: string, success?: boolean }>} activities
 * @returns {number | null}
 */
export function computeEditFirstStep(activities) {
	if (!Array.isArray(activities)) return null;
	let index = 0;
	for (const a of activities) {
		if (!a || a.kind !== 'tool') continue;
		if (a.toolStatus === 'running') continue;
		index += 1;
		if (a.tool && MUTATION_SET.has(a.tool)) return index;
	}
	return null;
}

/**
 * Stable English labels for tool failures the model (and thrash metrics) can
 * count without grepping locale-specific stderr. Keep the set small and closed.
 */
export type ToolFailureKind =
	| 'command_not_found'
	| 'edit_not_found'
	| 'already_applied'
	| 'timeout'
	| 'mcp_failed';

const KIND_RE = /^kind:\s*([a-z_]+)\s*$/im;

export function kindLine(kind: ToolFailureKind): string {
	return `kind: ${kind}`;
}

/** Append `kind: …` once if missing. */
export function appendKindLine(output: string, kind: ToolFailureKind): string {
	const body = String(output ?? '');
	if (KIND_RE.test(body)) return body;
	const trimmed = body.replace(/\s+$/, '');
	return trimmed ? `${trimmed}\n${kindLine(kind)}` : kindLine(kind);
}

export function parseKindLine(output: string): ToolFailureKind | undefined {
	const m = KIND_RE.exec(String(output ?? ''));
	if (!m) return undefined;
	const k = m[1] as ToolFailureKind;
	switch (k) {
		case 'command_not_found':
		case 'edit_not_found':
		case 'already_applied':
		case 'timeout':
		case 'mcp_failed':
			return k;
		default:
			return undefined;
	}
}

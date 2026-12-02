/**
 * Drop a trailing harness footer (`---` then Oracle / Note / Actions / Checkpoint).
 * Earlier rules, and a rule that introduces headings or prose, stay in the answer.
 * The body stays self-contained: the chat webview embeds this function via toString().
 */
export function stripOperationalFooter(raw: string): string {
	const operationalFooter =
		/^(?:Oracle: build\/test is still red\b|Note: this workspace has no automated verification\b|Note: no build\/test was verified\b|Actions:\s|Checkpoints\b|### Checkpoint\b)/i;
	const text = String(raw ?? '').replace(/\r\n/g, '\n');
	const marker = '\n\n---\n';
	let cut = -1;
	let from = 0;
	while (from < text.length) {
		const at = text.indexOf(marker, from);
		if (at < 0) break;
		const after = text.slice(at + marker.length).trim();
		if (operationalFooter.test(after)) cut = at;
		from = at + marker.length;
	}
	if (cut < 0) return text;
	return text.slice(0, cut).trimEnd();
}

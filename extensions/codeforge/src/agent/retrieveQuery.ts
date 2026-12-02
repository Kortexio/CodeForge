/**
 * Prefer a clipped tool-error symptom over the raw task when retrieving.
 * Pure (no vscode) so selftests and the loop can share it.
 */
export function retrieveQueryForTask(task: string, symptom?: string): string {
	const s = String(symptom ?? '').trim();
	if (s.length >= 8) return s.slice(0, 400);
	return task.trim().slice(0, 400);
}

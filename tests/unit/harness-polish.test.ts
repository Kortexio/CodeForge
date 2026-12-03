/**
 * Two harness polishes from a weak-model audit:
 * a small clipped tail stays in the tool result, and update_status does not
 * store paths the turn neither touched nor has on disk.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { clipToolOutput } from '../../extensions/codeforge/src/agent/clip';
import { loadProjectStatus, retainStatusFiles, saveProjectStatus } from '../../extensions/codeforge/src/agent/projectStatus';
import { CLIP_SLACK_CHARS, clipWithSpill } from '../../extensions/codeforge/src/agent/toolOutputSpill';

describe('small tool-result overflow', () => {
	it('returns the whole text when the tail is within the slack and does not spill', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-slack-'));
		const max = 400;
		const text = 'line\n'.repeat(Math.ceil((max + CLIP_SLACK_CHARS) / 5));
		const whole = text.slice(0, max + CLIP_SLACK_CHARS);
		const kept = await clipWithSpill(root, 'read', whole, max, clipToolOutput);
		expect(kept).toBe(whole);
		expect(kept).not.toMatch(/full output saved to/i);
		expect(fs.existsSync(path.join(root, '.CodeForge', 'tool-output'))).toBe(false);
		fs.rmSync(root, { recursive: true, force: true });
	});

	it('still spills when the overflow is past the slack', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-slack-'));
		const max = 400;
		const text = 'z'.repeat(max + CLIP_SLACK_CHARS + 50);
		const clipped = await clipWithSpill(root, 'shell', text, max, clipToolOutput);
		expect(clipped.length).toBeLessThan(text.length);
		expect(clipped).toMatch(/full output saved to/i);
		expect(clipped).toMatch(/clipped:/);
		fs.rmSync(root, { recursive: true, force: true });
	});
});

describe('update_status file list', () => {
	it('keeps a file that exists or that this turn touched, and drops the rest', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-status-files-'));
		fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
		fs.writeFileSync(path.join(root, 'docs', 'ide-readiness.md'), '# doc\n', 'utf8');

		const kept = await retainStatusFiles(
			root,
			[
				'docs/ide-readiness.md',
				'src/agent/turnRunner.ts',
				'notes/planned.md',
				'C:/Windows/system32/cmd.exe',
				'../outside.txt',
			],
			['notes/planned.md']
		);
		expect(kept).toEqual(['docs/ide-readiness.md', 'notes/planned.md']);

		await saveProjectStatus(root, {
			objective: 'Audit',
			stoppedAt: 'Checked the doc',
			next: '',
			files: kept,
		});
		const stored = await loadProjectStatus(root);
		expect(stored?.current.files).toEqual(['docs/ide-readiness.md', 'notes/planned.md']);
		expect(stored?.current.stoppedAt).toBe('Checked the doc');
		fs.rmSync(root, { recursive: true, force: true });
	});

	it('drops every unverified path when the turn touched nothing and the names are missing', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-status-files-'));
		const kept = await retainStatusFiles(root, ['src/agent/loop.ts', 'src/chat/chatPanel.ts']);
		expect(kept).toEqual([]);
		fs.rmSync(root, { recursive: true, force: true });
	});
});

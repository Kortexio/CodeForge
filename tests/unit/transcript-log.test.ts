import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { formatCheckpointUserMessage } from '../../extensions/codeforge/src/agent/structuredCompaction';
import {
	appendTranscript,
	removeTranscript,
	transcriptPath,
	transcriptUsageBlock,
} from '../../extensions/codeforge/src/agent/transcriptLog';
import { homeRoot } from '../../extensions/codeforge/src/storage/paths';

describe('transcript log', () => {
	const prev = process.env.CODEFORGE_HOME;
	let home = '';
	let workspace = '';

	beforeEach(() => {
		home = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-home-'));
		workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-ws-'));
		process.env.CODEFORGE_HOME = home;
	});

	afterEach(() => {
		if (prev === undefined) delete process.env.CODEFORGE_HOME;
		else process.env.CODEFORGE_HOME = prev;
		fs.rmSync(home, { recursive: true, force: true });
		fs.rmSync(workspace, { recursive: true, force: true });
	});

	it('appends tool lines and the compaction hint points at the file', async () => {
		expect(homeRoot()).toBe(home);
		await appendTranscript(workspace, 'sess-1', {
			type: 'user',
			text: 'fix the dodge line',
			at: '2026-12-06T16:00:00.000Z',
		});
		await appendTranscript(workspace, 'sess-1', {
			type: 'tool_call',
			name: 'edit',
			arguments: { path: 'src/game/ai.ts', old_string: 'x'.repeat(800) },
			at: '2026-12-06T16:00:01.000Z',
		});
		await appendTranscript(workspace, 'sess-1', {
			type: 'tool_result',
			name: 'edit',
			output: `edited\nfull: ${'y'.repeat(5000)}\n.CodeForge/tool-output/abc.txt`,
			at: '2026-12-06T16:00:02.000Z',
		});
		const file = transcriptPath(workspace, 'sess-1');
		const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map(l => JSON.parse(l) as { type: string; output?: string; spill?: string; arguments?: { old_string?: string } });
		expect(lines.map(l => l.type)).toEqual(['user', 'tool_call', 'tool_result']);
		expect(lines[1].arguments?.old_string?.endsWith('…')).toBe(true);
		expect((lines[2].output ?? '').length).toBeLessThanOrEqual(4001);
		expect(lines[2].spill).toContain('tool-output');

		const checkpoint = formatCheckpointUserMessage('## Objective\n- x\n## Work State\n## Next Move\n1. y', undefined, file);
		expect(checkpoint).toContain(`Full transcript: ${file}`);
		expect(checkpoint).toContain('Do not read the whole file');
		expect(transcriptUsageBlock(file)).toContain('rewind');

		await appendTranscript(workspace, 'sess-1.sub-1', {
			type: 'user',
			text: 'sub',
			at: '2026-12-06T16:00:03.000Z',
		});
		await removeTranscript(workspace, 'sess-1');
		expect(fs.existsSync(file)).toBe(false);
		expect(fs.existsSync(transcriptPath(workspace, 'sess-1.sub-1'))).toBe(false);
	});

	it('records a rewind and a fork without copying the source file', async () => {
		await appendTranscript(workspace, 'parent', {
			type: 'user',
			text: 'original',
			at: '2026-12-06T16:00:00.000Z',
		});
		await appendTranscript(workspace, 'parent', {
			type: 'rewind',
			toMessageIndex: 2,
			at: '2026-12-06T16:01:00.000Z',
		});
		await appendTranscript(workspace, 'child', {
			type: 'forked_from',
			path: transcriptPath(workspace, 'parent'),
			at: '2026-12-06T16:02:00.000Z',
		});
		const parent = fs.readFileSync(transcriptPath(workspace, 'parent'), 'utf8');
		const child = fs.readFileSync(transcriptPath(workspace, 'child'), 'utf8');
		expect(parent).toContain('"type":"rewind"');
		expect(parent).toContain('"toMessageIndex":2');
		expect(child).toContain('forked_from');
		expect(child).not.toContain('original');
	});
});

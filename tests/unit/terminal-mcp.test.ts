import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { publishMcpDescriptors } from '../../extensions/codeforge/src/agent/mcpDescriptors';
import { terminalSnapshotPath, writeTerminalSnapshot } from '../../extensions/codeforge/src/agent/terminalSnapshots';

describe('terminal snapshots and mcp descriptors', () => {
	const prev = process.env.CODEFORGE_HOME;
	let home = '';

	beforeEach(() => {
		home = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-term-'));
		process.env.CODEFORGE_HOME = home;
	});

	afterEach(() => {
		if (prev === undefined) delete process.env.CODEFORGE_HOME;
		else process.env.CODEFORGE_HOME = prev;
		fs.rmSync(home, { recursive: true, force: true });
	});

	it('writes the exit code and drops a removed mcp server', async () => {
		const root = path.join(home, 'ws');
		writeTerminalSnapshot({
			workspaceRoot: root,
			id: 'job-1',
			pid: 42,
			cwd: root,
			command: 'npm test',
			started: '2026-12-06T00:00:00.000Z',
			exitCode: 0,
			running: false,
			output: 'ok',
		});
		const text = fs.readFileSync(terminalSnapshotPath(root, 'job-1'), 'utf8');
		expect(text).toContain('exit_code: 0');
		expect(text).toContain('pid: 42');
		expect(text).toContain('ok');

		await publishMcpDescriptors([
			{ server: 'alpha', name: 'ping', description: 'Ping', inputSchema: { type: 'object', properties: {} } },
			{ server: 'beta', name: 'pong', description: 'Pong', inputSchema: { type: 'object' } },
		]);
		const mcps = path.join(home, 'ai', 'mcps');
		const ping = JSON.parse(fs.readFileSync(path.join(mcps, 'alpha', 'ping.json'), 'utf8'));
		expect(ping.name).toBe('ping');
		expect(ping.inputSchema.type).toBe('object');
		expect(ping.env).toBeUndefined();
		expect(fs.existsSync(path.join(mcps, 'beta', 'SERVER.md'))).toBe(true);
		await publishMcpDescriptors([
			{ server: 'alpha', name: 'ping', description: 'Ping', inputSchema: { type: 'object' } },
		]);
		expect(fs.existsSync(path.join(mcps, 'beta'))).toBe(false);
	});
});

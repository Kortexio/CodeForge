import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';

const scriptUrl = pathToFileURL(path.resolve(__dirname, '../../scripts/strip-vendor.mjs')).href;

type StripResult = {
	deleted: string[];
	importsRemoved: number;
	editsApplied: string[];
	errors: string[];
};

function runInModule(body: string, root: string): { status: number | null; stdout: string; stderr: string } {
	const result = spawnSync(process.execPath, ['--input-type=module', '-e', body, root], { encoding: 'utf8' });
	return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function strip(root: string, edits?: Array<{ file: string; from: string; to: string }>): StripResult {
	const body = `
		import { stripVendor } from ${JSON.stringify(scriptUrl)};
		const edits = ${JSON.stringify(edits ?? null)};
		const result = edits ? stripVendor(process.argv[1], edits) : stripVendor(process.argv[1]);
		process.stdout.write(JSON.stringify(result));
	`;
	const result = runInModule(body, root);
	if (result.status !== 0) {
		throw new Error(result.stderr || result.stdout);
	}
	return JSON.parse(result.stdout) as StripResult;
}

describe('strip-vendor', () => {
	it('lists the Agent Host runtime, Copilot, Copilot sessions and chat setup', () => {
		const body = `
			import { DELETE_PATHS } from ${JSON.stringify(scriptUrl)};
			process.stdout.write(DELETE_PATHS.join('\\n'));
		`;
		const result = runInModule(body, '.');
		expect(result.status).toBe(0);
		expect(result.stdout).toContain('src/vs/platform/agentHost/');
		expect(result.stdout).toContain('extensions/copilot');
		expect(result.stdout).toContain('copilotChatSessions');
		expect(result.stdout).toContain('chatSetup');
	});

	it('deletes listed paths, drops imports, and is idempotent', () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-strip-'));
		const goneDir = path.join(root, 'src', 'vs', 'platform', 'agentHost', 'node');
		fs.mkdirSync(goneDir, { recursive: true });
		fs.writeFileSync(path.join(goneDir, 'gone.ts'), 'export const x = 1;\n');
		const keeper = path.join(root, 'src', 'keep.ts');
		fs.writeFileSync(
			keeper,
			"import { x } from './vs/platform/agentHost/node/gone.js';\nexport const y = 1;\n"
		);

		const first = strip(root);
		expect(first.deleted.some((p) => p.includes('agentHost/node'))).toBe(true);
		expect(fs.existsSync(path.join(goneDir, 'gone.ts'))).toBe(false);
		expect(fs.readFileSync(keeper, 'utf8')).not.toContain('agentHost');
		expect(first.importsRemoved).toBe(1);

		const second = strip(root);
		expect(second.deleted).toEqual([]);
		expect(second.importsRemoved).toBe(0);
		expect(second.errors).toEqual([]);
	});

	it('reports a missing anchor instead of skipping it', () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-strip-anchor-'));
		fs.mkdirSync(path.join(root, 'src'), { recursive: true });
		fs.writeFileSync(path.join(root, 'src', 'keep.ts'), 'export const value = 1;\n');

		const result = strip(root, [
			{ file: 'src/keep.ts', from: 'THIS ANCHOR IS ABSENT', to: 'export const value = 2;\n' },
		]);
		expect(result.errors.length).toBe(1);
		expect(result.errors[0]).toContain('anchor not found');
		expect(fs.readFileSync(path.join(root, 'src', 'keep.ts'), 'utf8')).toContain('export const value = 1;');
	});
});

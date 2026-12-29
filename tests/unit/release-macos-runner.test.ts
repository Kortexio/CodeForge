import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { pathToFileURL } from 'url';

describe('Release macOS runner recovery', () => {
	const root = path.resolve(__dirname, '../..');
	const script = pathToFileURL(path.resolve(root, 'scripts/release-macos-runner.mjs')).href;

	function runEval(source: string) {
		return spawnSync(process.execPath, ['--input-type=module', '-e', source], {
			encoding: 'utf8',
		});
	}

	it('treats last night\'s cancelled arm64 job as a missing runner', () => {
		const result = runEval(`
			import { jobNeverGotRunner, shouldRetryRelease } from ${JSON.stringify(script)};
			const lost = {
				name: 'macos (arm64, macos-latest)',
				conclusion: 'cancelled',
				runner_id: 0,
				runner_name: '',
				steps: [],
			};
			const built = {
				name: 'macos (x64, macos-15-intel)',
				conclusion: 'success',
				runner_id: 1000001116,
				runner_name: 'GitHub Actions 1000001116',
				steps: [{ name: 'Checkout' }],
			};
			if (!jobNeverGotRunner(lost)) throw new Error('cancelled job with no runner must count as missing');
			if (jobNeverGotRunner(built)) throw new Error('successful Intel job must not count as missing');
			if (!shouldRetryRelease({ jobs: [lost, built], runAttempt: 1 })) {
				throw new Error('first failed Release with a missing runner must retry');
			}
			if (shouldRetryRelease({ jobs: [lost, built], runAttempt: 4 })) {
				throw new Error('retry must stop at the attempt cap');
			}
			if (shouldRetryRelease({ jobs: [built], runAttempt: 1 })) {
				throw new Error('a real packaging failure must not retry');
			}
		`);
		expect(result.status).toBe(0);
		expect(result.stderr).toBe('');
	});

	it('waits until the CI macOS job for this commit has completed', () => {
		const result = runEval(`
			import { waitForCiMacos } from ${JSON.stringify(script)};
			let polls = 0;
			const fetchJson = async (pathname) => {
				if (pathname.includes('/actions/workflows/ci.yml/runs')) {
					return { workflow_runs: [{ id: 99 }] };
				}
				polls += 1;
				if (polls === 1) {
					return { jobs: [{ name: 'build (macos-latest, 24.x)', status: 'in_progress' }] };
				}
				return { jobs: [{ name: 'build (macos-latest, 24.x)', status: 'completed', conclusion: 'success' }] };
			};
			const outcome = await waitForCiMacos({
				repo: 'Kortexio/CodeForge',
				sha: 'abc123',
				timeoutMs: 1000,
				pollMs: 1,
				fetchJson,
				sleepFn: async () => {},
			});
			if (!outcome.waited || outcome.conclusion !== 'success') {
				throw new Error('wait must finish only after the CI macOS job completes');
			}
			if (polls < 2) throw new Error('wait must poll until the CI macOS job completes');
		`);
		expect(result.status).toBe(0);
		expect(result.stderr).toBe('');
	});

	it('retries a Release only when a job never received a runner', () => {
		const result = runEval(`
			import { retryReleaseIfRunnerMissing } from ${JSON.stringify(script)};
			const reruns = [];
			const lost = await retryReleaseIfRunnerMissing({
				repo: 'Kortexio/CodeForge',
				runId: '52443833331',
				runAttempt: 1,
				delayMs: 0,
				fetchJson: async () => ({
					jobs: [{
						name: 'macos (arm64, macos-latest)',
						conclusion: 'cancelled',
						runner_id: 0,
						runner_name: '',
						steps: [],
					}],
				}),
				sleepFn: async () => {},
				rerun: (repo, runId) => { reruns.push(repo + ':' + runId); },
			});
			if (!lost.retried || reruns.join() !== 'Kortexio/CodeForge:52443833331') {
				throw new Error('missing runner must re-run the failed Release jobs');
			}

			const realFail = await retryReleaseIfRunnerMissing({
				repo: 'Kortexio/CodeForge',
				runId: '1',
				runAttempt: 1,
				delayMs: 0,
				fetchJson: async () => ({
					jobs: [{
						name: 'windows',
						conclusion: 'failure',
						runner_id: 7,
						runner_name: 'GitHub Actions 7',
						steps: [{ name: 'Package Windows (portable + installer)' }],
					}],
				}),
				sleepFn: async () => {},
				rerun: () => { throw new Error('must not rerun a real packaging failure'); },
			});
			if (realFail.retried) throw new Error('real packaging failure must not retry');
		`);
		expect(result.status).toBe(0);
		expect(result.stderr).toBe('');
	});

	it('release workflow waits for CI macOS on master and retries a missing runner', () => {
		const release = fs.readFileSync(path.join(root, '.github/workflows/release.yml'), 'utf8');
		const retry = fs.readFileSync(path.join(root, '.github/workflows/release-retry.yml'), 'utf8');
		expect(release).toMatch(/wait-for-ci-macos/);
		expect(release).toMatch(/scripts\/release-macos-runner\.mjs wait-ci/);
		expect(release).toMatch(/needs:\s*\[wait-for-ci-macos\]/);
		expect(release).toMatch(/needs:\s*\[windows,\s*linux,\s*macos\]/);
		expect(retry).toMatch(/workflows:\s*\[Release\]/);
		expect(retry).toMatch(/scripts\/release-macos-runner\.mjs retry/);
		expect(retry).toMatch(/actions:\s*write/);
		expect(retry).toMatch(/run_attempt/);
		const ciRetry = fs.readFileSync(path.join(root, '.github/workflows/ci-retry.yml'), 'utf8');
		expect(ciRetry).toMatch(/workflows:\s*\[CI\]/);
		expect(ciRetry).toMatch(/scripts\/release-macos-runner\.mjs retry/);
		expect(ciRetry).toMatch(/actions:\s*write/);
	});
});

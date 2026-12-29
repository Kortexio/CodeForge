/**
 * Keep the Release macOS arm64 job from dying when GitHub never assigns a runner.
 *
 * On a master push, CI and Release both request macos-latest. GitHub cancels a
 * hosted job after about 15 minutes if no runner is acquired. This script:
 *   wait-ci  — wait until the CI macOS job for this commit finishes
 *   retry    — re-run a failed CI or Release run when a job was cancelled with no runner
 *
 * Usage:
 *   node scripts/release-macos-runner.mjs wait-ci
 *   node scripts/release-macos-runner.mjs retry --run-id 123 --attempt 1
 */

import { spawnSync } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';

export const MAX_RELEASE_ATTEMPTS = 4;
export const WAIT_CI_TIMEOUT_MS = 25 * 60 * 1000;
export const WAIT_CI_POLL_MS = 20 * 1000;
export const RETRY_DELAY_MS = 90 * 1000;

export function jobNeverGotRunner(job) {
	if (!job || typeof job !== 'object') {
		return false;
	}
	const conclusion = String(job.conclusion ?? '');
	if (conclusion !== 'cancelled' && conclusion !== 'failure') {
		return false;
	}
	const runnerName = String(job.runner_name ?? '').trim();
	const runnerId = Number(job.runner_id ?? 0);
	const steps = Array.isArray(job.steps) ? job.steps : [];
	return runnerName === '' && runnerId === 0 && steps.length === 0;
}

export function shouldRetryRelease({ jobs, runAttempt, maxAttempts = MAX_RELEASE_ATTEMPTS }) {
	const attempt = Number(runAttempt);
	if (!Number.isInteger(attempt) || attempt < 1 || attempt >= maxAttempts) {
		return false;
	}
	return (jobs ?? []).some((job) => jobNeverGotRunner(job));
}

export function ciMacosJob(jobs) {
	return (jobs ?? []).find((job) => /macos/i.test(String(job?.name ?? '')));
}

export function ciMacosJobFinished(jobs) {
	const job = ciMacosJob(jobs);
	return Boolean(job && String(job.status) === 'completed');
}

function requireEnv(name) {
	const value = String(process.env[name] ?? '').trim();
	if (!value) {
		throw new Error(`${name} is required`);
	}
	return value;
}

function githubToken() {
	return requireEnv(process.env.GITHUB_TOKEN ? 'GITHUB_TOKEN' : 'GH_TOKEN');
}

async function githubJson(pathname) {
	const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
	if (!token) {
		throw new Error('GITHUB_TOKEN or GH_TOKEN is required');
	}
	const response = await fetch(`https://api.github.com${pathname}`, {
		headers: {
			Accept: 'application/vnd.github+json',
			Authorization: `Bearer ${token}`,
			'X-GitHub-Api-Version': '2022-11-28',
			'User-Agent': 'codeforge-release',
		},
	});
	if (!response.ok) {
		const body = await response.text();
		throw new Error(`GitHub API ${pathname} failed: ${response.status} ${body}`);
	}
	return response.json();
}

function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitForCiMacos({
	repo = process.env.GITHUB_REPOSITORY,
	sha = process.env.GITHUB_SHA,
	timeoutMs = WAIT_CI_TIMEOUT_MS,
	pollMs = WAIT_CI_POLL_MS,
	now = () => Date.now(),
	fetchJson = githubJson,
	sleepFn = sleep,
} = {}) {
	if (!repo) {
		throw new Error('GITHUB_REPOSITORY is required');
	}
	if (!sha) {
		throw new Error('GITHUB_SHA is required');
	}

	const deadline = now() + timeoutMs;
	while (now() < deadline) {
		const runs = await fetchJson(
			`/repos/${repo}/actions/workflows/ci.yml/runs?head_sha=${encodeURIComponent(sha)}&event=push&per_page=10`,
		);
		const run = (runs.workflow_runs ?? [])[0];
		if (run?.id) {
			const payload = await fetchJson(`/repos/${repo}/actions/runs/${run.id}/jobs?per_page=50`);
			if (ciMacosJobFinished(payload.jobs)) {
				const job = ciMacosJob(payload.jobs);
				console.log(`CI macOS job finished: ${job.name} (${job.conclusion})`);
				return { waited: true, conclusion: job.conclusion };
			}
			console.log(`Waiting for CI macOS job on run ${run.id}`);
		} else {
			console.log(`Waiting for CI run of ${sha}`);
		}
		await sleepFn(pollMs);
	}

	console.log('CI macOS job did not finish before the wait timeout; continuing Release');
	return { waited: false, conclusion: null };
}

function parseRetryArgs(argv) {
	const runIdFlag = argv.indexOf('--run-id');
	const attemptFlag = argv.indexOf('--attempt');
	const runId = runIdFlag >= 0 ? argv[runIdFlag + 1] : process.env.RELEASE_RUN_ID;
	const attempt = attemptFlag >= 0 ? argv[attemptFlag + 1] : process.env.RELEASE_RUN_ATTEMPT;
	if (!runId) {
		throw new Error('--run-id is required');
	}
	if (!attempt) {
		throw new Error('--attempt is required');
	}
	return { runId: String(runId), attempt: Number(attempt) };
}

function rerunFailedJobs(repo, runId) {
	const result = spawnSync('gh', ['run', 'rerun', String(runId), '--failed', '--repo', repo], {
		encoding: 'utf8',
		env: process.env,
	});
	if (result.status !== 0) {
		throw new Error(result.stderr || result.stdout || `gh run rerun failed with ${result.status}`);
	}
}

export async function retryReleaseIfRunnerMissing({
	repo = process.env.GITHUB_REPOSITORY,
	runId,
	runAttempt,
	maxAttempts = MAX_RELEASE_ATTEMPTS,
	delayMs = RETRY_DELAY_MS,
	fetchJson = githubJson,
	sleepFn = sleep,
	rerun = rerunFailedJobs,
} = {}) {
	if (!repo) {
		throw new Error('GITHUB_REPOSITORY is required');
	}
	const payload = await fetchJson(`/repos/${repo}/actions/runs/${runId}/jobs?filter=latest&per_page=50`);
	const jobs = payload.jobs ?? [];
	if (!shouldRetryRelease({ jobs, runAttempt, maxAttempts })) {
		console.log('Workflow did not fail because a hosted runner was missing; no retry');
		return { retried: false };
	}

	console.log(
		`Run ${runId} attempt ${runAttempt} lost a hosted runner; retrying failed jobs in ${delayMs}ms`,
	);
	await sleepFn(delayMs);
	rerun(repo, runId);
	return { retried: true };
}

async function main(argv = process.argv.slice(2)) {
	const command = argv[0];
	if (command === 'wait-ci') {
		githubToken();
		await waitForCiMacos();
		return;
	}
	if (command === 'retry') {
		githubToken();
		const { runId, attempt } = parseRetryArgs(argv);
		await retryReleaseIfRunnerMissing({ runId, runAttempt: attempt });
		return;
	}
	throw new Error('Usage: node scripts/release-macos-runner.mjs wait-ci|retry');
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
	main().catch((err) => {
		console.error(err.message || err);
		process.exit(1);
	});
}

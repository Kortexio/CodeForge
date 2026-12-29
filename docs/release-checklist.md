# Release checklist

Do not ship with stubs, fake Pass results, or intent enrichers.

## Before tagging

1. `npm run verify` — build extensions + unit tests. Check the test count; `--passWithNoTests` can hide an empty run.
2. `npx jest --config tests/unit/jest.config.js harness-score-gates --runInBand` — especially `does not record a program the shell cannot find` on a localized Windows if available.
3. Selftests that guard new mechanisms (from `extensions/codeforge`):
   - `src/agent/toolFailureKind.selftest.ts`
   - `src/agent/exploreCap.selftest.ts`
   - `src/sandbox/consoleDecode.selftest.ts`
   - `src/agent/protocolTelemetry.selftest.ts`
4. `npm run lint` (or `lint:fix` if fixing). Do not raise `--max-warnings`.
5. Smoke the packaged app path you ship (`vscode:package:*` / installer script for the target OS).
6. Confirm root `package.json` and `extensions/codeforge/package.json` match the release notes under `docs/releases/`. `product.json` has no product version field.
7. Update `docs/architecture.md`, `docs/harness-models.md`, `docs/code-oss-integration.md`, and this checklist when the release changes those surfaces.
8. Restore `extensions/codeforge/resources/calibrate-bench/.packaged` if `verify` rewrote only the timestamp.

## After install smoke

- Open folder → chat with a calibrated model → one edit → Review / Undo pending edits.
- Confirm index badge is non-zero after open (lexical at least).
- MCP failures show `kind: mcp_failed` instead of a silent empty tool list.
- Confirm the Windows zip and installer contain Playwright Chromium.

## Publish

- Tag `v<version>` only after the notes and version bumps are on `master`.
- GitHub Release assets: `CodeForge-Setup-<ver>-win32-x64.exe`, `CodeForge-<ver>-win32-x64.zip`, `CodeForge-<ver>-linux-amd64.deb`, `CodeForge-<ver>-linux-x64.tar.gz`, `CodeForge-<ver>-linux-x64.zip`, `CodeForge-<ver>-darwin-arm64.dmg`, `CodeForge-<ver>-darwin-arm64.zip`, `CodeForge-<ver>-darwin-x64.dmg`, `CodeForge-<ver>-darwin-x64.zip`, `DISTRIBUTION.txt`, `README.txt`, `README-linux.txt`, `README-macos-arm64.txt`, `README-macos-x64.txt`.
- Do not announce a version whose GitHub Release is missing.
- A push to `master` also runs `.github/workflows/release.yml`, which rebuilds Windows, Linux, and macOS assets for the current `package.json` version. Publish waits for every job.
- On a `master` push, Release waits for the CI macOS job of the same commit before requesting `macos-latest`, so the two workflows do not compete for one hosted Mac.
- If GitHub cancels a Release job that never received a runner, `.github/workflows/release-retry.yml` re-runs the failed jobs, up to four attempts.
- If GitHub cancels a CI job that never received a runner, `.github/workflows/ci-retry.yml` re-runs the failed jobs, up to four attempts.
- `vscode:setup` on Release jobs sets `GITHUB_TOKEN` so `@vscode/ripgrep` can download its binary without hitting the unauthenticated GitHub API 403.
- Publish uploads one Release asset at a time with `scripts/publish-github-release.mjs` (`gh release upload --clobber`, timeout, retries). It fails if a required asset is missing or the remote size does not match.

## Update channel

- Windows / macOS / Linux package scripts live in root `package.json` (`vscode:package:*`, `installer:win`).
- Prefer signed builds when distributing outside the team.
- On Windows, Inno Setup fails when a Playwright path exceeds 260 characters. Rebuild the installer from a shorter source path.

## Summary of this file (quick reference)

- **What it is:** the pre-tag / post-install / publish checklist for shipping CodeForge.
- **Hard rule:** no stubs, fake Pass results, or intent enrichers in the build.
- **Gate order:** verify → harness-score-gates jest → four selftests → lint → packaged-app smoke → version / notes match → docs match the release.
- **Post-install checks:** chat+edit+undo flow, non-zero index badge, `kind: mcp_failed` on MCP failures, Playwright in the Windows package.
- **Publish:** tag and GitHub Release first; announce only after the download URL works.

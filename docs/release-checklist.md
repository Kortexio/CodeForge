# Release checklist

Do not ship with stubs, fake Pass results, or intent enrichers (see `.cursor/rules/`).

## Before tagging

1. `npm run verify` — build extensions + unit tests.
2. `npx jest --config tests/unit/jest.config.js harness-score-gates --runInBand` — especially `does not record a program the shell cannot find` on a localized Windows if available.
3. Selftests that guard new mechanisms (from `extensions/codeforge`):
   - `src/agent/toolFailureKind.selftest.ts`
   - `src/agent/exploreCap.selftest.ts`
   - `src/sandbox/consoleDecode.selftest.ts`
   - `src/agent/protocolTelemetry.selftest.ts`
4. `npm run lint` (or `lint:fix` if fixing).
5. Smoke the packaged app path you ship (`vscode:package:*` / installer script for the target OS).
6. Confirm `product.json` / version bump match the release notes under `docs/releases/`.

## After install smoke

- Open folder → chat with a calibrated model → one edit → Review / Undo pending edits.
- Confirm index badge is non-zero after open (lexical at least).
- MCP failures show `kind: mcp_failed` instead of a silent empty tool list.

## Update channel

- Windows / macOS / Linux package scripts live in root `package.json` (`vscode:package:*`, `installer:win`).
- Prefer signed builds when distributing outside the team.

## Summary of this file (quick reference)

- **What it is:** the pre-tag / post-install / update-channel checklist for shipping CodeForge.
- **Hard rule:** no stubs, fake Pass results, or intent enrichers in the build.
- **Gate order:** verify → harness-score-gates jest → four selftests → lint → packaged-app smoke → version/product.json match.
- **Post-install checks:** chat+edit+undo flow, non-zero index badge, `kind: mcp_failed` on MCP failures.

# AGENTS.md — CodeForge

Guidance for AI coding agents working in this repository. Read this before making changes.

## Project overview

**CodeForge** is an open-source (MIT), model-independent, agentic coding IDE built on a fork of Microsoft's Code-OSS (VS Code). It ships two things that must stay in sync:

1. **The CodeForge extension** (`extensions/codeforge/`) — the AI agent harness: tool schemas, model adapters, verification loop, permissions, memory, skills, MCP, slash commands.
2. **The IDE shell** (`vscode/`) — a vendored VS Code fork, branded and patched to embed the extension as a first-class surface.

The product thesis is *the contract around the model*: tool schemas, recovery for weak/local models, verification, and an adaptive harness — not the model name. Changes that weaken honest failure reporting (stuck / truncated / red oracle painted as success) are regressions, not improvements.

Current version: `0.3.5`. Release notes live in `docs/releases/`.

## Stack

| Layer | Technology |
|---|---|
| Language | TypeScript (strict-ish), Node.js ESM scripts (`.mjs`) |
| Runtime | Node `>= 22.5.0` (enforced in `engines`) |
| Extension | VS Code Extension API, bundled with its own `npm` install under `extensions/codeforge/` |
| IDE fork | Code-OSS in `vscode/` (npm workspaces, gulp-based build) |
| Unit tests | Jest — `tests/unit/jest.config.js` |
| Integration tests | Jest — `tests/integration/jest.config.js` |
| E2E tests | Playwright — `playwright.config.ts` |
| Lint / format | ESLint (`.eslintrc.json`), Prettier (`.prettierrc`) |
| Benchmarks | `benchmarks/bench.mjs` (headless agent suite, T1–T4 + CS1–CS6) |
| Packaging | `scripts/package-windows.mjs` and friends; SignPath code signing |

## Build, run, test

### Extension (fast loop — use this most of the time)

```bash
npm install                 # root deps
npm run build               # = build:extensions (syncs calibrate/bench, installs ext deps, tsc)
npm run watch               # tsc --watch for the extension
npm run lint                # eslint extensions/codeforge/src --max-warnings 50
npm run lint:fix
npm run format              # prettier on extensions/codeforge/src/**/*.{ts,tsx,json}
npm run clean               # rimraf extensions/codeforge/out dist
```

### Verify (the gate)

```bash
npm run verify              # build:extensions && test:unit
```

Run `npm run verify` before declaring any change done. `test:unit` uses `--passWithNoTests`, so a green run can also mean "no tests matched" — check the test count when you add tests.

### Full IDE (slow — only when touching the shell)

```bash
npm run vscode:setup        # clone/prepare Code-OSS baseline into vscode/
npm run vscode:setup:skip-install
npm run vscode:brand        # apply-branding.mjs + apply-vscode-patches.mjs
npm run vscode:install
npm run vscode:compile      # compile-client only
npm run vscode:compile:all
npm run vscode:watch
npm run vscode:dev          # launch dev instance
npm run vscode:sync-ext     # sync built extension into the IDE
npm run vscode:package:win    # Windows installer/portable packaging
npm run vscode:package:linux  # Linux tar.gz + zip + .deb (Linux or WSL)
npm run vscode:package:mac    # macOS zip + dmg (macOS host; arch must match)
```

`npm run build` does **not** build the IDE. If your change touches `vscode/`, `product.json`, or branding, you need the `vscode:*` path.

### CLI

`scripts/codeforge-cli.mjs` is exposed as the `codeforge` bin.

## Key directories

| Path | Purpose |
|---|---|
| `extensions/codeforge/` | The agent harness. Primary place for feature work. Has its own `package.json`, `tsconfig.json`, `node_modules/`, `out/`. |
| `vscode/` | Vendored Code-OSS fork. Large; treat as upstream-derived. |
| `scripts/` | Build, branding, packaging, dev-launch, extension sync, calibrate/bench sync. Node `.mjs`. |
| `benchmarks/` | Headless agent benchmark suite (`bench.mjs calibrate`, `bench.mjs run <task>`). |
| `tests/unit/`, `tests/integration/` | Jest suites with separate configs. |
| `docs/` | Docs and `docs/releases/` release notes. |
| `resources/` | Icons, branding assets. |
| `tools/`, `build/`, `dist/` | Tooling and build output. |
| `product.json` | Product identity/branding for the fork. |
| `CONTRIBUTING.md` | Contribution rules; read before opening PR-shaped changes. |

Generated/ignored: `node_modules/`, `.cache/`, `.vs/`, `coverage/`, `test-results/`, `dist/`, `compile-out.txt`. Never edit these.

## Conventions

- **TypeScript for extension code.** Everything under `extensions/codeforge/src` is linted; keep it lint-clean.
- **Node scripts are `.mjs`** under `scripts/`. Match the existing style (ESM, no build step).
- **Prettier owns formatting.** Run `npm run format` rather than hand-aligning.
- **Two Jest configs, two worlds.** Unit tests must not require a live IDE or a live model. Integration tests may.
- **Benchmarks are the honesty contract.** Task definitions and scoring in `benchmarks/` should not be loosened to make a run look better.
- **Release notes are part of the change.** User-visible behavior changes get an entry under `docs/releases/`.
- **Version bumps** happen in `package.json` (and any mirrored product metadata) — check for duplicates before editing.
- **`sync-calibrate-bench` runs on every build.** If you edit calibrate/bench inputs, expect generated artifacts to change; commit them if the build regenerates them.

## Do

- Do run `npm run verify` (or at minimum `npm run build` + `npm run test:unit`) before reporting completion.
- Do keep the extension and the IDE shell in sync — a harness change may need `npm run vscode:sync-ext` to be visible in the IDE.
- Do preserve failure honesty: stuck, truncated, timeout, and non-zero-exit verification must surface as failures.
- Do treat model-specific behavior as *per-model profiles* (Qwen, DeepSeek, Llama, Gemma, Mistral, Harmony) rather than global special cases.
- Do read `CONTRIBUTING.md` before structural changes.
- Do make small, reviewable diffs; the diff is the review artifact.
- Do check whether a script already exists in `scripts/` before writing a new one.

## Don't

- **Don't** edit files under `vscode/` casually — it is upstream-derived and patched by `scripts/apply-vscode-patches.mjs`. Prefer patch scripts over hand-editing so branding survives re-sync.
- **Don't** edit generated output (`out/`, `dist/`, `coverage/`, `test-results/`, `node_modules/`, `.cache/`).
- **Don't** run `npm run vscode:setup` / `compile:all` / packaging as a routine step — they are slow and network-heavy. Ask first.
- **Don't** raise the lint warning ceiling (`--max-warnings 50`) to make a build pass.
- **Don't** add `--passWithNoTests`, skip flags, or `--force` to make tests green.
- **Don't** weaken verification semantics (e.g. treating a non-zero exit as success) or soften benchmark scoring.
- **Don't** hardcode model names, API keys, endpoints, or vendor assumptions in harness logic; providers are configurable (llama.cpp, Ollama, LM Studio, vLLM, OpenAI, Anthropic, Gemini, xAI, OpenRouter).
- **Don't** grant the agent new permissions or bypass approvals/sandbox from code paths — the model must not be able to grant itself rights.
- **Don't** commit secrets, local model configs, or `.CodeForge/` runtime state.
- **Don't** claim a task is done based on prose; base "done" on a green check you actually ran.

## Gotchas

- The extension has its **own** dependency tree — `npm install` at root is not enough; `build:extensions` runs `npm --prefix extensions/codeforge ci`.
- `npm run test` only runs **unit** tests. Integration and E2E are separate (`test:integration`, `test:e2e`).
- E2E requires Playwright browsers installed; expect it to fail in a fresh clone.
- Windows packaging is `vscode:package:win`. Linux packaging is `vscode:package:linux` and must run on Linux or WSL. macOS packaging is `vscode:package:mac` and must run on macOS with a matching arch. Path separators and shell quoting in `scripts/` matter.
- A push to `master` runs `.github/workflows/release.yml`, which builds Windows, Linux, and macOS assets. Publish waits for every job.
- If a build fails oddly, `npm run clean` then rebuild before debugging further.

## When updating this file

If you change the build pipeline, add a top-level directory, alter the verify gate, or introduce a new test tier, update this file in the same change.
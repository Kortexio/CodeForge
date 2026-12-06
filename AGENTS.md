# AGENTS.md

## Project Overview

CodeForge is an open-source AI coding IDE built on Code-OSS (VS Code fork). It provides an agentic coding loop (read → edit → test → finish) with a model-independent tool contract, adaptive per-model harness, and language-agnostic verification oracle. The core product is the **contract around the model**, not the model itself.

- **License:** MIT
- **Author:** Kortexio
- **Version:** 0.3.3
- **Primary source:** `extensions/codeforge/`

## Stack

| Layer | Technology |
|-------|-----------|
| Language | TypeScript (strict mode), Node.js ≥ 22.5 (`node:sqlite`) |
| Editor base | Code-OSS (VS Code fork) in `vscode/` |
| Extension | VS Code Extension API (`extensions/codeforge/`) |
| Build | `tsc` (tsconfig in `extensions/codeforge/`), custom Node scripts |
| Unit/Integration tests | Jest |
| E2E tests | Playwright |
| Lint / Format | ESLint + Prettier |
| Benchmarks | Custom Node harness (`benchmarks/bench.mjs`) |
| C# tasks (benchmarks) | .NET (see `CodeForge.sln`) |
| CI | GitHub Actions (`.github/workflows/ci.yml`) |

## Build / Test / Run

```bash
# Install extension deps
npm --prefix extensions/codeforge ci

# Build (syncs calibrate-bench, then compiles TS)
npm run build:extensions

# Watch mode
npm run watch:extensions

# Unit tests
npm run test:unit

# Integration tests
npm run test:integration

# E2E tests
npm run test:e2e

# Full verify (build + unit)
npm run verify

# Benchmarks
npm run bench

# Lint / format
npm run lint
npm run lint:fix
npm run format

# Clean
npm run clean

# VS Code dev workflow
npm run vscode:setup
npm run vscode:dev
npm run vscode:compile
npm run vscode:package:win
```

## Key Directories

| Path | Purpose |
|------|---------|
| `extensions/codeforge/` | **Main extension source** (TypeScript). All agent logic, tool contracts, model profiles, UI. |
| `extensions/codeforge/src/` | Extension source code |
| `extensions/codeforge/tsconfig.json` | TS config for the extension |
| `vscode/` | Code-OSS fork (the editor shell) |
| `benchmarks/` | Headless benchmark tasks (T1–T4, CS1–CS6) and `bench.mjs` runner |
| `tests/unit/` | Jest unit tests |
| `tests/integration/` | Jest integration tests |
| `scripts/` | Build, packaging, branding, setup scripts (`.mjs`) |
| `docs/` | Documentation |
| `resources/` | Static assets, icons, branding |
| `.CodeForge/` | Workspace skills, rules, hooks, plans (`plans/<id>.plan.md`), memory records and tool output. Home store is `~/.CodeForge/` (`ai/state.db`, `ai/mcps/`, `projects/<hash>/transcripts`, `projects/<hash>/terminals`). |
| `dist/` | Build output (gitignored) |
| `coverage/` | Test coverage output (gitignored) |

## Conventions

- **TypeScript strict mode** — no `any` unless absolutely necessary; prefer explicit types.
- **ESM modules** in scripts (`*.mjs`); CommonJS only where VS Code API requires it.
- **File naming:** `kebab-case` for scripts and config; `PascalCase` for classes; `camelCase` for functions/variables.
- **Extension entry point:** `extensions/codeforge/package.json` → `main` field.
- **Model profiles** live at `~/.CodeForge/ai/model-profiles/` at runtime; source templates in `extensions/codeforge/src/`.
- **Tool contract:** All agent tools must declare a JSON Schema. Recovery/repair logic is family-aware (Qwen, DeepSeek, Llama, Gemma, Mistral, Harmony).
- **Verification oracle:** Agent must call `set_verify_command` (or `none` + reason). IDE re-runs after writes; green = exit 0.
- **Commit style:** Conventional commits (`feat:`, `fix:`, `chore:`, `bench:`, `docs:`).
- **Branch:** `master` is the main branch.

## Do

- Keep the agentic loop honest: stuck / truncated / oracle-red = **failed**, never "done".
- Add or update unit tests in `tests/unit/` for every new tool, parser, or recovery path.
- Run `npm run verify` before pushing.
- Use `npm run bench` to validate agent-loop changes against T1–T4 / CS1–CS6.
- Respect the per-model profile system — do not hardcode model-specific behavior in shared code.
- Use the existing ESLint + Prettier config; run `npm run lint:fix` and `npm run format` before committing.
- Keep `extensions/codeforge/` self-contained; do not import from `vscode/` internals.

## Don't

- **Don't** add Docker, vendor SDKs, or cloud-only dependencies.
- **Don't** paper over tool-call failures with intent matchers or prose heuristics — use the structured tool contract.
- **Don't** modify `vscode/` directly; use `scripts/apply-branding.mjs` and `scripts/apply-vscode-patches.mjs` for upstream patches.
- **Don't** commit `node_modules/`, `dist/`, `coverage/`, `test-results/`, or `compile-out.txt`.
- **Don't** skip the verification oracle — every write must be followed by a re-run of the recorded command.
- **Don't** introduce new top-level directories without updating this file.
- **Don't** use `any` to silence type errors; fix the types or add a narrow cast with a comment.
- **Don't** change benchmark task definitions in `benchmarks/` without re-running the full suite and recording scores.
- **Don't** add `console.log` to production paths; use the VS Code `OutputChannel` / logger utilities.
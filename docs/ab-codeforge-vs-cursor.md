# A/B checklist — CodeForge (A) vs Cursor (B)

Same task, same model/stack where possible. Score each item: A better / B better / tie. Note thrash steps, time-to-bug, and whether the tool result lied.

## A — Agent harness

### Run A1 Explore live (2026-12-02) — same prompt, Explore on A

**Prompt:** find `program-not-found` classifier for pt-BR/U+FFFD; answer path + stem + `kind:`; count tool calls; no edits.

| | CodeForge (A) Explore | Cursor (B) |
|---|---|---|
| Model | `qwen3.8-flash-…` (Kortexio) | Composer (this chat) |
| Mode | Explore chip ✓ | Agent tools (Grep/Read) |
| Path | `oracle.ts:104-119` ✓ | `oracle.ts` ✓ |
| Stem `reconhecido como um comando` | yes (L117 regex) ✓ | yes ✓ |
| `kind: command_not_found` | yes (`enrichShellFailure`) ✓ | yes (`agentLoop` + `toolFailureKind`) ✓ |
| Tool calls | **4** (retrieve 1, search 2, read 1) | **2** greps (+ reads in this chat) |
| Index / thrash UI | `369 indexed` · chip `explore 4` ✓ | n/a |
| Turn-1 | Lean context + Phase: explore ✓ | n/a |
| Discipline | 0 edits; no shell/`npm test` ✓ | Stopped after answer ✓ |
| Finish | Answer on screen; UI stuck **Thinking step 4/30** (hang after correct prose) | Clean stop |

### Run A1 Agent (2026-12-01) — prior (pre-Explore)

| | CodeForge (A) | Cursor (B) |
|---|---|---|
| Model | `qwen3.8-flash-next-iq3_s` (Kortexio) | Composer (this chat) |
| Path | `extensions/codeforge/src/agent/oracle.ts` ✓ | same ✓ |
| Stem `reconhecido como um comando` | yes (L117) ✓ | yes ✓ |
| Emits `kind: command_not_found` | yes (`enrichShellFailure` / `set_verify_command`) ✓ | yes ✓ |
| Tool calls to correct answer | ~5 (2×search + 2×read parallel, +1 read) then **continued** (`npm test`, shell) | 2 greps parallel |
| Turn-1 | Lean context (step 1) + Web evidence ready observed | n/a (different product loop) |
| Discipline | Violated “não edites” / over-ran into `npm test` while still “Agent is running” | Stopped after answer |

- [x] Structured tool failures — A1: agent **explained** `kind:` correctly (live shell locale not re-probed in A1)
- [x] Turn-1 slim context — observed “Lean context (step 1)” on A
- [x] Hard-compact retrieve uses last tool-error symptom (`symptom-compact-retrieve.test.ts`)
- [x] Weak retrieve-first — Agent `search` before first `retrieve` refused; Explore chip still may search first (`retrieve-first.test.ts`)
- [x] Anti-thrash A2 — neither side thrashed; refuse path not exercised (0 repeats both)
- [x] Protocol thrash metrics UI — composer chip `explore` / `rpt` / `cap` (`thrashBadge.selftest`)
- [x] Explore mode (chip) — structural gate; unit + `explore-mode.test.ts` accept path reply without DIAG_ONLY
- [x] Explore A1 (scripted) — path + stem + `kind:` without shell/`npm test` over-run (`explore-mode.test.ts`)
- [x] Explore cap thrash UI — same thrash chip (`exploreCapHits`)

### Run A2 (2026-12-01) — anti-thrash explore-only

**Prompt:** find `commandNotFound` with explore-only tools; no identical repeats; report path + tool-call count (+ refused repeats).

| | CodeForge (A) | Cursor (B) |
|---|---|---|
| Model | `qwen3.8-flash-next-iq3_s` | Composer (this chat) |
| Path | `extensions/codeforge/src/agent/oracle.ts` ✓ | same ✓ |
| Tool calls | 3 (1 search + 2 shell `findstr`) | 1 (`Grep`) |
| Repeats refused | 0 | 0 |
| Notes | Lean context step 1 again; used shell as “verify” (borderline vs retrieve/search/list/grep); no identical-call refusal fired | Single symbol grep; stopped |

**Verdict A2:** tie on correctness / no thrash; **B more economical** (1 vs 3). Harness refuse-on-identical-repeat **not stress-tested** — needs a prompt that forces the weak model to re-issue the same call.

## B — Index trust

- [x] Symptom retrieve → path (`workspace-index-retrieve.test.ts`)
- [x] Packet/hybrid honesty: `lexical-only` when no embeddings
- [x] Cold-start UI badge — `onWorkspaceIndexReady` → chat badge + webview `indexBadge` (`coldStartBadge.selftest`)

## C — Runtime honesty

- [x] Runtime wires `decodeConsoleBuffer` (`runtimeDecodeHook.selftest`)
- [x] MCP failure classes in summary (`mcpFailureKind.selftest`)
- [x] Build shell timeout ≠ explore streak (`exploreCapBuildTimeout.selftest`)

## D — Product surface

- [x] Checkpoint `revertTurns` restores original (`editJournal.selftest`)
- [x] Ask/Explore no writes (Explore chip + execute gate)
- [x] Empty state remains Start building (no stub paragraph)

## E — Ship / docs

- [x] New-model path = calibrate + Explore note (`docs/harness-models.md`)
- [x] Score gate command-not-found + Explore/B/C tests named in this plan

## G — Trace baseline (2026-12-06, `node scripts/traceStats.mjs`)

376 trace files, 269 runs with 3+ LLM steps, model mix (qwen3.6 / qwen3.8 / qwen4). Re-run the script with `--since` after harness changes.

| Metric | Baseline |
|---|---|
| `edit` calls / `old_string was not found` | 329 / 88 |
| Miss recovered within the next 5 tools | 9 of 88 |
| Explore calls before the first edit (median) | 10 |
| Seconds to the first edit (median) | 84.8 |
| Step-1 `tokensIn` (median, all files) | 6488 |
| Compacts per LLM call | 0.022 |
| Avg step ms, output &lt; 300 tokens | 6774 (n=5754) |
| Avg step ms, 300–1500 tokens | 21227 (n=880) |
| Avg step ms, ≥ 1500 tokens | 96915 (n=199) |

Gate block counts stay empty until refusals record an `info` event with label `gate` and detail `tool blocked (name)`. `scripts/traceStats.mjs` counts those, plus `edit_not_found` samples.

## H — Headless qwen4 on a Trap Gunner copy (2026-12-06)

`node benchmarks/headlessAgent.mjs`, model `qwen4-35b-a3b-ud-q4_k_xl`, `weak off`, `thinking.toolRounds true`, `thinking.maxTokens 2048`, maxSteps 10. Task: fix the tsc errors. Copy of the game, not the user's checkout.

| Metric | Result |
|---|---|
| Loop exit | budget |
| Elapsed | 281 s |
| Model calls | 12 |
| Reasoning rounds | 12 |
| Tool calls | list 2, search 3, shell 1, read 19, edit 0 |
| `edit_not_found` samples | 0 |
| First call / second call | 8628 ms / 2960 ms |
| Step-1 system / tools chars | 5149 / 9443 |

The model never called `edit`, so there is no live miss to retune the similar-window thresholds. The fixture under `tests/unit/fixtures/edit-misses/` is the reconstructed-neighbor case the tier is tested against. `qwen3.8-flash` is not loaded on the server, so the T1–T4 flash arm was not run. The Cursor half of an A3 tsc comparison was not run in this session.

A second pair, same task, 4 steps, fresh profile homes:

| Arm | Elapsed | Model calls | Reasoning rounds | Tool calls | Edits | First / second call |
|---|---|---|---|---|---|---|
| `toolRounds` on, cap 2048 | 77.0 s | 6 | 5 | 11 | 0 | 8638 / 2752 ms |
| `toolRounds` off, cap 2048 | 76.8 s | 6 | 1 | 9 | 0 | 8644 / 7223 ms |

Both arms persisted `thinking.supported: true` after a reasoning round, in the temp profile home only. Step-1 parts on the on arm: system 5149, tools 9443, task 24, prior transcript 0, session history 0, total 14616 characters. Tools are the largest static part. No prompt cut: an IDE turn's extra tokens are the context packet and history, which this isolated run does not carry.

## F — Out of scope for this A/B

Tab cloud, Bugbot SaaS, remote index — only after A–E green.

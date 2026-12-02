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

## F — Out of scope for this A/B

Tab cloud, Bugbot SaaS, remote index — only after A–E green.

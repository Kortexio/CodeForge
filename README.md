# CodeForge

[![GitHub release](https://img.shields.io/github/v/release/Kortexio/CodeForge?include_prereleases&sort=semver)](https://github.com/Kortexio/CodeForge/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![CI](https://img.shields.io/github/actions/workflow/status/Kortexio/CodeForge/ci.yml?branch=master&label=CI)](https://github.com/Kortexio/CodeForge/actions)

**The open-source AI coding IDE that turns any model — cloud or a gaming GPU — into an agent that finishes the job.**

Built on [Code-OSS](https://github.com/microsoft/vscode). Your models. Your machine. MIT. No Docker. No vendor lock-in.

<p>
  <a href="https://kortexio.github.io/CodeForge/"><strong>Website →</strong></a>
  · <a href="https://github.com/Kortexio/CodeForge/releases/latest">Download</a>
  · <a href="docs/releases/v0.3.5.md">v0.3.5 notes</a>
</p>

---

## What you can do

CodeForge is not a chat bolted onto an editor. It is a full IDE with an agent that **reads, edits, runs, verifies, and stops honestly**.

| You ask for… | CodeForge does… |
|---|---|
| **Fix a bug** | Opens the right files, applies the patch, runs your build/test command, and only says done when the check is green. |
| **Ship a feature** | Plans in the open, edits across files, keeps a transcript you can follow, and refuses a prose “victory” without verification. |
| **Review the change** | Walks the diff with evidence. Failures stay failures — stuck, truncated, or red oracle are not painted as success. |
| **Ask or explore** | Ask reads, searches, and fetches the web. Explore finds in the repo with no edits, shell, or oracle. |
| **Plan first** | Plan mode explores and writes a wiki plan. `/plan-run` then executes each step with a clean context. |
| **Run long jobs** | `/goal` keeps the session on one outcome until the oracle is green. `/worker` continues with the IDE closed, locally or on another machine. |
| **Run local** | Point Settings → AI at llama.cpp, Ollama, LM Studio, vLLM, Strata, or any OpenAI-compatible `/v1`. Same loop as cloud. |
| **Run cloud** | OpenAI, Anthropic, Gemini, xAI, OpenRouter — same tools, same permissions, same Agents window. |
| **Stay in control** | Ask / Explore / Plan / Agent modes, permission chip, sandbox, approvals, Undo / Review / Restore. The model cannot grant itself rights. |

**The product is the contract around the model** — tool schemas, recovery, verification, and an adaptive harness — not the model name on the badge.

---

## Why teams pick it

- **Works when the model is weak.** Family-aware tool recovery (Qwen, DeepSeek, Llama, Gemma, Mistral, Harmony, …) keeps local GGUFs in the loop instead of dying on bad JSON.
- **Does not punish strong models.** Compensations are per-model profiles. A clean 32B does not pay the IQ2 tax.
- **Verifies like CI, not like a chatbot.** The agent records how *this* repo builds and tests (`set_verify_command`). The IDE re-runs that command after writes. Green means exit 0.
- **Finishing is earned, not claimed.** A vague task can't finish until the agent writes a check that fails on the missing behavior and the harness locks it; production writes stay blocked until then.
- **One agent, two surfaces.** Side chat and the Agents window share the same harness, settings, slash commands, and discovery.
- **You own the stack.** Skills, rules, MCP, memory, and policies live on your machine. MIT. Fork it.

---

## Proof, not a pitch

The agent runs headless inside CodeForge; `check` scores each task with hidden tests plus session metrics. The agent either finishes or the score shows the miss.

| | |
|---|---|
| **Hardware** | NVIDIA RTX 3060 12 GB |
| **Model** | Qwen4-35B-A3B (MoE, ~3B active) · IQ3_XXS GGUF |
| **Harness** | learned profile · class **strong** · native tool calls |
| **Calibrate — 2026-12-19** | **4/4** pass · mean **100.0** · T2, T4, CS2, CS3 · reps 1 · 0 length-exits |
| **Suite — 2026-12-27** | 1 rep · T1–T5 **100** · CS1 **100** · CS2 **90** · CS3 **100** · CS4 **100** · CS5 and CS6 not in that run |

Calibrate and re-run yourself:

```bash
node benchmarks/bench.mjs calibrate --model qwen4-35b-a3b-gsq-rco-iq3_xxs --reps 3
node benchmarks/bench.mjs run T2 --label smoke --model qwen4-35b-a3b-gsq-rco-iq3_xxs
```

---

## Install

1. Open **[Releases](https://github.com/Kortexio/CodeForge/releases/latest)**
2. Download the Windows installer, the Linux `.deb`, or the macOS `.dmg`
3. Install → Settings → AI → your endpoint → pick a model → **Agent**

### Windows

- Installer: `CodeForge-Setup-*-win32-x64.exe`
- Portable zip: `CodeForge-*-win32-x64.zip` — extract and run `CodeForge.exe`
- Per-user install: `%LOCALAPPDATA%\Programs\CodeForge`
- The current Windows installer is unsigned. SmartScreen may ask you to confirm before it runs.

### Linux

- Debian/Ubuntu: `sudo apt install ./CodeForge-*-linux-amd64.deb`
- Portable: extract `CodeForge-*-linux-x64.tar.gz` or the zip and run `./codeforge`

### macOS

- Apple Silicon: open `CodeForge-*-darwin-arm64.dmg` and drag `CodeForge.app` to Applications
- Intel: open `CodeForge-*-darwin-x64.dmg` and drag `CodeForge.app` to Applications
- Portable zip: extract `CodeForge-*-darwin-arm64.zip` or `CodeForge-*-darwin-x64.zip` and open `CodeForge.app`
- The current macOS build is unsigned. Gatekeeper may block the first launch; right-click `CodeForge.app` and choose Open.

---

## Code signing policy

Free code signing provided by [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).

Windows releases are unsigned while the SignPath Foundation application is pending. The full policy, team roles, and verification steps are in [`docs/CODE_SIGNING.md`](docs/CODE_SIGNING.md). Privacy: [`docs/PRIVACY.md`](docs/PRIVACY.md).

---

## Features

### IDE and surfaces

| Feature | What it does |
|---|---|
| **Code-OSS workbench** | Editor, explorer, git, terminal, debug, and extensions from the VS Code fork. |
| **Agent sidebar** | Chat, Sessions, and Tasks in the secondary sidebar. `Ctrl+L` focuses chat. |
| **Agents window** | Same CodeForge Agent as the sidebar, hosted in the Agents / Sessions UI. |
| **Settings modal** | Models, MCP, Guardrails, Agent, Tools, Index, Updates, Profile, Benchmark, Plugins. |
| **Walkthrough** | First-run steps: add a server, pick a model, open the Agent. |
| **Update check** | Looks up GitHub `releases/latest` after startup and offers the download. |

### Modes, permissions, and steering

| Feature | What it does |
|---|---|
| **Ask** | Read, search, retrieve, git read, wiki read, web. No writes. |
| **Explore** | Find in the repo. No edits, shell, or oracle. |
| **Plan** | Explore plus wiki plan. Writes stay on plan files. |
| **Agent** | CORE tools, plus web and browser unless a tool-group list turns them off. |
| **Per-chat mode** | Each conversation keeps its own Ask / Explore / Plan / Agent chip. |
| **Permissions** | Default → Assisted → Allow all. `/auto` allows edits, browser, and shell for the session. |
| **Busy send** | While a turn runs, Enter queues, steers, or interrupts (`codeforge.ai.busySend`). `Ctrl+Enter` always steers. |
| **Approvals** | Edit preview, outside-workspace writes, browser grant, desktop grant. Full agent freedom is an explicit setting. |

### Agent loop

| Feature | What it does |
|---|---|
| **Tool loop** | Read → edit → test → finish. Parallel reads. Continue when the step budget ends. |
| **First request** | The turn sends the first model call without waiting for start tests. The acceptance gate waits only before the first production write. |
| **Verify command** | `set_verify_command` records this repo’s build/test. The IDE re-runs it after writes. |
| **Locked checks** | Vague tasks need a failing check under tests or `.CodeForge/loop/` before production writes. |
| **Honest outcomes** | Stuck, truncated, timeout, and oracle-red stay failures. |
| **Runtime verify** | After source writes, a green suite is not enough when the task needs the app or a page. |
| **Protect existing tests** | Pre-existing assertions stay unless you turn the guard off. |
| **Prior protocol** | The next turn receives the previous tool calls and results, fitted to the context window. |
| **Adaptive harness** | Per-model profiles under `~/.CodeForge/ai/model-profiles/`. Calibrate; keep a revision only when scores improve. |
| **Universal recovery** | Schema repair and phantom tool-use retry for weak local models. |
| **Strong reads** | A strong model receives a whole file when it fits. |
| **Fan-out** | `delegate_task` runs explore / general / plan / bugbot / security-review sub-runs. Parallel siblings keep their own edit journal; a failed or conflicting sub-run reverts. |
| **Cards** | `/cards` implements `docs/C*.md` one card at a time, each with a clean context. |
| **Goals** | `/goal` stays open until a green oracle closes it, or the reopen cap marks it blocked. |
| **Workers** | `/worker` hands the session to a local process, or to another machine that supplies its own model URL. |
| **Projects** | `/projects` proposes coordinator threads; `/projects confirm <id>` starts them. |
| **Loop** | `/loop 5m …` repeats a prompt while the IDE is open. `/loop stop` ends it. |
| **Automations** | `~/.CodeForge/automations/<id>.json` fires due jobs while the IDE is open. |

### Chat and editor

| Feature | What it does |
|---|---|
| **Transcript** | Actions, then one answer. Thought stays collapsed. Another chat’s checkpoint does not enter this prompt. |
| **Composer** | Pick model, reasoning effort, and context. Attach files, drop from the explorer, paste or drop images. |
| **Vision** | The turn routes to a vision-capable model when one is configured. |
| **Steer paint** | A steer lands on the current turn timeline. Idle busy-send starts a new turn. |
| **ask_user** | The agent can stop and ask a multiple-choice or free-text question in the chat. |
| **Inline edit** | `Ctrl+Shift+K`, plus Explain / Fix / Edit on the selection. |
| **Mentions** | `@` file, folder, and selection. |
| **Notepad** | `.CodeForge/memory/notepad.json`. |
| **Tab completion** | LLM inline suggestions; accept with Tab. |
| **History** | Local state DB, transcripts, and `search_history`. Export / import a session. |
| **Review UI** | Undo / Review / Restore pending edits. Accept per file. |

### Tools

| Group | Tools |
|---|---|
| **CORE** | `read`, `edit`, `write`, `delete`, `apply_patch`, `list`, `search`, `search_history`, `retrieve`, `shell`, `await_shell`, `dotnet`, `set_verify_command`, `diagnostics`, `todo_write`, `submit_and_exit`, `delegate_task`, `think`, `update_status`, `skill`, `create_goal`, `update_goal`, `rename_chat`, `canvas_write` |
| **web** | `web_search`, `web_fetch`, `web_download` |
| **browser** | Playwright shipped with the IDE: navigate, snapshot, click, type, screenshot, hover, key, mouse, tabs. Canvas frames and held keys included. |
| **computer** | Desktop screenshot, click, type, key, scroll, move, drag, hotkey, OCR, find image. Each turn needs a grant unless Allow all. |
| **git** | status, diff, log, blame, conflicts, commit message, add, commit, push, `gh_pr_create` |
| **wiki** | read, search, write, fact, facts |
| **navigation** | symbols, references, definition |
| **files** | delete, rename, open |
| **notebook** | `edit_notebook` |
| **media** | `canvas_write` (`.CodeForge/canvas/`), `generate_image` (images API when configured, otherwise an SVG poster). Voice is not implemented. |
| **system** | process, system monitor, clipboard |
| **interaction** | `notify_user`, `ask_user` |
| **windows_admin** | registry, service, scheduled task, package, local account, run elevated. Mutating actions always ask. |
| **MCP** | Inbound tools from configured servers. Outbound wiki + retrieve. Failures surface as `kind: mcp_failed`. |

### Context, memory, and governance

| Feature | What it does |
|---|---|
| **Lexical index** | Workspace index on activation and file changes. The Code-OSS tree is skipped when `vscode/product.json` is present. |
| **Embeddings** | Only when `codeforge.ai.embeddingBaseUrl` names a server other than the chat server, and only while no agent turn is in flight. |
| **Rerank** | Optional short LLM rerank of retrieve hits. |
| **Knowledge prefetch** | Repo evidence, or a web search when the repo has no useful hit. |
| **Session + project wiki** | Working memory, temporal facts, project handoff under `.CodeForge/memory/`. |
| **Skills** | Built-in catalog under `extensions/codeforge/resources/skills/`, plus user skills in `~/.CodeForge/skills`. The `skill` tool loads a body on demand. |
| **Rules and guardrails** | Workspace and user rules. Hard guardrails are mechanism, not prompt text. |
| **Hooks** | Workspace hooks around the loop. |
| **Sandbox** | `restricted` (default), `safe-local`, `isolated`, `container`, `unrestricted`. Isolated on Windows drops to Low integrity without elevation. |

### Slash commands

`/help` `/clear` `/ask` `/explore` `/plan` `/agent` `/auto` `/permissions` `/instructions` `/cards` `/plan-run` `/review` `/goal` `/worker` `/projects` `/loop` `/rename-chat` `/shell` `/onboard` `/review-bugbot` `/review-security`

### CLI and bench

| Feature | What it does |
|---|---|
| **CLI** | `codeforge statusline`, `codeforge config`, `codeforge agent run --workspace <dir> --task <text>` |
| **Headless suite** | T1–T5 and CS1–CS6 in `benchmarks/`. Optional Aider / OpenHands baselines. |
| **Settings → Benchmark** | Calibrate, revise harness, open the last report. |

---

## Quick start (from source)

```bash
git clone https://github.com/Kortexio/CodeForge.git
cd CodeForge
npm install
npm run vscode:setup      # clone Code-OSS, brand, install deps
npm run build:extensions
npm run vscode:compile    # first time is slow
npm run vscode:dev        # launch with the AI sidebar
```

More: [docs/code-oss-integration.md](docs/code-oss-integration.md) · [benchmarks/README.md](benchmarks/README.md) · [docs/architecture.md](docs/architecture.md).

---

## Architecture (short)

```
extensions/codeforge/     # AI platform — loop, profiles, oracle, chat, Agents bridge
benchmarks/               # Headless suite + optional Aider / OpenHands baselines
docs/                     # Releases, integration, architecture
scripts/                  # Code-OSS setup / package / sync
```

Profiles and settings live per machine under `~/.CodeForge/`. Prefer **CodeForge Settings** in the app for models, permissions, MCP, guardrails, and benchmark.

---

## License & contributing

MIT — [LICENSE](LICENSE). Contributions: [CONTRIBUTING.md](CONTRIBUTING.md).

[Code signing policy](docs/CODE_SIGNING.md) · [Privacy policy](docs/PRIVACY.md)

Built on [Code-OSS](https://github.com/microsoft/vscode). Validated on consumer GPUs and cloud APIs. The agent loop is measured — failure classes stay visible.

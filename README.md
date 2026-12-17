# CodeForge

[![GitHub release](https://img.shields.io/github/v/release/Kortexio/CodeForge?include_prereleases&sort=semver)](https://github.com/Kortexio/CodeForge/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![CI](https://img.shields.io/github/actions/workflow/status/Kortexio/CodeForge/ci.yml?branch=master&label=CI)](https://github.com/Kortexio/CodeForge/actions)

**The open-source AI coding IDE that turns any model — cloud or a gaming GPU — into an agent that finishes the job.**

Built on [Code-OSS](https://github.com/microsoft/vscode). Your models. Your machine. MIT. No Docker. No vendor lock-in.

<p>
  <a href="https://github.com/Kortexio/CodeForge/releases/latest"><strong>Download for Windows →</strong></a>
  · Signed by the <a href="https://signpath.org/">SignPath Foundation</a>
  · <a href="docs/releases/v0.3.4.md">v0.3.4 notes</a>
</p>

---

## What you can do

CodeForge is not a chat bolted onto an editor. It is a full IDE with an agent that **reads, edits, runs, verifies, and stops honestly**.

| You ask for… | CodeForge does… |
|---|---|
| **Fix a bug** | Opens the right files, applies the patch, runs your build/test command, and only says done when the check is green. |
| **Ship a feature** | Plans in the open, edits across files, keeps a transcript you can follow, and refuses a prose “victory” without verification. |
| **Review the change** | Walks the diff with evidence. Failures stay failures — stuck, truncated, or red oracle are not painted as success. |
| **Run local** | Point Settings → AI at llama.cpp, Ollama, LM Studio, vLLM, or any OpenAI-compatible `/v1`. Same loop as cloud. |
| **Run cloud** | OpenAI, Anthropic, Gemini, xAI, OpenRouter — same tools, same permissions, same Agents window. |
| **Stay in control** | Ask / Plan / Agent modes, permission chip, sandbox, approvals, Undo / Review / Restore. The model cannot grant itself rights. |

**The product is the contract around the model** — tool schemas, recovery, verification, and an adaptive harness — not the model name on the badge.

---

## Why teams pick it

- **Works when the model is weak.** Family-aware tool recovery (Qwen, DeepSeek, Llama, Gemma, Mistral, Harmony, …) keeps local GGUFs in the loop instead of dying on bad JSON.
- **Does not punish strong models.** Compensations are per-model profiles. A clean 32B does not pay the IQ2 tax.
- **Verifies like CI, not like a chatbot.** The agent records how *this* repo builds and tests (`set_verify_command`). The IDE re-runs that command after writes. Green means exit 0.
- **One agent, two surfaces.** Side chat and the Agents window share the same harness, settings, slash commands, and discovery.
- **You own the stack.** Skills, rules, MCP, memory, and policies live on your machine. MIT. Fork it.

---

## Proof, not a pitch

Same headless suite. Same consumer GPU. Empty learned harness. The agent either finishes or the score shows the miss.

| | |
|---|---|
| **Hardware** | NVIDIA RTX 3060 12GB |
| **Model** | Qwen3.6-35B (IQ2_S / ~Q2 GGUF) |
| **Server** | llama.cpp OpenAI-compatible `/v1` · 1 slot · `n_ctx` 65536 |
| **Suite** | T1–T4 + CS1–CS6 (`benchmarks/`) |
| **Result** | Mean **99.3** · Stuck **0** · notRun **0** (2026-11-12, `master`) |

| Task | Score |
|------|------:|
| T1 bug fix | **100** |
| T2 feature (coupon) | **100** |
| T3 navigation | **100** |
| T4 rename refactor | **100** |
| CS1–CS4, CS6 (C#) | **100** |
| CS5 review | **93** (pass; F1 0.91) |

A ~Q2 35B completing real agentic coding — TypeScript and C#, including a five-card run — on a gaming GPU. That is the bar we refuse to hide.

Calibrate and re-run yourself:

```bash
node benchmarks/bench.mjs calibrate --model qwen3.6-35b --reps 3
node benchmarks/bench.mjs run T2 --label smoke --model qwen3.6-35b
```

---

## Install (Windows)

1. Open **[Releases](https://github.com/Kortexio/CodeForge/releases/latest)**
2. Download `CodeForge-Setup-*-win32-x64.exe` (or the portable zip)
3. Install → Settings → AI → your endpoint → pick a model → **Agent**

Per-user install: `%LOCALAPPDATA%\Programs\CodeForge`.

---

## Inside the box

| Capability | What it means for you |
|---|---|
| **Agentic loop** | Read → edit → test → finish. Parallel reads, mid-turn steering, Continue when the step budget ends. |
| **Adaptive harness** | Per-model profiles under `~/.CodeForge/ai/model-profiles/`. Calibrate once; keep a revision only when scores improve. |
| **Universal recovery** | Schema repair and phantom tool-use retry so weak locals stay productive. |
| **Language-agnostic oracle** | Your project’s build/test — not a hardcoded `dotnet` / `npm` guess. |
| **Honest outcomes** | Stuck / truncated / oracle-red = failed. Spec and finish gates refuse empty wins. |
| **Vision** | Paste or drop images; the turn routes to a vision-capable model when one is configured. |
| **Playwright in the IDE** | Browser verification when the task needs a page, not a shell log. |
| **Chat you can trust** | Actions, then one answer. Thought stays collapsed. Another chat’s handoff does not hijack this one. |
| **Governance** | Skills, rules, hard guardrails, MCP inbound/outbound, session + project memory. |

Also discoverable as: *open-source Cursor alternative*, *Ollama coding agent*, *llama.cpp coding IDE*, *local LLM agent IDE*.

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

More: [docs/code-oss-integration.md](docs/code-oss-integration.md) · [benchmarks/README.md](benchmarks/README.md) · [HEURISTICS.md](extensions/codeforge/HEURISTICS.md).

---

## Architecture (short)

```
extensions/codeforge/     # AI platform — loop, profiles, oracle, chat, Agents bridge
benchmarks/               # Headless suite + optional Aider / OpenHands baselines
docs/                     # Releases, integration, design notes
scripts/                  # Code-OSS setup / package / sync
```

Profiles and settings live per machine under `~/.CodeForge/`. Prefer **CodeForge Settings** in the app for models, permissions, MCP, guardrails, and benchmark.

---

## License & contributing

MIT — [LICENSE](LICENSE). Contributions: [CONTRIBUTING.md](CONTRIBUTING.md).

Built on [Code-OSS](https://github.com/microsoft/vscode). Validated on consumer GPUs and cloud APIs. The agent loop is measured — failure classes stay visible.

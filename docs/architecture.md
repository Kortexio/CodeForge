# CodeForge Architecture

## Overview

CodeForge is an AI-native code editor built on Code-OSS with a fully embedded AI platform. The architecture follows the principle of **one product, one installation** — all AI capabilities live in the built-in extension `extensions/codeforge/`.

> **Source of truth:** the shipped IDE runs only `extensions/codeforge/`.

The product is the contract around the model: tool schemas, recovery for weak or local models, verification, and an adaptive harness. The model name is not the product.

## Core Principles

1. **Single Application**: Everything runs within the IDE process or managed child processes
2. **No External Dependencies**: No Docker required by default
3. **Model Independence**: Works with any OpenAI-compatible or configured cloud provider
4. **Local-First**: Full functionality without cloud services
5. **Extension-native**: Packaging syncs one built-in extension into Code-OSS
6. **Honest outcomes**: Stuck, truncated, timeout, and a red oracle stay failures

## Architecture Diagram

```
┌─────────────────────────────────────────────────────────────┐
│                      CodeForge                              │
│                      Code-OSS Base                          │
├─────────────────────────────────────────────────────────────┤
│  Editor │ Explorer │ Git │ Terminal │ Debug │ Extensions   │
├─────────────────────────────────────────────────────────────┤
│         Embedded AI Platform (codeforge)                    │
│  ┌──────────┐ ┌──────────┐ ┌──────────┐ ┌──────────┐      │
│  │  Agent   │ │ Context  │ │  Memory  │ │  Tools   │      │
│  │ Runtime  │ │  Engine  │ │  Engine  │ │ Runtime  │      │
│  └──────────┘ └──────────┘ └──────────┘ └──────────┘      │
│  ┌──────────┐ ┌──────────┐ ┌──────────┐ ┌──────────┐      │
│  │   MCP    │ │  Skills  │ │  Rules   │ │  Policy  │      │
│  │ Runtime  │ │  Engine  │ │  Engine  │ │  Engine  │      │
│  └──────────┘ └──────────┘ └──────────┘ └──────────┘      │
│  ┌──────────┐ ┌──────────┐ ┌──────────┐ ┌──────────┐      │
│  │ Sandbox  │ │Artifacts │ │Subagents │ │  Models  │      │
│  │ Runtime  │ │  Store   │ │ Goals /  │ │ Profiles │      │
│  │          │ │          │ │ Workers  │ │          │      │
│  └──────────┘ └──────────┘ └──────────┘ └──────────┘      │
├─────────────────────────────────────────────────────────────┤
│     Code Intelligence │ Git │ Playwright browser │ Desktop  │
├─────────────────────────────────────────────────────────────┤
│                    Model Providers                          │
│  Cloud APIs │ llama.cpp / Ollama / LM Studio / vLLM │ Custom│
└─────────────────────────────────────────────────────────────┘
```

## Surfaces

- **Agent sidebar**: Chat, Sessions, and Tasks. `Ctrl+L` focuses chat.
- **Agents window**: The same harness, hosted in the Agents / Sessions UI.
- **Settings**: Models, MCP, Guardrails, Agent, Tools, Index, Updates, Profile, Benchmark, Plugins.
- **CLI**: `codeforge agent run` for a script or CI.
- **Modes**: Ask, Explore, Plan, Agent. Each conversation keeps its own mode.

## Component Overview

### Agent Runtime

Iterative tool-calling loop with checkpoints, recovery, and verification:

- First model request is sent without waiting for start tests. The acceptance gate waits only before the first production write.
- A vague Agent task cannot finish on pre-existing green tests. The agent writes a check that fails on the missing behavior; the harness locks it.
- `set_verify_command` records this repo’s build/test. The IDE re-runs it after writes.
- The next turn receives the previous tool calls and results, fitted to the server context window.
- Universal recovery repairs schema errors and retries phantom tool use for weak local models.
- `/goal` stays open until a green oracle closes it. `/worker` continues with the IDE closed.
- `delegate_task` runs explore, general, plan, bugbot, and security-review sub-runs.
- `ask_user` opens a question in the chat and waits. A dismissed question is not consent.
- While a turn runs, Enter queues, steers, or interrupts (`codeforge.ai.busySend`).

### Context Engine

Builds enriched context for LLM requests:

- Budget allocation across wiki, IDE, retrieve, git, MCP, history
- Source ranking (active wiki / open file first)
- Compression via rolling summary + wiki
- Another chat’s checkpoint does not enter this prompt

### Memory Engine

Persistent memory across sessions:

- **Session Wiki**: Per-session Markdown pages + working memory
- **Project Wiki**: Cross-session project knowledge under `{workspace}/.CodeForge/memory/`
- **Temporal Facts**: `validFrom` / `validTo` with supersede
- Sessions and transcripts also live in `~/.CodeForge/ai/state.db`

### Tool Runtime

Native tools for workspace operations. Groups include CORE, web, browser, computer, git, wiki, navigation, files, notebook, media, system, interaction, windows_admin, and MCP.

- File operations, search, retrieve, shell, diagnostics
- Playwright ships with the Windows package, including Chromium
- Desktop computer tools need a grant unless Allow all
- Voice is not implemented. `generate_image` uses an images API when configured, otherwise an SVG poster

### Model Profiles

Per-model profiles under `~/.CodeForge/ai/model-profiles/<server>/<model>/`.

- Class is **weak** or **strong** from protocol evidence, not from the model name
- Auto with no classification uses the weak I/O contract
- Calibrate and revise harness keep a change only when scores improve
- Providers: OpenAI, Anthropic, Gemini, xAI, OpenRouter, llama.cpp, Ollama, LM Studio, vLLM, and any OpenAI-compatible `/v1`

### Policy Engine

- Guardrails, HITL approvals, Default → Assisted → Allow all
- Edit preview, outside-workspace writes, browser grant, desktop grant
- The model cannot grant itself rights
- Secret scrubbing from child process env

### MCP Runtime

- **Inbound**: IDE consumes external MCP tools
- **Outbound**: IDE exposes wiki + retrieve to external clients
- Transport: HTTP and stdio
- Failures surface as `kind: mcp_failed`

### Sandbox Runtime

- Levels: `safe-local`, `restricted` (default), `isolated`, `container` (Docker optional), `unrestricted`
- Windows isolated jail drops the helper to Low integrity. A normal user can run isolated commands without elevation
- Linux: bwrap. macOS: sandbox-exec
- Default: native isolation, no Docker required

### Artifacts / Traces

Large tool/LLM outputs and execution traces under `~/.CodeForge/ai/`. Canvas artifacts live under `{workspace}/.CodeForge/canvas/`.

## Data Flow

1. **User Request** → Agent Runtime
2. **Context Assembly** → Context Engine + Memory Engine
3. **LLM Request** → Model profile → Provider
4. **Tool Calls** → Tool Runtime / MCP Runtime / Sandbox
5. **Validation** → Policy Engine + acceptance gate + oracle
6. **Memory Update** → Memory Engine
7. **Response** → User, only after the finish gates

## Storage

```
~/.CodeForge/
├── skills/ rules/ agents/ automations/ hooks/
├── cli-config.json
├── ai/
│   ├── state.db            # sessions, messages, checkpoints
│   ├── settings.json       # servers, models, MCP
│   ├── prefs.json          # agent and update preferences
│   ├── model-profiles/     # per-server / per-model harness knobs
│   ├── sessions/{id}/      # legacy session files, imported into state.db
│   ├── memory/{wsHash}/
│   ├── artifacts/
│   ├── traces/
│   └── policies/
├── code-index/{wsHash}/
└── model-cache/

{workspace}/.CodeForge/
├── memory/
├── plans/
├── tool-output/
├── canvas/
└── skills/ rules/ agents/ hooks.json
```

## Security Model

1. **Policy Evaluation**: Before each tool call
2. **Approval Flow**: For dangerous operations
3. **Sandbox Execution**: For shell commands
4. **Secret Protection**: API keys not forwarded to shell env
5. **Network Control**: Configurable egress hints at restricted+ levels
6. **No self-grant**: The agent cannot raise its own permissions

# Bringing a new model into CodeForge

The harness classifies models from **protocol evidence**, not from the model name.

## Steps

1. **Open a workspace folder** (File → Open Folder or CodeForge AI: Open Workspace Folder).
2. **Add a server** in CodeForge AI Settings → Models (OpenAI-compatible, Ollama, llama.cpp, …).
3. **Pick the model** in the chat chip (or click its chip under Models).
4. **Class (per model)** — under the model chips on the active server card: `Auto (benchmark)` | `Weak` | `Strong`.
   - New installs default to **Auto** with no classification → effective **weak** I/O contract.
   - A new Auto model without a fresh classification starts a **stealth smoke** (reps **1**, T2/T4/CS2/CS3, `--weak off`). That run writes `calibration.classification` and the weak/strong knobs. No modal; the card shows `Calibrating…` / `Cancel`.
   - While Auto and the effective class is still weak, a banner offers **Open Benchmark** for the full run (reps **3**). Revise harness stays on the Benchmark tab only.
5. **Full calibrate** (Settings → Benchmark, or Command Palette → Calibrate Model Profiles).
   - Suite: packaged `resources/calibrate-bench/` (T2, T4, CS2, CS3).
   - Output: `weak` vs `strong` knobs under `~/.CodeForge/ai/model-profiles/<server>/<model>/`.
6. **Optional revise harness** — Propose–Probe–Compose keeps a candidate only when T2 and T4 improve (see `HEURISTICS.md`).

## What the harness measures

| Signal | Where | Effect |
|--------|--------|--------|
| `badArgs` / native tool calls | `protocolTelemetry` | Transport native vs text; weak vs strong |
| Truncated tool JSON | samples | Write-size cap hysteresis |
| Explore thrash (`exploreCalls` / `exploreQueryRepeats`) | protocol counters | Keep weak knobs when repeats stay high |
| `falseDone` | bench | Oracle / runtime verify gates |

Profiles and rollups stay local under `~/.CodeForge/ai/model-profiles/`. Opt-in quality export can share rollups **without secrets** (no API keys, no workspace paths beyond relative fixture names).

## Troubleshooting

- **MCP Loaded 0 tools** — check the Output channel `CodeForge AI` for `kind: mcp_failed` (timeout / exit / 401).
- **Shell “command not found” on pt-BR Windows** — exit is often `1`, not `9009`; stderr may be OEM. The sandbox decodes CP850 when UTF-8 is invalid; `commandNotFound` also matches the accent-free stem.
- **Node engine warnings** — prefer Node 20 or ≥22 for extension deps (see root `package.json` engines).
- **Thrash / long grep loops on small models** — keep Class on Auto/Weak until calibrate promotes; explore cap applies on the weak I/O class.
- **Where-is / diagnose-only tasks** — use **Explore** mode (chip or `/explore`): find in the repo without edits, shell, or oracle. Use **Agent** for edits and verification.

## What is intentionally later (Fase F)

Do not block local IDE quality on these. Start only when calibrate is green, retrieve is stable, runtime does not lie, and onboarding works:

- Cloud-grade Tab autocomplete
- Bugbot / review SaaS
- Remote cloud index
- Always-on cloud agents / multiplayer

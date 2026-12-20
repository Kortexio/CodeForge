---
name: create-hook
description: Create CodeForge hooks in .CodeForge/hooks.json for preToolUse and beforeShellExecution.
triggers:
  - create hook
  - hooks.json
  - preToolUse
  - beforeShellExecution
  - criar hook
---

# Create a hook

Write `{workspace}/.CodeForge/hooks.json` or `~/.CodeForge/hooks.json`.

Events: `preToolUse`, `beforeShellExecution`. Handlers use `type: "command"`. The script reads JSON on stdin and writes JSON on stdout with `permission`: `allow` or `deny`.

Put scripts under `.CodeForge/hooks/`. Fail-open: a missing script allows the tool. Do not invent other event names.

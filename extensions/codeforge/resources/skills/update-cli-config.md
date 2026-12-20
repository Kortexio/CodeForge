---
name: update-cli-config
description: Edit ~/.CodeForge/cli-config.json for the CodeForge CLI statusline, model, and server.
triggers:
  - cli-config
  - cli config
  - update cli
  - configurar cli
  - config do cli
---

# CLI config

File: `~/.CodeForge/cli-config.json`.

Keys: `statusline` (template with `{model}`, `{workspace}`, `{server}`, `{home}`), optional `model`, optional `serverId`.

Create the file if it is missing. Then run `codeforge config` or `codeforge statusline` to confirm.

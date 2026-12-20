---
name: statusline
description: Configure the CodeForge CLI status line from cli-config.json.
triggers:
  - statusline
  - status line
  - cli status
  - linha de estado
  - barra de estado
---

# Status line

The CLI prints the status line from `~/.CodeForge/cli-config.json` key `statusline`.

Default: `codeforge {model} {workspace}`. Placeholders: `{model}`, `{workspace}`, `{server}`, `{home}`.

After editing, run `codeforge statusline`. Do not invent a VS Code status bar API.

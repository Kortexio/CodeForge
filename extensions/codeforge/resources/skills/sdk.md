---
name: sdk
description: Run the CodeForge agent from a script or CI with the codeforge CLI.
triggers:
  - codeforge cli
  - codeforge agent run
  - agent sdk
  - correr agente no ci
  - script do agente
---

# SDK / CLI

From a script or CI:

```
codeforge agent run --workspace <dir> --task "<text>"
```

Config: `~/.CodeForge/cli-config.json`. Status line: `codeforge statusline`.

The CLI calls the headless runner. The extension must be compiled. Do not use `@cursor/sdk`.

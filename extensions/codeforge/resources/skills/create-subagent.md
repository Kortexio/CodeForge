---
name: create-subagent
description: Create a reusable CodeForge subagent file and run it with delegate_task.
triggers:
  - create subagent
  - custom subagent
  - delegate_task mode
  - criar subagente
  - subagente custom
---

# Create a subagent

Write `.CodeForge/agents/<name>.md` or `~/.CodeForge/agents/<name>.md`.

Frontmatter: `name`, `description`. Body is the subagent prompt.

Run it with `delegate_task` and `mode` equal to that `name`. Built-in modes: `explore`, `general`, `plan`, `bugbot`, `security-review`.

Do not use Agent Factory tenant agents here. Those stay on the architect MCP.

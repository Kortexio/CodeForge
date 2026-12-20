---
name: create-agent
description: Create a reusable CodeForge subagent file for later delegate_task runs.
triggers:
  - create-agent
  - reusable subagent
  - codeforge subagent
  - subagente reutilizavel
  - agente codeforge
---

# Create a CodeForge agent

Write `.CodeForge/agents/<name>.md` with `name`, `description`, and the prompt body.

This is a CodeForge subagent, not an Agent Factory tenant agent and not a Cursor Agent SDK app.

Run it later with `delegate_task` and `mode` set to that name.

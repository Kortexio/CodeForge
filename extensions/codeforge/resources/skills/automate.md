---
name: automate
description: Schedule a CodeForge agent run in ~/.CodeForge/automations while the IDE is open.
triggers:
  - automate agent
  - schedule agent
  - codeforge automation
  - agendar agente
  - automacao codeforge
---

# Automate

Write `~/.CodeForge/automations/<id>.json`:

```
{ "id": "<id>", "schedule": "5m", "workspace": "<abs path>", "task": "<prompt>", "enabled": true }
```

Schedule forms: `5m`, `1h`, `every 30m`. The IDE fires due jobs while it is open.

Tenant workflows use Agent Factory `schedule_workflow`, not this file.

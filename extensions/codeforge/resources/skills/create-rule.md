---
name: create-rule
description: Create a CodeForge rule under .CodeForge/rules or ~/.CodeForge/rules.
triggers:
  - create rule
  - new rule
  - workspace rule
  - criar regra
  - nova regra
---

# Create a rule

Write `.CodeForge/rules/<id>.md` or `~/.CodeForge/rules/<id>.md`.

Frontmatter: `name`, `description`. Use `alwaysApply: true` only when the rule must be in every turn. Otherwise set `globs`.

Body in English. Keep it short and specific. Do not copy Cursor rule paths.

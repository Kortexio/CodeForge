---
name: migrate-to-skills
description: Convert workspace rules or slash notes into CodeForge skills.
triggers:
  - migrate to skills
  - convert rules to skills
  - rules into skills
  - migrar para skills
  - converter regras
---

# Migrate to skills

Read the existing rule or command file. Write one skill per playbook under `.CodeForge/skills/`.

Keep always-on policy as a rule. Move task playbooks to skills with narrow triggers.

Do not delete the source until the skill file exists and the user confirms.

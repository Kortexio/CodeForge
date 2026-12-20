---
name: create-skill
description: Create a CodeForge skill markdown file under .CodeForge/skills or ~/.CodeForge/skills.
triggers:
  - create skill
  - new skill
  - write a skill
  - criar skill
  - nova skill
---

# Create a skill

Write a markdown skill the loader can read. Prefer `.CodeForge/skills/<id>.md` in the workspace, or `~/.CodeForge/skills/<id>.md` for the user.

Frontmatter: `name`, `description`, and at least two `triggers` besides the title. Body in English. Keep the body under 2600 characters.

Do not put Portuguese in the body. Portuguese is allowed only in triggers.

After writing, tell the user the path. The next chat turn loads disk skills.

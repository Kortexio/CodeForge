---
name: autopilot
description: Keep a pull request merge-ready by fixing conflicts, review comments, and CI with gh.
triggers:
  - autopilot
  - merge ready
  - pr comments
  - deixar o pr pronto
  - ci do pr
---

# Autopilot

Use `gh` to read PR comments, checks, and merge state.

Fix conflicts on the branch. Address each review comment or say why it stays. Re-run failed checks after a real fix.

Do not merge unless the user asked. Do not skip hooks.

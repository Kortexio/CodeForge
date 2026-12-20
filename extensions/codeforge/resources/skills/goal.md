---
name: goal
description: Persist a session goal with /goal, create_goal, and update_goal until it is done.
triggers:
  - /goal
  - session goal
  - create_goal
  - objetivo da sessao
  - meta da sessao
---

# Goal

`/goal <text>` or `create_goal` stores the goal on the session. The open goal is injected into later turns.

`update_goal` with `action: done` closes it. `action: replace` sets new text. `/goal done` also closes it.

Keep working until the goal is done or the user cancels.

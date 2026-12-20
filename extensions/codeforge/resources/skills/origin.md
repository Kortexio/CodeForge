---
name: origin
description: Diagnose the configured git remote and auth for the current host.
triggers:
  - git remote
  - origin remote
  - remote auth
  - remote do git
  - autenticacao do remote
---

# Origin / remote

Run `git remote -v` and `git status`. Check whether `origin` exists and whether fetch or push fails.

Fix the remote URL or tell the user to sign in to that host. Do not use origin.cursor.com. Do not print tokens.

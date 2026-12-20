---
name: split-to-prs
description: Split work into small pull requests with gh after a plan.
triggers:
  - split to prs
  - split into pull requests
  - small prs
  - partir em prs
  - dividir pull requests
---

# Split to PRs

Write a short plan of independent slices. Wait for the user to confirm.

Then create one branch and one `gh pr create` per slice. Keep each PR reviewable. Do not force-push. Do not mix unrelated changes.

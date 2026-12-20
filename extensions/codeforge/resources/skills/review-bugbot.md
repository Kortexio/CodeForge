---
name: review-bugbot
description: Review the current diff for bugs with the local bugbot subagent.
triggers:
  - review-bugbot
  - bugbot
  - find bugs in the diff
  - rever bugs
  - caca bugs
---

# Bugbot review

Call `delegate_task` with `mode: bugbot`. The subagent is read-only and inspects the git diff.

Report defects with path and line. Do not call a remote Bugbot service. Do not edit files in this review.

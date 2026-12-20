---
name: review
description: Ask whether the user wants a bug review or a security review, then run that path.
triggers:
  - code review
  - review the diff
  - review changes
  - revisao de codigo
  - rever o diff
---

# Review

If the user did not say bugs or security, ask which one.

Bugs: `/review-bugbot` or `delegate_task` mode `bugbot`. Security: `/review-security` or mode `security-review`.

Both modes are read-only and report path and line. Do not edit during the review.

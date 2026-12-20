---
name: review-security
description: Review the current diff for security issues with the local security-review subagent.
triggers:
  - review-security
  - security review
  - security-review
  - revisao de seguranca
  - rever seguranca
---

# Security review

Call `delegate_task` with `mode: security-review`. The subagent is read-only.

Look for auth gaps, injection, secrets in source, and unsafe defaults. Report path and line. Do not print secret values. Do not edit files in this review.

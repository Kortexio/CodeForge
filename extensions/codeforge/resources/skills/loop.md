---
name: loop
description: Repeat a chat prompt with /loop on an interval, or run the .CodeForge/loop check cycle.
triggers:
  - /loop
  - loop 5m
  - repeat every
  - repetir a cada
  - ciclo de checks
---

# Loop

Chat timer: `/loop 5m <prompt>` repeats while the session is open. `/loop stop` ends it. Minimum interval 15s.

Check cycle: `.CodeForge/loop/` holds checks.lock, results, and habits. Use that when the user wants a scored experiment loop, not a chat timer.

Do not sleep in the model.

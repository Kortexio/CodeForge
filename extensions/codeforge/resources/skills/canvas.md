---
name: canvas
description: Create or update a durable canvas artifact with canvas_write and reopen the same id.
triggers:
  - canvas artifact
  - canvas_write
  - durable canvas
  - artefacto canvas
  - painel canvas
---

# Canvas

Call `canvas_write` with `id`, `title`, and `content`. Optional `format`: `md` or `html`.

The file lands in `.CodeForge/canvas/<id>.md` or `.html` and opens beside the chat. The same `id` replaces and reopens that artifact.

Do not write Cursor `.canvas.tsx` files. The Python snippet panel is not this artifact.

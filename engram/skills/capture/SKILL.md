---
name: capture
description: Use when the user marks a fact "always", "every time", or "stop forgetting", says "remember this", or asks to save something to memory.
---

# engram capture

Memory is plain record files, one per fact, listed in each store's `INDEX.md`. The `# engram` block in session context shows both indexes; each heading names the store's record folder (`## global — <absolute folder>/<name>.md; open if its line is relevant`, and the same for `## project`).

1. Dupe check first: compare the fact against the index lines in the `# engram` block.
2. Propose to the user, once: a new record, or, if an existing record covers the same fact, a replacement of it (same name, `--replace`). Give name (kebab-case slug), scope (`global` or `project`), one-line summary (200 characters at most; the script refuses longer), short body. Wait for an explicit yes. Never write without it.
3. On yes, save with the script, body on stdin, first line is the summary:

```
node "${CLAUDE_SKILL_DIR}/save.mjs" --scope <global|project> --name <slug> [--replace] <<'EOF'
<one-line summary>
<short body>
EOF
```

   The script refuses to overwrite an existing record without `--replace`.
4. Confirm the path it prints.

To prune, forget or remove a record, read `${CLAUDE_SKILL_DIR}/prune.md` (only then).

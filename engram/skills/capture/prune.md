# Pruning a record

1. Name the record to remove (from the `# engram` index lines) and its scope, and wait for an explicit yes. Never remove without it.
2. On yes, run `save.mjs` from the directory this file is in:

```
node "<this file's directory>/save.mjs" --remove --scope <global|project> --name <slug>
```

   It deletes the record file and its `INDEX.md` line. It exits non-zero if no such record exists.
3. Confirm what it printed.

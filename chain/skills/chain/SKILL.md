---
name: chain
description: Hand a long job to a chain of fresh `claude -p` generations that each run to a torch and start the next, until the Done-when condition holds. Use when the user asks to run work in a chain, or types /chain:chain. Never start one unasked.
argument-hint: "Done when: <condition checkable against the repo or world>"
---

# /chain:chain

The condition is `$ARGUMENTS`. When the user asked in prose, write the `Done when:` from their ask and name it in the first line of your reply. It must be checkable against the repo or the world; a process verb never terminates.

1. Make up a 2-4 word name for the run from the condition; the user does not name runs. Create the run and note the printed run dir (`<run>`). When the condition is a runnable command, add `--check "<command>"` so the driver runs it before accepting DONE; without it the run's record says the Done-when was unchecked:

   ```
   chain new --goal "<the condition>" --name "<name>" [--check "<command>"]
   ```

2. Run torch:prepare in normal mode and Measure the torch with `torch fit`; recompress if over. Write it with the Write tool to `<run>/gen-0.torch.md`. Chain mode is the write gate: do not stash.

3. Launch the driver:

   ```
   chain start <run> --detach
   ```

4. Reply with the run dir and `chain status <run>` (`chain status <run> --json` for machine-readable state) as the way to read the run. With the dashboard plugin installed, the dashboard (`dashboard dashboard`, then the Work tab, where a run opens in a drawer) also shows it.

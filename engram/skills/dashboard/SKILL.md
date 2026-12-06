---
name: dashboard
description: Open the engram dashboard in the browser from inside a chat: start `engram dashboard` in the background and hand back its URL. Use when the user asks to open or show the dashboard, to watch a chain run, or to read its API from the shell.
---

# /engram:dashboard

1. Start the server with the Bash tool, `run_in_background: true`, from the project directory whose store you want:

   ```
   engram dashboard
   ```

   Never run it in the foreground: the server lives until its tab stops heartbeating, so a foreground call hangs.

2. Read the background task's output until the line `engram dashboard — http://127.0.0.1:<port>/#t=<token>` appears. The CLI opens that URL itself (`open` on macOS, `xdg-open` on Linux, `start` on Windows, or `$ENGRAM_BROWSER` when set) — do not open it again.

3. Reply in one line: the URL. If no browser tab appeared, the URL is the fallback to open by hand.

`tab=work` in the URL fragment (`#t=<token>&tab=work`) opens the Work tab; add `&run=<slug>/<run>` to open that chain run in its focus panel. `tab=chain` still works and lands on Work.

To read the API of the always-on dashboard (the store of the directory it was started in, not a plain `engram dashboard`), use `engram api <path>` (e.g. `engram api /api/ping`); never read the token file in a shell command.

Failures, reported in one line each:
- `engram: command not found` — the engram plugin's `bin/` is not on PATH; enable the engram plugin and restart Claude Code.
- The task exits before the URL line — show its last output lines; do not retry.

The server exits about a minute after the tab closes. That task-completion notice is expected: do not relaunch and do not report it unless asked.

// chain test harness. A fake `claude` (and pgrep/wsh/osascript/caffeinate) on PATH stands in for the real binary.
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, chmodSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { newRun } from "../lib/chain-supervisor.mjs";

export const BIN = resolve(dirname(fileURLToPath(import.meta.url)), "..", "bin", "chain");

export const FAKE_CLAUDE = `#!/bin/sh
d="$FAKE_DIR"
[ "$1" = auth ] && { [ -f "$d/logged-out" ] && exit 1; exit 0; }
n=$(cat "$d/count" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "$d/count"
printf '%s\\0' "$@" > "$d/args-$n"
env > "$d/env-$n"
pwd > "$d/cwd-$n"
[ -f "$d/call-$n.sh" ] && . "$d/call-$n.sh"
[ -f "$d/call-$n.out" ] && cat "$d/call-$n.out"
exit 0
`;
export const FAKE_PGREP = `#!/bin/sh
[ -f "$FAKE_DIR/pgrep-hit" ] && [ "$2" = "$(cat "$FAKE_DIR/pgrep-hit")" ] && { echo 4242; exit 0; }
exit 1
`;
export const FAKE_LOGGER = (name) => `#!/bin/sh
echo "$*" >> "$FAKE_DIR/${name}.log"
[ -f "$FAKE_DIR/${name}-fail" ] && exit 1
exit 0
`;
export const FAKE_CAFFEINATE = `#!/bin/sh
echo "$*" >> "$FAKE_DIR/caffeinate.log"
shift
exec "$@"
`;

export function executable(path, body) { writeFileSync(path, body); chmodSync(path, 0o755); }

export function world() {
  const base = mkdtempSync(join(tmpdir(), "engram-chain-"));
  const w = { base, cfg: join(base, "cfg"), proj: join(base, "proj"), bin: join(base, "bin"), fake: join(base, "fake") };
  for (const d of [w.cfg, w.bin, w.fake, join(w.proj, ".git")]) mkdirSync(d, { recursive: true });
  executable(join(w.bin, "claude"), FAKE_CLAUDE);
  executable(join(w.bin, "pgrep"), FAKE_PGREP);
  executable(join(w.bin, "osascript"), FAKE_LOGGER("osascript"));
  executable(join(w.bin, "caffeinate"), FAKE_CAFFEINATE);
  process.env.CLAUDE_CONFIG_DIR = w.cfg;
  process.env.FAKE_DIR = w.fake;
  process.env.XDG_CONFIG_HOME = join(w.base, "xdg");
  process.env.GIT_CONFIG_GLOBAL = "/dev/null";
  process.env.PATH = [w.bin, dirname(process.execPath), "/usr/bin", "/bin"].join(":");
  delete process.env.CUT_THRESHOLD_TOKENS;
  delete process.env.CLAUDECODE;
  return w;
}

export const done = (w) => rmSync(w.base, { recursive: true, force: true });

export function startRun(w, { torch = "# build the thing\n\n## Next   step one\n## Where  /proj", budgets = {}, check, goal = "Done when: the thing exists" } = {}) {
  const torchFile = join(w.base, "opener.md");
  writeFileSync(torchFile, torch);
  const runDir = newRun({ goal, check, torch: torchFile, cwd: w.proj });
  const run = JSON.parse(readFileSync(join(runDir, "run.json"), "utf8"));
  run.budgets = { ...run.budgets, ...budgets };
  writeFileSync(join(runDir, "run.json"), JSON.stringify(run));
  return runDir;
}

export const result = (usd) => ({ type: "result", subtype: "success", total_cost_usd: usd });
export const say = (text) => ({ type: "assistant", message: { content: [{ type: "text", text }] } });
export const heredoc = (path, body) => `cat > '${path}' <<'TORCH_EOF'\n${body}\nTORCH_EOF`;

export function call(w, n, { sh = "", out = [] } = {}) {
  writeFileSync(join(w.fake, `call-${n}.sh`), sh + "\n");
  if (out.length) writeFileSync(join(w.fake, `call-${n}.out`), out.map((e) => JSON.stringify(e)).join("\n") + "\n");
}

export const argsOf = (w, n) => readFileSync(join(w.fake, `args-${n}`), "utf8").split("\0").slice(0, -1);
export const promptOf = (w, n) => argsOf(w, n)[argsOf(w, n).indexOf("-p") + 1];
export const calls = (w) => (existsSync(join(w.fake, "count")) ? Number(readFileSync(join(w.fake, "count"), "utf8")) : 0);

export function harness() {
  const logs = [], tells = [], waits = [];
  return { logs, tells, waits, opts: { log: (m) => logs.push(m), notify: (m) => tells.push(m), sleep: async (ms) => { waits.push(ms); } } };
}

export function chain(w, args) {
  return execFileSync(BIN, args, { cwd: w.proj, env: process.env, encoding: "utf8" });
}

export function gitRepo(w) {
  rmSync(join(w.proj, ".git"), { recursive: true, force: true });
  const git = (...args) => execFileSync("git", ["-C", w.proj, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" });
  git("init", "-q", "-b", "main");
  writeFileSync(join(w.proj, "README.md"), "x\n");
  git("add", ".");
  git("commit", "-q", "-m", "init");
  return git;
}

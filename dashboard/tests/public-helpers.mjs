// Team listener fixtures: a temp config dir with chain runs on disk and a fake my-watcher provider.
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { request as httpRequest } from "node:http";
import { driverEvent, appendDriverEvent } from "../../chain/lib/driver-events.mjs";

export const ADMIN_TOKEN = "0123456789abcdef0123456789abcdef";
export const SECRET = "glpat-AbCdEfGhIjKlMnOpQrStUv";
export const PASSWORD = "hunter2hunter2";

const ev = (o) => JSON.stringify(o);

export function writeRun(cfg, slug, run, { cwd, gens = 1, done = false, blocked = null, cleared = false, stopped = false, driver }) {
  const dir = join(cfg, "chain", slug, run);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "run.json"), JSON.stringify({
    goal: `Done when: ${SECRET} is gone`, name: "fixture", check: "secret-check.sh --token abc", cwd, started: "2026-11-04T14:00:00.000Z", budgets: {}, origin_session: null,
  }));
  writeFileSync(join(dir, "gen-0.torch.md"), `# Review\n\n## Next   /team:review ${cwd}/x\n## Where  ${cwd}/repo\nmail me at dev@example.com password=${PASSWORD}\n`);
  for (let n = 1; n <= gens; n++) {
    const lines = [
      ev({ type: "system", subtype: "init", session_id: "11111111-2222-3333-4444-555555555555" }),
      ev({ type: "assistant", message: { content: [{ type: "text", text: `Looking at the diff. Reach me at dev@example.com. token=${SECRET}` }] } }),
      ev({ type: "assistant", message: { content: [{ type: "thinking", thinking: "private reasoning" }] } }),
      ev({ type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Read", input: { file_path: `${cwd}/repo/src/a.js`, offset: 5 } }] } }),
      ev({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: `RESULT-BODY ${SECRET} db row alice@corp.example` }] } }),
      ev({ type: "assistant", message: { content: [{ type: "tool_use", id: "t2", name: "Bash", input: { command: `curl -H "Authorization: Bearer ${SECRET}" https://x`, description: "Fetch the MR diff" } }] } }),
      ev({ type: "assistant", message: { content: [{ type: "tool_use", id: "t3", name: "mcp__mysql-dev-ro__mysql_query", input: { query: "SELECT secret_col FROM users", description: "INPUT-DESCRIPTION-LEAK" } }] } }),
      ev({ type: "assistant", message: { content: [{ type: "tool_use", id: "t4", name: "Skill", input: { skill: "team:review", args: "ARGS-LEAK" } }] } }),
      ev({ type: "assistant", parent_tool_use_id: "t4", message: { content: [{ type: "text", text: "SUBAGENT-TEXT" }] } }),
      ev({ type: "result", subtype: "success", total_cost_usd: 2.83, result: "done" }),
    ];
    writeFileSync(join(dir, `gen-${n}.jsonl`), `${lines.join("\n")}\n`);
  }
  if (blocked) writeFileSync(join(dir, `gen-${gens}.torch.md`), `# Review\n\n## Next   BLOCKED: ${blocked}\n## Where  here\n`);
  if (done) writeFileSync(join(dir, "DONE"), "");
  if (cleared) writeFileSync(join(dir, "CLEARED"), "");
  if (stopped) writeFileSync(join(dir, "STOP"), "");
  const events = (driver ?? [
    ["2026-11-04T14:00:01.000Z", "launch", { gen: 1, attempt: 1, from: 0, cut: 200000, model: "opus", effort: null }],
    ["2026-11-04T14:20:00.000Z", "generation-ended", { gen: gens, attempt: 1, how: "exit", exit: 0, found: done ? "done" : "torch", overcap: false, why: null, spent: 2.83 }],
    ...(done ? [["2026-11-04T14:20:01.000Z", "done", { gen: gens, checked: true }]] : []),
    ["2026-11-04T14:00:00.500Z", "dirty-tree", { cwd: "/Users/alice/work/plugins" }],
  ]).map(([ts, kind, fields]) => driverEvent(kind, fields, ts));
  writeFileSync(join(dir, "driver.log"), events.map((e) => `${e.ts} ${e.text}\n`).join(""));
  for (const event of events) appendDriverEvent(dir, event);
  return dir;
}

export function fixture() {
  const base = mkdtempSync(join(tmpdir(), "engram-public-"));
  const cfg = join(base, "cfg");
  const proj = join(base, "proj");
  const cwd = join(base, "home", "app");
  mkdirSync(join(cfg, "engram"), { recursive: true });
  mkdirSync(join(proj, ".git"), { recursive: true });
  mkdirSync(cwd, { recursive: true });
  writeFileSync(join(cfg, "engram-dashboard.token"), `${ADMIN_TOKEN}\n`);

  const reviewDone = writeRun(cfg, "app", "20261104-140000", { cwd, done: true });
  const qaBlocked = writeRun(cfg, "app", "20261104-150000", { cwd, blocked: "Which fingerprint should QA use?" });
  const workRun = writeRun(cfg, "app", "20261104-160000", { cwd, done: true });
  const clearedRun = writeRun(cfg, "app", "20261104-170000", { cwd, done: true, cleared: true });
  const qaOther = writeRun(cfg, "app", "20261104-180000", { cwd, done: true });
  const outside = join(base, "elsewhere");
  mkdirSync(outside, { recursive: true });

  const run = (label, status, run_dir, extra = {}) => ({ label, status, tone: "good", detail: "DETAIL-LEAK", updated: "2026-11-04T14:20:00.000Z", from: null, run_dir, cost: 9.99, ...extra });
  const out = {
    title: "Code reviews",
    note: null,
    checked: "2026-11-04T22:00:00.000Z",
    items: [
      {
        key: "PROJ-1", url: "https://jira.example/browse/PROJ-1", title: "Fix the thing", status: "Ready For QA", tone: "plain",
        people: [{ role: "Assignee", name: "Alice Example", id: "ACCOUNT-ID-LEAK", slug: "alice-example" }, { role: "Reporter", name: "Rita Reporter" }],
        error: { message: "ERROR-LEAK" }, skipped: null,
        runs: [run("qa", "qa-review", qaBlocked), run("work", "done", workRun), run("qa", "pass", clearedRun)],
        children: [{
          key: "svc!12", url: "https://gitlab.example/svc/-/merge_requests/12", title: "PROJ-1 - Fix the thing", status: "opened", tone: "live", extra: "EXTRA-LEAK",
          people: [{ role: "Author", name: "Carol Coder", username: "carol-gl", slug: "carol-coder", email: "carol@corp.example" }],
          runs: [run("0d20239a", "done", reviewDone), run("deadbeef", "done", join(outside, "nope"))],
        }],
      },
      {
        key: "PROJ-2", url: "https://jira.example/browse/PROJ-2", title: "No owner known", status: "Ready For QA",
        runs: [run("qa", "pass", qaOther)], children: [],
      },
      { key: "PROJ-3", url: "https://jira.example/browse/PROJ-3", title: "Nothing to show", status: "Released", people: [], runs: [run("review-ready", "no-mr", null, { run_dir: undefined })], children: [] },
    ],
  };
  const providerPath = join(base, "provider.mjs");
  writeFileSync(providerPath, `console.log(${JSON.stringify(JSON.stringify(out))});\n`);
  writeFileSync(join(cfg, "engram", "config.json"), JSON.stringify({ dashboard: { work: [{ name: "fixture", command: [process.execPath, providerPath] }] } }));
  return { base, cfg, proj, cwd, out, dirs: { reviewDone, qaBlocked, qaOther }, cleanup: () => rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) };
}

export function request(port, path, { method = "GET", host, headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, path, method, headers: { host: host ?? `127.0.0.1:${port}`, ...headers } }, (res) => {
      let text = "";
      res.on("data", (c) => (text += c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

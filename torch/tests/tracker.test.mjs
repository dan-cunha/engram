// The tracker contract: engram runs `tracker.command <verb>` and reads JSON; an adapter such as the gitlab-jira one in dashboard speaks GitLab and Jira. Run: node --test tests/
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync, realpathSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync, spawnSync } from "node:child_process";
import { BIN } from "./cli-helpers.mjs";
import { gitRepo, fakeAdapter } from "./tracker-helpers.mjs";
import { trackerCommand, trackerConfig, trackerSettled, trackerBranch, trackerIssue } from "../lib/tracker.mjs";
import { renderDraft } from "../lib/torch.mjs";
import { evaluateBlockedStash } from "../lib/stash.mjs";
import { projectKey } from "../lib/project-key.mjs";

let base, cfg, proj, priorConfigDir;
before(() => {
  base = mkdtempSync(join(tmpdir(), "engram-tracker-"));
  cfg = join(base, "cfg");
  proj = join(base, "proj");
  mkdirSync(join(proj, ".git"), { recursive: true });
  priorConfigDir = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = cfg;
});
after(() => {
  if (priorConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = priorConfigDir;
  rmSync(base, { recursive: true, force: true });
});

const PATH_WITHOUT_TRACKER_TOOLS = `${dirname(process.execPath)}:/usr/bin:/bin`;
const writeConfig = (dir, config) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "config.json"), JSON.stringify(config));
};
const setGlobal = (config) => { rmSync(cfg, { recursive: true, force: true }); writeConfig(join(cfg, "torch"), config); };
const setProject = (config) => { rmSync(join(proj, ".torch"), { recursive: true, force: true }); if (config) writeConfig(join(proj, ".torch"), config); };
const useCommand = (command) => { setProject(null); setGlobal({ tracker: { command } }); };

const FAKE = `
import { readFileSync, appendFileSync } from "node:fs";
const [flag, log, verb, ...rest] = process.argv.slice(2);
const input = verb === "settled" ? readFileSync(0, "utf8") : "";
appendFileSync(log, JSON.stringify({ verb, rest, cwd: process.cwd(), input }) + "\\n");
if (verb === "settled") {
  const tickets = [...input.matchAll(/\\bT-\\d+\\b/g)].map((m) => m[0]);
  console.log(JSON.stringify({
    missing: tickets.length ? [] : ["names no ticket"],
    refs: tickets.map((t) => ({ label: "ticket " + t, state: "Shipped", settled: t !== "T-2" })),
    reasons: { live: "a ticket is not shipped", settled: "all tickets shipped" },
  }));
} else if (rest[0] === "feat/broken") {
  console.log(JSON.stringify({ issue: null, review: null, review_unknown: "PR lookup failed — check by hand" }));
} else {
  console.log(JSON.stringify({ issue: "T-7", review: { line: "PR #5 open" } }));
}`;
const fakeCommand = (name = "fake.mjs") => {
  const script = fakeAdapter(join(base, name), FAKE);
  const log = join(base, `${name}.log`);
  rmSync(log, { force: true });
  return { command: [script, "--log", log], calls: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []) };
};
const ISSUE_ADAPTER = `
const [verb, name] = process.argv.slice(2);
if (verb === "issue") console.log(JSON.stringify({ issue: /[A-Z]+-\\d+/.exec(name)?.[0] ?? null }));
else if (process.env.REVIEW_LOOKUP === "garbage") console.log("<html>");
else if (process.env.REVIEW_LOOKUP === "unknown") console.log(JSON.stringify({ issue: null, review: null, review_unknown: "PR lookup failed — check by hand" }));
else process.exit(1);`;
const issueAdapter = () => [fakeAdapter(join(base, `issue-adapter-${Math.random().toString(36).slice(2)}.mjs`), ISSUE_ADAPTER)];
const OLD_ADAPTER = `
const [verb, name] = process.argv.slice(2);
if (verb !== "branch") { console.error("unknown verb " + verb); process.exit(2); }
console.log(JSON.stringify({ issue: /[A-Z]+-\\d+/.exec(name)?.[0] ?? null, review: { line: "PR #9 open" } }));`;
const oldAdapter = () => [fakeAdapter(join(base, `old-adapter-${Math.random().toString(36).slice(2)}.mjs`), OLD_ADAPTER)];
const brokenCommand = (body) => [fakeAdapter(join(base, `broken-${Math.random().toString(36).slice(2)}.mjs`), body)];

test("with no config file there is no tracker command", () => {
  setProject(null);
  rmSync(cfg, { recursive: true, force: true });
  assert.equal(trackerCommand(proj), null);
  assert.deepEqual(trackerConfig(proj), {});
});

test("null or [] in the global config means no tracker; a malformed command is no tracker", () => {
  setProject(null);
  setGlobal({ tracker: { command: [] } });
  assert.equal(trackerCommand(proj), null);
  setGlobal({ tracker: { command: null } });
  assert.equal(trackerCommand(proj), null);
  setGlobal({ tracker: { command: "not-an-array" } });
  assert.equal(trackerCommand(proj), null);
});

const quietly = (t) => t.mock.method(console, "error", () => {});

test("a project tracker.command is ignored and the global one is used", (t) => {
  quietly(t);
  setGlobal({ tracker: { command: ["global-cmd"] } });
  setProject({ tracker: { command: ["project-cmd", "--flag"] } });
  assert.deepEqual(trackerCommand(proj), ["global-cmd"]);
  setProject(null);
});

test("a project tracker.command is ignored when no global command is set: there is no tracker", (t) => {
  quietly(t);
  rmSync(cfg, { recursive: true, force: true });
  setProject({ tracker: { command: ["project-cmd"] } });
  assert.equal(trackerCommand(proj), null);
  setProject(null);
});

test("a project tracker.command of [] or null switches the tracker off, over a global and over no global command", (t) => {
  const warn = quietly(t);
  for (const off of [[], null]) {
    setGlobal({ tracker: { command: ["global-cmd"] } });
    setProject({ tracker: { command: off } });
    assert.equal(trackerCommand(proj), null, `over global, ${JSON.stringify(off)}`);
    rmSync(cfg, { recursive: true, force: true });
    assert.equal(trackerCommand(proj), null, `over no global command, ${JSON.stringify(off)}`);
  }
  assert.equal(warn.mock.callCount(), 0);
  setProject(null);
});

let projectCounter = 0;
const freshProject = (trackerSection) => {
  const dir = join(base, `warn-proj-${projectCounter++}`);
  mkdirSync(join(dir, ".git"), { recursive: true });
  if (trackerSection !== undefined) writeConfig(join(dir, ".torch"), { tracker: trackerSection });
  return dir;
};
const projectConfigFile = (dir) => join(dir, ".torch", "config.json");
const globalConfigFile = () => join(cfg, "torch", "config.json");

test("a project tracker.command warns once per project config file, naming the global config file", (t) => {
  const warn = quietly(t);
  setGlobal({ tracker: { command: ["global-cmd"] } });
  const first = freshProject({ command: ["project-cmd"] });
  for (let i = 0; i < 3; i++) assert.deepEqual(trackerCommand(first), ["global-cmd"]);
  assert.equal(warn.mock.callCount(), 1);
  const [message] = warn.mock.calls[0].arguments;
  assert.ok(message.includes(projectConfigFile(first)), message);
  assert.ok(message.includes(globalConfigFile()), message);

  trackerCommand(freshProject({ command: ["project-cmd"] }));
  assert.equal(warn.mock.callCount(), 2);
});

test("a project tracker.command of false, off or empty text warns, still uses global, and says how to switch the tracker off", (t) => {
  const warn = quietly(t);
  setGlobal({ tracker: { command: ["global-cmd"] } });
  for (const value of [false, "off", ""]) {
    const dir = freshProject({ command: value });
    assert.deepEqual(trackerCommand(dir), ["global-cmd"], JSON.stringify(value));
    const [message] = warn.mock.calls.at(-1).arguments;
    assert.ok(message.includes("to switch the tracker off for this project use [] or null"), message);
    assert.ok(message.includes(`to change the adapter, set it in ${globalConfigFile()}`), message);
  }
  assert.equal(warn.mock.callCount(), 3);
});

test("a different bad value in the same project config file warns again; the same value does not", (t) => {
  const warn = quietly(t);
  setGlobal({ tracker: { command: ["global-cmd"] } });
  const dir = freshProject({ command: ["one"] });
  trackerCommand(dir);
  trackerCommand(dir);
  assert.equal(warn.mock.callCount(), 1);
  writeConfig(join(dir, ".torch"), { tracker: { command: ["two"] } });
  trackerCommand(dir);
  trackerCommand(dir);
  assert.equal(warn.mock.callCount(), 2);
});

test("a project tracker section that is not an object warns, merges none of its keys, and the global command applies", (t) => {
  const warn = quietly(t);
  setGlobal({ tracker: { command: ["global-cmd"] } });
  for (const section of [["node", "adapter.mjs"], "node adapter.mjs", 7]) {
    const dir = freshProject(section);
    assert.deepEqual(trackerConfig(dir), { command: ["global-cmd"] }, JSON.stringify(section));
    assert.deepEqual(trackerCommand(dir), ["global-cmd"]);
    const [message] = warn.mock.calls.at(-1).arguments;
    assert.ok(message.includes(projectConfigFile(dir)) && message.includes(globalConfigFile()), message);
  }
  assert.equal(warn.mock.callCount(), 3);
});

test("a project config without tracker.command is silent", (t) => {
  const warn = quietly(t);
  const silentProj = freshProject();
  setGlobal({ tracker: { command: ["global-cmd"] } });
  assert.deepEqual(trackerCommand(silentProj), ["global-cmd"]);
  writeConfig(join(silentProj, ".torch"), { tracker: {}, stash: {} });
  assert.deepEqual(trackerCommand(silentProj), ["global-cmd"]);
  assert.equal(warn.mock.callCount(), 0);
});

test("a custom command gets the verb last, the text on stdin, and the repo root as cwd for branch", () => {
  const fake = fakeCommand();
  useCommand(fake.command);
  const settled = trackerSettled(proj, "ship T-1 and T-2");
  assert.deepEqual(settled.refs.map((r) => [r.label, r.settled]), [["ticket T-1", true], ["ticket T-2", false]]);
  const repo = gitRepo(join(base, "custom-repo"), { branch: "feat/x" });
  const branch = trackerBranch(proj, repo, "feat/x");
  assert.deepEqual(branch, { issue: "T-7", review: { line: "PR #5 open" }, reviewUnknown: null });
  const [first, second] = fake.calls();
  assert.deepEqual([first.verb, first.rest, first.input, first.cwd], ["settled", [], "ship T-1 and T-2", realpathSync(proj)]);
  assert.deepEqual([second.verb, second.rest, second.cwd], ["branch", ["feat/x"], realpathSync(repo)]);
});

test("an adapter that is missing, exits non-zero, or prints non-JSON never retires and never throws", () => {
  const missing = ["/nonexistent/tracker-adapter"];
  const exits = brokenCommand(`console.error("bad things\\nsecond line"); process.exit(3);`);
  const garbage = brokenCommand(`console.log("<html>");`);
  const array = brokenCommand(`console.log("[]");`);
  const noShape = brokenCommand(`console.log("{}");`);
  const failureOf = (command) => { useCommand(command); return trackerSettled(proj, "card PROJ-1").failure; };
  assert.match(failureOf(missing), /ENOENT/);
  assert.match(failureOf(exits), /exited 3: bad things$/);
  assert.match(failureOf(garbage), /non-JSON response$/);
  assert.match(failureOf(array), /non-JSON response$/);
  assert.match(failureOf(noShape), /malformed response$/);
  for (const command of [missing, exits, garbage]) {
    useCommand(command);
    const b = trackerBranch(proj, proj, "feat/PROJ-1-x");
    assert.equal(b.issue, null);
    assert.equal(b.review, null);
    assert.match(b.reviewUnknown, /^review lookup failed \(/);
  }
});

test("a configured command that cannot be started is reported as such, naming it, not as no tracker", () => {
  const notExecutable = join(base, "not-executable-tracker");
  writeFileSync(notExecutable, "#!/bin/sh\n", { mode: 0o644 });
  for (const [command, code] of [[["/nonexistent/tracker-adapter"], "ENOENT"], [[notExecutable], "EACCES"]]) {
    useCommand(command);
    const expected = `configured tracker command could not be run: ${command[0]} (${code})`;
    assert.equal(trackerSettled(proj, "card PROJ-1").failure, expected);
    assert.equal(trackerBranch(proj, proj, "feat/PROJ-1-x").reviewUnknown, `review lookup failed (${expected})`);
  }
});

test("a missing working directory is reported as the directory, not as an unrunnable command", () => {
  const fake = fakeCommand();
  useCommand(fake.command);
  const gone = join(base, "gone-repo");
  assert.equal(trackerBranch(proj, gone, "feat/x").reviewUnknown, `review lookup failed (tracker working directory does not exist: ${gone})`);
  assert.equal(trackerIssue(proj, gone, "feat/x"), null);
  assert.deepEqual(fake.calls(), []);
  const goneProject = join(base, "gone-project");
  assert.equal(trackerSettled(goneProject, "ship T-1").failure, `tracker working directory does not exist: ${goneProject}`);
});

test("with no tracker configured trackerSettled says so and spawns nothing", () => {
  setProject(null);
  setGlobal({});
  const spawn = () => assert.fail("spawned");
  assert.equal(trackerSettled(proj, "card PROJ-1", spawn).failure, "no tracker configured (tracker.command)");
});

test("an unstartable configured command is reported as configured", () => {
  useCommand(["/nonexistent/tracker-adapter"]);
  const unstartable = () => ({ error: Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" }) });
  assert.match(trackerSettled(proj, "card PROJ-1", unstartable).failure, /^configured tracker command could not be run: /);
});

test("the issue verb is sent with the branch name from the repo root, and engram reads the key from the reply", () => {
  const fake = fakeCommand();
  useCommand(fake.command);
  const repo = gitRepo(join(base, "issue-repo"), { branch: "feat/x" });
  assert.equal(trackerIssue(proj, repo, "feat/x"), "T-7");
  const [call] = fake.calls();
  assert.deepEqual([call.verb, call.rest, call.cwd], ["issue", ["feat/x"], realpathSync(repo)]);
  useCommand(issueAdapter());
  assert.equal(trackerIssue(proj, repo, "feat/PROJ-3-x"), "PROJ-3");
  assert.equal(trackerIssue(proj, repo, "feat/plain"), null);
});

test("an adapter without the issue verb, a missing or failing one, or no tracker gives no key and never throws", () => {
  for (const command of [oldAdapter(), ["/nonexistent/tracker-adapter"], brokenCommand(`process.exit(1);`), brokenCommand(`console.log("<html>");`), brokenCommand(`console.log("{}");`), brokenCommand(`console.log(JSON.stringify({ issue: 7 }));`), [], null]) {
    useCommand(command);
    assert.equal(trackerIssue(proj, proj, "feat/PROJ-1-x"), null);
  }
});

test("a whitespace-only issue reply is no key, so the draft falls back to branch's issue", () => {
  useCommand(brokenCommand(`console.log(JSON.stringify({ issue: "  \\n " }));`));
  assert.equal(trackerIssue(proj, proj, "feat/PROJ-1-x"), null);
  const repo = gitRepo(join(base, "blank-issue"), { branch: "feat/x" });
  const r = renderDraft({ cwd: repo, tracker: { issue: () => trackerIssue(proj, repo, "feat/x"), branch: () => ({ issue: "OLD-2", review: null, reviewUnknown: null }) } });
  assert.match(whereOf(r.text), / · OLD-2$/);
});

test("with no tracker configured nothing is asked and the answers are empty", () => {
  for (const command of [[], null]) {
    useCommand(command);
    assert.match(trackerSettled(proj, "card PROJ-1").failure, /no tracker configured/);
    assert.deepEqual(trackerBranch(proj, proj, "feat/PROJ-1-x"), { issue: null, review: null });
  }
});

const draft = (repo, { path, env = {} } = {}) => {
  const r = spawnSync(BIN, ["draft"], {
    cwd: repo, encoding: "utf8",
    env: { ...process.env, HOME: base, ...(path ? { PATH: path } : {}), ...env, CLAUDE_CONFIG_DIR: cfg, CLAUDE_CODE_SESSION_ID: "" },
  });
  return { out: r.stdout, err: r.stderr, code: r.status };
};
const whereOf = (out) => /^## Where {2}(.*)$/m.exec(out)[1];

test("torch --draft shows what a custom command finds, with no glab or tracker-api on PATH", () => {
  const fake = fakeCommand("draft-fake.mjs");
  useCommand(fake.command);
  const repo = gitRepo(join(base, "custom-draft"), { branch: "feat/x" });
  const r = draft(repo, { path: PATH_WITHOUT_TRACKER_TOOLS });
  assert.equal(r.code, 0, r.err);
  assert.match(whereOf(r.out), /@feat\/x clean at [0-9a-f]{7} · T-7 · PR #5 open/);
  const broken = gitRepo(join(base, "custom-broken"), { branch: "feat/broken" });
  const b = draft(broken, { path: PATH_WITHOUT_TRACKER_TOOLS });
  assert.doesNotMatch(whereOf(b.out), /T-7|PR #5/);
  assert.match(b.err, /note: PR lookup failed — check by hand/);
});

test("torch --draft with a failing or absent adapter notes the failed review lookup and drops the issue", () => {
  const repo = gitRepo(join(base, "adapter-down"), { branch: "feat/PROJ-8-z" });
  for (const command of [["/nonexistent/tracker-adapter"], brokenCommand(`process.exit(1);`)]) {
    useCommand(command);
    const r = draft(repo);
    assert.equal(r.code, 0, r.err);
    assert.doesNotMatch(whereOf(r.out), / · PROJ-8/);
    assert.match(r.err, /note: review lookup failed \(/);
  }
});

test("torch --draft keeps the issue when the review lookup fails, answers garbage or comes back unknown", () => {
  const repo = gitRepo(join(base, "review-down"), { branch: "feat/PROJ-8-z" });
  useCommand(issueAdapter());
  const failed = draft(repo, { path: PATH_WITHOUT_TRACKER_TOOLS });
  assert.equal(failed.code, 0, failed.err);
  assert.match(whereOf(failed.out), / · PROJ-8$/);
  assert.match(failed.err, /note: review lookup failed \(/);
  const garbage = draft(repo, { path: PATH_WITHOUT_TRACKER_TOOLS, env: { REVIEW_LOOKUP: "garbage" } });
  assert.match(whereOf(garbage.out), / · PROJ-8$/);
  assert.match(garbage.err, /note: review lookup failed \(/);
  const unknown = draft(repo, { path: PATH_WITHOUT_TRACKER_TOOLS, env: { REVIEW_LOOKUP: "unknown" } });
  assert.match(whereOf(unknown.out), / · PROJ-8$/);
  assert.match(unknown.err, /note: PR lookup failed — check by hand/);
});

test("torch --draft with an old-contract adapter (settled and branch only) still takes the issue and review from branch", () => {
  const repo = gitRepo(join(base, "old-contract"), { branch: "feat/PROJ-4-q" });
  useCommand(oldAdapter());
  const r = draft(repo, { path: PATH_WITHOUT_TRACKER_TOOLS });
  assert.equal(r.code, 0, r.err);
  assert.match(whereOf(r.out), / · PROJ-4 · PR #9 open$/);
  assert.doesNotMatch(r.err, /lookup failed/);
});

test("torch --draft with no tracker has no issue or review and no note about either", () => {
  const repo = gitRepo(join(base, "no-tracker"), { branch: "feat/PROJ-9-w" });
  for (const command of [[], null]) {
    useCommand(command);
    const r = draft(repo);
    assert.equal(r.code, 0, r.err);
    assert.doesNotMatch(whereOf(r.out), / · PROJ-9| · MR !/);
    assert.doesNotMatch(r.err, /lookup failed/);
  }
});

test("renderDraft puts whatever its injected tracker returns into Where", () => {
  const repo = gitRepo(join(base, "injected"), { branch: "feat/x" });
  const asked = [];
  const tracker = { branch: (root, branch) => { asked.push([realpathSync(root), branch]); return { issue: "ABC-1", review: { line: "review line" }, reviewUnknown: null }; } };
  const r = renderDraft({ cwd: repo, tracker });
  assert.match(whereOf(r.text), / · ABC-1 · review line/);
  assert.deepEqual(asked, [[realpathSync(repo), "feat/x"]]);
  const unknown = renderDraft({ cwd: repo, tracker: { branch: () => ({ issue: null, review: null, reviewUnknown: "look it up by hand" }) } });
  assert.match(unknown.stderr, /note: look it up by hand/);
});

test("renderDraft asks its injected tracker for the issue on its own and prefers that answer", () => {
  const repo = gitRepo(join(base, "injected-issue"), { branch: "feat/x" });
  const asked = [];
  const order = [];
  const issue = (root, branch) => { order.push("issue"); asked.push([realpathSync(root), branch]); return "ABC-2"; };
  const down = { issue, branch: () => { order.push("branch"); return { issue: null, review: null, reviewUnknown: "review lookup failed (down)" }; } };
  const r = renderDraft({ cwd: repo, tracker: down });
  assert.match(whereOf(r.text), / · ABC-2$/);
  assert.match(r.stderr, /note: review lookup failed \(down\)/);
  assert.deepEqual(asked, [[realpathSync(repo), "feat/x"]]);
  assert.deepEqual(order, ["issue", "branch"]);
  const fallback = renderDraft({ cwd: repo, tracker: { issue: () => null, branch: () => ({ issue: "OLD-1", review: null, reviewUnknown: null }) } });
  assert.match(whereOf(fallback.text), / · OLD-1$/);
});

const seedBlocked = (repoDir) => {
  mkdirSync(repoDir, { recursive: true });
  const dir = join(cfg, "torch", "saved", projectKey(repoDir));
  mkdirSync(dir, { recursive: true });
  const put = (name, where) => writeFileSync(join(dir, `${name}.md`), `---\ntitle: ${name}\nname: ${name}\nscope: project\nlast_verified: 2026-11-20\nttl: 30d\n---\n# t\n\n## Next   BLOCKED: q\n## Where  ${where}\n## Moved  none\n`);
  put("chain-blocked-done", "T-1");
  put("chain-blocked-live", "T-1 T-2");
  put("chain-blocked-bare", "repo it/x");
  return dir;
};
const prune = (repoDir, args = []) => {
  const r = spawnSync(BIN, ["stash", "prune", "--blocked", ...args], { cwd: repoDir, encoding: "utf8", env: { ...process.env, HOME: base, CLAUDE_CONFIG_DIR: cfg, PATH: PATH_WITHOUT_TRACKER_TOOLS } });
  return { out: r.stdout, err: r.stderr, code: r.status };
};

test("stash prune --blocked retires by what a custom command says, with no glab or tracker-api on PATH", () => {
  const fake = fakeCommand("prune-fake.mjs");
  useCommand(fake.command);
  const repoDir = join(base, "prune-custom");
  const dir = seedBlocked(repoDir);
  const r = prune(repoDir, ["--apply"]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /RETIRED  chain-blocked-done — all tickets shipped\n {4}ticket T-1: Shipped/);
  assert.match(r.out, /KEEP  chain-blocked-live — a ticket is not shipped\n {4}ticket T-1: Shipped\n {4}ticket T-2: Shipped/);
  assert.match(r.out, /KEEP  chain-blocked-bare — names no ticket/);
  assert.deepEqual(readdirSync(dir).sort(), ["chain-blocked-bare.md", "chain-blocked-live.md"]);
  assert.deepEqual(fake.calls().map((c) => c.verb), ["settled", "settled", "settled"]);
});

test("stash prune --blocked with an adapter that fails keeps everything and names the failure", () => {
  useCommand(brokenCommand(`console.error("tracker down"); process.exit(4);`));
  const repoDir = join(base, "prune-down");
  const dir = seedBlocked(repoDir);
  const r = prune(repoDir, ["--apply"]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /KEEP  chain-blocked-done — a live query failed; unknown never retires\n {4}tracker: unknown \(.* exited 4: tracker down\)/);
  assert.match(r.out, /retired 0 of 3/);
  assert.equal(readdirSync(dir).length, 3);
});

test("stash prune --blocked says there is no tracker and retires nothing", () => {
  for (const command of [[], null]) {
    useCommand(command);
    const repoDir = join(base, "prune-none");
    const dir = seedBlocked(repoDir);
    const r = prune(repoDir, ["--apply"]);
    assert.equal(r.code, 1);
    assert.match(r.err, /no tracker configured \(tracker\.command\)/);
    assert.equal(r.out, "");
    assert.equal(readdirSync(dir).length, 3);
    assert.ok(!existsSync(join(cfg, "torch", "retired", projectKey(repoDir))));
  }
});

test("a reply that is not exactly the documented shape keeps and never throws", () => {
  const reasons = { live: "live", settled: "settled" };
  const goodRef = { label: "r", state: "done", settled: true };
  const malformed = {
    "missing omitted": { refs: [goodRef], reasons },
    "missing not an array": { missing: "x", refs: [goodRef], reasons },
    "missing holds a non-string": { missing: [1], refs: [goodRef], reasons },
    "refs omitted": { missing: [], reasons },
    "refs not an array": { missing: [], refs: {}, reasons },
    "ref is null": { missing: [], refs: [null], reasons },
    "ref is a string": { missing: [], refs: ["r"], reasons },
    "ref is an array": { missing: [], refs: [[]], reasons },
    "label is an object": { missing: [], refs: [{ label: { a: 1 }, settled: true, error: "" }], reasons },
    "label is empty": { missing: [], refs: [{ ...goodRef, label: "" }], reasons },
    "no state and no error": { missing: [], refs: [{ label: "r", settled: true }], reasons },
    "state without settled": { missing: [], refs: [{ label: "r", state: "done" }], reasons },
    "settled is a string": { missing: [], refs: [{ label: "r", state: "done", settled: "true" }], reasons },
    "state is a number": { missing: [], refs: [{ label: "r", state: 1, settled: true }], reasons },
    "error is not text": { missing: [], refs: [{ label: "r", error: 5 }], reasons },
    "reasons omitted": { missing: [], refs: [goodRef] },
    "live reason empty": { missing: [], refs: [goodRef], reasons: { live: "", settled: "settled" } },
    "settled reason missing": { missing: [], refs: [goodRef], reasons: { live: "live" } },
  };
  for (const [shape, reply] of Object.entries(malformed)) {
    useCommand(brokenCommand(`console.log(${JSON.stringify(JSON.stringify(reply))});`));
    const answer = trackerSettled(proj, "card PROJ-1");
    assert.match(answer.failure ?? "", /malformed response$/, shape);
    const kept = evaluateBlockedStash({ name: "chain-blocked-x", abs: "/x" }, answer);
    assert.equal(kept.retire, false, shape);
    assert.equal(kept.reason, "a live query failed; unknown never retires", shape);
    assert.match(kept.evidence[0], /^tracker: unknown \(.*malformed response\)$/, shape);
  }
});

test("a well-formed reply with a failed ref or no refs at all is accepted by the parser", () => {
  useCommand(brokenCommand(`console.log(JSON.stringify({ missing: [], refs: [{ label: "r", error: "it broke" }], reasons: { live: "l", settled: "s" } }));`));
  assert.equal(trackerSettled(proj, "x").refs.length, 1);
  useCommand(brokenCommand(`console.log(JSON.stringify({ missing: [], refs: [], reasons: { live: "l", settled: "s" } }));`));
  const answer = trackerSettled(proj, "x");
  assert.deepEqual(answer.refs, []);
  const kept = evaluateBlockedStash({ name: "chain-blocked-x", abs: "/x" }, answer);
  assert.equal(kept.retire, false);
  assert.equal(kept.reason, "the tracker named nothing to check");
});

test("stash prune --blocked --apply keeps every stash when the tracker names no refs", () => {
  useCommand(brokenCommand(`console.log(JSON.stringify({ missing: [], refs: [], reasons: { live: "l", settled: "s" } }));`));
  const repoDir = join(base, "prune-empty");
  const dir = seedBlocked(repoDir);
  const r = prune(repoDir, ["--apply"]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /KEEP  chain-blocked-done — the tracker named nothing to check/);
  assert.match(r.out, /retired 0 of 3/);
  assert.equal(readdirSync(dir).length, 3);
  assert.ok(!existsSync(join(cfg, "torch", "retired", projectKey(repoDir))));
});

test("trackerSettled sets no timeout of its own; the adapter's per-lookup timeouts bound it", () => {
  const fake = fakeCommand("spawn-options.mjs");
  useCommand(fake.command);
  const seen = [];
  const spy = (...args) => { seen.push(args[2]); return spawnSync(...args); };
  trackerSettled(proj, "ship T-1", spy);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].timeout, undefined);
});

test("stash prune --blocked refuses, retiring nothing, while a retired config key is set", () => {
  const retiredKeys = ["blocked_retire_mr_states", "blocked_retire_card_statuses"];
  const layers = {
    global: (repoDir, key) => { setGlobal({ tracker: { command: fakeCommand("old-key.mjs").command }, stash: { [key]: ["x"] } }); },
    project: (repoDir, key) => { useCommand(fakeCommand("old-key.mjs").command); writeConfig(join(repoDir, ".torch"), { stash: { [key]: ["x"] } }); },
  };
  const flag = { blocked_retire_mr_states: "--settled-review-states", blocked_retire_card_statuses: "--settled-issue-statuses" };
  for (const [layer, configure] of Object.entries(layers)) {
    for (const key of retiredKeys) {
      for (const args of [[], ["--apply"]]) {
        const repoDir = join(base, `prune-old-${layer}-${key}-${args.length}`);
        configure(repoDir, key);
        const dir = seedBlocked(repoDir);
        const r = prune(repoDir, args);
        const label = `${layer} ${key} ${args}`;
        assert.equal(r.code, 1, label);
        assert.equal(r.out, "", label);
        assert.equal(r.err.trim().split("\n").length, 1, label);
        assert.ok(r.err.includes(`stash.${key} is no longer read`), label);
        assert.ok(r.err.includes(`${flag[key]} in tracker.command in the global config`), label);
        assert.equal(readdirSync(dir).length, 3, label);
        assert.ok(!existsSync(join(cfg, "torch", "retired", projectKey(repoDir))), label);
      }
    }
  }
});

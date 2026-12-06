import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync, mkdtempSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync, spawnSync } from "node:child_process";
import { ADAPTER, MR_URL as MR, TORCH_BIN, TORCH_ABSENT, stubEnv, gitRepo, torchStore as env } from "./gitlab-jira-helpers.mjs";
import { projectKey } from "../../chain/lib/project-key.mjs";

const BIN = TORCH_BIN;
const PATH_WITHOUT_TRACKER_TOOLS = `${dirname(process.execPath)}:/usr/bin:/bin`;

let base, cfg;
before(() => {
  base = mkdtempSync(join(tmpdir(), "engram-gitlab-jira-adapter-"));
  cfg = join(base, "cfg");
  mkdirSync(join(cfg, "torch"), { recursive: true });
  writeFileSync(join(cfg, "torch", "config.json"), JSON.stringify({ tracker: { command: [process.execPath, ADAPTER] } }));
});
after(() => rmSync(base, { recursive: true, force: true }));

test("the gitlab-jira adapter, when configured, imports only node builtins", () => {
  const imports = [...readFileSync(ADAPTER, "utf8").matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]);
  assert.ok(imports.length);
  assert.deepEqual(imports.filter((i) => !i.startsWith("node:")), []);
});

test("the adapter's list flags split every occurrence on unescaped commas; a backslash-comma is a literal comma", () => {
  const text = `card PROJ-1 in ${MR}/7`;
  const settledWith = (status, ...flags) => {
    const env = stubEnv(base, { mrs: { 7: "closed, pending" }, cards: { "PROJ-1": status } });
    return JSON.parse(execFileSync(process.execPath, [ADAPTER, ...flags, "settled"], { input: text, encoding: "utf8", env })).refs.map((r) => r.settled);
  };
  assert.deepEqual(settledWith("Done, Shipped"), [false, false]);
  assert.deepEqual(settledWith("Done, Shipped", "--settled-review-states", "closed, pending", "--settled-issue-statuses", "Done, Shipped"), [false, false]);
  assert.deepEqual(settledWith("Released", "--settled-issue-statuses", "Done,Released"), [false, true]);
  assert.deepEqual(settledWith("Won't Do", "--settled-issue-statuses", "Done,Released", "--settled-issue-statuses", "Won't Do"), [false, true]);
  assert.deepEqual(settledWith("Released", "--settled-issue-statuses", "Done", "--settled-issue-statuses", "Won't Do", "--settled-issue-statuses", "Released"), [false, true]);
  assert.deepEqual(settledWith("Done, Shipped", "--settled-issue-statuses", "Done, Shipped", "--settled-issue-statuses", "Released"), [false, false]);
  assert.deepEqual(settledWith("Shipped", "--settled-issue-statuses", "Done, Shipped", "--settled-issue-statuses", "Released"), [false, true]);
  assert.deepEqual(settledWith("Won't Do, Later", "--settled-issue-statuses", "Won't Do\\, Later"), [false, true]);
  assert.deepEqual(settledWith("Won't Do", "--settled-issue-statuses", "Won't Do\\, Later"), [false, false]);
  assert.deepEqual(settledWith("Done", "--settled-issue-statuses", "Won't Do\\, Later", "--settled-issue-statuses", "Done"), [false, true]);
  assert.deepEqual(settledWith("Done", "--settled-review-states", "closed\\, pending", "--settled-review-states", "merged", "--settled-issue-statuses", "Done"), [true, true]);
  assert.deepEqual(settledWith("Done", "--settled-review-states", "closed", "--settled-review-states", "pending"), [false, true]);
});

test("the adapter answers branch from the branch name and a live review lookup", () => {
  const branchOf = (repo, name, mrList) => JSON.parse(execFileSync(process.execPath, [ADAPTER, "branch", name], { cwd: repo, encoding: "utf8", env: stubEnv(base, { mrList }) }));
  const repo = gitRepo(join(base, "adapter-repo"), { branch: "feat/PROJ-99999-thing" });
  const found = JSON.stringify([{ iid: 12, state: "opened", web_url: "https://gitlab.example/g/p/-/merge_requests/12" }, { iid: 13, state: "closed" }]);
  assert.deepEqual(branchOf(repo, "feat/PROJ-99999-thing", found), { issue: "PROJ-99999", review: { line: "MR !12 opened https://gitlab.example/g/p/-/merge_requests/12" } });
  assert.deepEqual(branchOf(repo, "feat/PROJ-99999-thing", JSON.stringify([{ iid: 7, state: "merged" }])).review, { line: "MR !7 merged" });
  assert.deepEqual(branchOf(repo, "feat/PROJ-99999-thing", "[]"), { issue: "PROJ-99999", review: null });
  assert.deepEqual(branchOf(repo, "feat/plain", found), { issue: null, review: { line: "MR !12 opened https://gitlab.example/g/p/-/merge_requests/12" } });
  const failed = branchOf(repo, "feat/PROJ-99999-thing", "fail");
  assert.equal(failed.review, null);
  assert.match(failed.review_unknown, /MR lookup failed \(glab absent or errored\) — query `glab mr list --source-branch feat\/PROJ-99999-thing`/);
  assert.equal(branchOf(repo, "feat/PROJ-99999-thing", "not json").review_unknown?.startsWith("MR lookup failed"), true);
  for (const trunk of ["main", "master", "develop", "HEAD"]) assert.equal(branchOf(repo, trunk, found).review, null);
  const bare = gitRepo(join(base, "adapter-bare"), { branch: "feat/PROJ-1-x", remote: false });
  assert.deepEqual(branchOf(bare, "feat/PROJ-1-x", found), { issue: "PROJ-1", review: null });
});

test("the gitlab-jira adapter answers issue from the branch name alone, with no glab, no jira-api and no remote", () => {
  const issueOf = (name) => JSON.parse(execFileSync(process.execPath, [ADAPTER, "issue", name], { cwd: base, encoding: "utf8", env: { HOME: base, PATH: PATH_WITHOUT_TRACKER_TOOLS } }));
  assert.deepEqual(issueOf("feat/PROJ-99999-thing"), { issue: "PROJ-99999" });
  assert.deepEqual(issueOf("feat/plain"), { issue: null });
  assert.deepEqual(issueOf("main"), { issue: null });
});

const draft = (repo, { mrList } = {}) => {
  const r = spawnSync(TORCH_BIN, ["draft"], {
    cwd: repo, encoding: "utf8",
    env: { ...stubEnv(base, { mrList }), CLAUDE_CONFIG_DIR: cfg, CLAUDE_CODE_SESSION_ID: "" },
  });
  return { out: r.stdout, err: r.stderr, code: r.status };
};
const whereOf = (out) => /^## Where {2}(.*)$/m.exec(out)[1];

test("torch --draft shows the ticket and review the gitlab-jira adapter finds: found, none, failure", { skip: TORCH_ABSENT }, () => {
  const repo = gitRepo(join(base, "draft-repo"), { branch: "feat/PROJ-99999-thing" });
  const found = draft(repo, { mrList: JSON.stringify([{ iid: 12, state: "opened", web_url: "https://gitlab.example/g/p/-/merge_requests/12" }]) });
  assert.equal(found.code, 0, found.err);
  assert.match(whereOf(found.out), / · PROJ-99999 · MR !12 opened https:\/\/gitlab\.example\/g\/p\/-\/merge_requests\/12$/);
  const none = draft(repo, { mrList: "[]" });
  assert.match(whereOf(none.out), / · PROJ-99999$/);
  assert.doesNotMatch(none.err, /MR lookup failed/);
  const failed = draft(repo, { mrList: "fail" });
  assert.equal(failed.code, 0, failed.err);
  assert.match(whereOf(failed.out), / · PROJ-99999$/);
  assert.match(failed.err, /note: MR lookup failed \(glab absent or errored\) — query `glab mr list --source-branch feat\/PROJ-99999-thing` before filling MR into Where/);
});

test("torch --draft asks nothing on main or with no remote, and keeps the ticket", { skip: TORCH_ABSENT }, () => {
  const found = JSON.stringify([{ iid: 1, state: "opened" }]);
  const onMain = draft(gitRepo(join(base, "draft-main"), { branch: "main" }), { mrList: found });
  assert.doesNotMatch(onMain.out, /MR !/);
  const bare = draft(gitRepo(join(base, "draft-bare"), { branch: "feat/PROJ-5-y", remote: false }), { mrList: found });
  assert.match(whereOf(bare.out), / · PROJ-5$/);
});

const settledViaAdapter = (text, e, flags = []) => JSON.parse(execFileSync(process.execPath, [ADAPTER, ...flags, "settled"], { input: text, encoding: "utf8", env: e }));

function seed(e) {
  const dir = join(e.cfg, "torch", "saved", projectKey(e.proj));
  mkdirSync(dir, { recursive: true });
  const put = (name, where) => writeFileSync(join(dir, `${name}.md`), `---\ntitle: ${name}\nname: ${name}\nscope: project\nlast_verified: 2026-11-20\nttl: 30d\n---\n# t\n\n## Next   BLOCKED: q\n## Where  ${where}\n## Moved  none\n`);
  put("chain-blocked-stale", `card PROJ-1 · MRs ${MR}/1`);
  put("chain-blocked-live", `card PROJ-2 · MRs ${MR}/2`);
  put("chain-blocked-bare", "repo it/x · notes/n.md");
  put("not-blocked", `card PROJ-1 · MRs ${MR}/1`);
  return dir;
}

const configureGitlabJiraAdapter = (e) => {
  mkdirSync(join(e.cfg, "torch"), { recursive: true });
  writeFileSync(join(e.cfg, "torch", "config.json"), JSON.stringify({ tracker: { command: [process.execPath, ADAPTER] } }));
};

const run = (e, args) => {
  configureGitlabJiraAdapter(e);
  return execFileSync(BIN, args, {
    cwd: e.proj, encoding: "utf8",
    env: { ...stubEnv(e.base, { mrs: { 1: "merged", 2: "opened" }, cards: { "PROJ-1": "Released", "PROJ-2": "QA Testing" } }), CLAUDE_CONFIG_DIR: e.cfg },
  });
};

test("the adapter reads each card and MR URL once, MRs first", () => {
  const e = env();
  const where = `card PROJ-1000 · fingerprint a/b!7@abc · MRs ${MR}/1 ${MR}/2 ${MR}/1 card PROJ-1000`;
  const r = settledViaAdapter(where, stubEnv(e.base, { mrs: { 1: "merged", 2: "closed" }, cards: { "PROJ-1000": "Released" } }));
  assert.deepEqual(r.refs, [
    { label: "MR grp/sub/proj!1", state: "merged", settled: true },
    { label: "MR grp/sub/proj!2", state: "closed", settled: true },
    { label: "card PROJ-1000", state: "Released", settled: true },
  ]);
  assert.deepEqual(r.missing, []);
  rmSync(e.base, { recursive: true, force: true });
});

test("the adapter settles only merged/closed MRs and cards at or past Ready For Release", () => {
  const e = env();
  const where = `card PROJ-1 · MRs ${MR}/1 ${MR}/2`;
  const both = { 1: "merged", 2: "closed" };
  const settledFor = (mrs, status, flags) => settledViaAdapter(where, stubEnv(e.base, { mrs, cards: { "PROJ-1": status } }), flags).refs.every((r) => r.settled);
  assert.equal(settledFor(both, "Ready For Release"), true);
  assert.equal(settledFor(both, "Won't Do"), true);
  assert.equal(settledFor(both, "released"), true);
  assert.equal(settledFor(both, "QA Testing"), false);
  assert.equal(settledFor({ ...both, 2: "opened" }, "Released"), false);
  rmSync(e.base, { recursive: true, force: true });
});

test("the adapter's two settled lists are flags", () => {
  const e = env();
  const where = `card PROJ-1 · MRs ${MR}/1`;
  const flags = ["--settled-review-states", "opened", "--settled-issue-statuses", "QA Testing,Shipped"];
  const run = (mr, status) => settledViaAdapter(where, stubEnv(e.base, { mrs: { 1: mr }, cards: { "PROJ-1": status } }), flags).refs.map((r) => r.settled);
  assert.deepEqual(run("opened", "QA Testing"), [true, true]);
  assert.deepEqual(run("merged", "QA Testing"), [false, true]);
  assert.deepEqual(run("opened", "Released"), [true, false]);
  rmSync(e.base, { recursive: true, force: true });
});

test("the adapter names a missing card or MR without querying anything", () => {
  const noTools = { ...process.env, PATH: "/nonexistent" };
  assert.deepEqual(settledViaAdapter(`MR ${MR}/1`, noTools).missing, ["names no card"]);
  assert.deepEqual(settledViaAdapter("card PROJ-1", noTools).missing, ["names no MR URL"]);
  assert.deepEqual(settledViaAdapter("card PROJ-1 · MR !1 on a branch", noTools).missing, ["names no MR URL"]);
  assert.deepEqual(settledViaAdapter("repo it/x", noTools).missing, ["names no card", "names no MR URL"]);
});

test("the adapter reports a failed lookup per ref", () => {
  const e = env();
  const r = settledViaAdapter(`card PROJ-1 · MRs ${MR}/1`, stubEnv(e.base, { mrs: {}, cards: {} }));
  assert.deepEqual(r.refs, [{ label: "MR grp/sub/proj!1", error: "glab exited 1: 404" }, { label: "card PROJ-1", error: "jira-api exited 1: 404" }]);
  const gone = settledViaAdapter(`card PROJ-1 · MRs ${MR}/1`, { ...process.env, PATH: "/nonexistent" });
  assert.match(gone.refs[0].error, /^glab: .*ENOENT/);
  assert.match(gone.refs[1].error, /^jira-api: .*ENOENT/);
  rmSync(e.base, { recursive: true, force: true });
});

test("prune --blocked is a dry run by default and moves nothing", { skip: TORCH_ABSENT }, () => {
  const e = env();
  const dir = seed(e);
  const out = run(e, ["stash", "prune", "--blocked"]);
  assert.match(out, /RETIRE  chain-blocked-stale/);
  assert.match(out, /MR grp\/sub\/proj!1: merged/);
  assert.match(out, /card PROJ-1: Released/);
  assert.match(out, /KEEP  chain-blocked-live/);
  assert.match(out, /KEEP  chain-blocked-bare — names no card; names no MR URL/);
  assert.doesNotMatch(out, /not-blocked/);
  assert.match(out, /DRY-RUN: would retire 1 of 3/);
  assert.deepEqual(readdirSync(dir).sort(), ["chain-blocked-bare.md", "chain-blocked-live.md", "chain-blocked-stale.md", "not-blocked.md"]);
  assert.ok(!existsSync(join(e.cfg, "torch", "retired", projectKey(e.proj))));
  rmSync(e.base, { recursive: true, force: true });
});

test("prune --blocked --apply moves (never deletes) only the stale stash", { skip: TORCH_ABSENT }, () => {
  const e = env();
  const dir = seed(e);
  const out = run(e, ["stash", "prune", "--blocked", "--apply"]);
  assert.match(out, /RETIRED  chain-blocked-stale/);
  assert.match(out, /retired 1 of 3/);
  assert.deepEqual(readdirSync(dir).sort(), ["chain-blocked-bare.md", "chain-blocked-live.md", "not-blocked.md"]);
  assert.deepEqual(readdirSync(join(e.cfg, "torch", "retired", projectKey(e.proj))), ["chain-blocked-stale.md"]);
  rmSync(e.base, { recursive: true, force: true });
});

test("plain stash prune ignores chain-blocked stashes and never queries", { skip: TORCH_ABSENT }, () => {
  const e = env();
  const dir = seed(e);
  const out = run(e, ["stash", "prune", "--apply"]);
  assert.match(out, /removed 0 finished chain stash/);
  assert.equal(readdirSync(dir).length, 4);
  rmSync(e.base, { recursive: true, force: true });
});


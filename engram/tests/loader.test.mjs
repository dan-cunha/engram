import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, readdirSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { tmpdir, homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { recordNames } from "../lib/memory-index.mjs";

const LOADER = resolve(dirname(fileURLToPath(import.meta.url)), "..", "loader", "loader.mjs");

function scaffold() {
  const base = mkdtempSync(join(tmpdir(), "engram-loader-"));
  const cfg = join(base, "config");
  const proj = join(base, "proj");
  const globalStore = join(cfg, "engram");
  const projectStore = join(proj, ".engram");
  mkdirSync(join(proj, ".git"), { recursive: true });
  return { base, cfg, proj, globalStore, projectStore };
}

const OPEN_RULE = "open if its line is relevant";
const globalHeading = (s) => `## global — ${s.globalStore}/<slug>.md; ${OPEN_RULE}`;
const projectHeading = (s) => `## project — ${s.projectStore}/<slug>.md; ${OPEN_RULE}`;

function record(storeDir, name, body, frontmatter = `name: ${name}\ntype: pref`) {
  mkdirSync(storeDir, { recursive: true });
  writeFileSync(join(storeDir, `${name}.md`), `---\n${frontmatter}\n---\n${body}\n`);
}

function run(s, input = { hook_event_name: "SessionStart", source: "startup", cwd: s.proj }) {
  const out = execFileSync("node", [LOADER], {
    input: JSON.stringify(input),
    env: { ...process.env, CLAUDE_CONFIG_DIR: s.cfg, ENGRAM_ROOT: "" },
    encoding: "utf8",
  });
  return out.trim() ? JSON.parse(out) : null;
}

const withScaffold = (fn) => () => {
  const s = scaffold();
  try { fn(s); } finally { rmSync(s.base, { recursive: true, force: true }); }
};

test("both stores empty: prints nothing", withScaffold((s) => {
  assert.equal(run(s), null);
}));

test("a store with no records is omitted from the block", withScaffold((s) => {
  record(s.globalStore, "tabs", "Sam uses tabs.");
  const ctx = run(s).hookSpecificOutput.additionalContext;
  assert.equal(ctx, `# engram\n\n${globalHeading(s)}\n- [tabs] Sam uses tabs.`);
}));

test("prints the hook-output shape with both indexes whole under their headings", withScaffold((s) => {
  record(s.globalStore, "tabs", "Sam uses tabs.\nMore detail that stays out of the index.");
  record(s.projectStore, "port", "\n\nDev server is on 5173.");
  const out = run(s);
  assert.deepEqual(Object.keys(out), ["hookSpecificOutput"]);
  assert.equal(out.hookSpecificOutput.hookEventName, "SessionStart");
  assert.equal(out.hookSpecificOutput.additionalContext,
    `# engram\n\n${globalHeading(s)}\n- [tabs] Sam uses tabs.\n\n${projectHeading(s)}\n- [port] Dev server is on 5173.`);
}));

test("a missing index is generated from every record, sorted by name, and written", withScaffold((s) => {
  record(s.projectStore, "zeta", "Last one.");
  record(s.projectStore, "alpha", "First one.", "name: alpha\ntype: ref\nttl: 1d\nlast_verified: 2001-01-01");
  const ctx = run(s).hookSpecificOutput.additionalContext;
  assert.equal(ctx, `# engram\n\n${projectHeading(s)}\n- [alpha] First one.\n- [zeta] Last one.`);
  assert.equal(readFileSync(join(s.projectStore, "INDEX.md"), "utf8"), "- [alpha] First one.\n- [zeta] Last one.\n");
}));

test("an existing index is printed as it stands", withScaffold((s) => {
  record(s.globalStore, "a", "Record text.");
  writeFileSync(join(s.globalStore, "INDEX.md"), "- [a] Index wording.\n");
  assert.match(run(s).hookSpecificOutput.additionalContext, /- \[a\] Index wording\.$/);
}));

test("no budget: a large index is printed whole, with no log, nudge or reminder", withScaffold((s) => {
  for (let i = 0; i < 300; i++) record(s.globalStore, `rec-${String(i).padStart(3, "0")}`, `Fact number ${i} ${"x".repeat(150)}`);
  const ctx = run(s).hookSpecificOutput.additionalContext;
  assert.equal(ctx.split("\n").filter((l) => l.startsWith("- [")).length, 300);
  assert.ok(!/nudge|capture|torch|stash|doctor/i.test(ctx));
  assert.ok(!existsSync(join(s.projectStore, "loader.log.json")));
}));

test("only SessionStart prints", withScaffold((s) => {
  record(s.globalStore, "a", "Fact.");
  assert.equal(run(s, { hook_event_name: "UserPromptSubmit", cwd: s.proj }), null);
}));

test("INDEX.md and PENDING.md are not read as records by the record listing", withScaffold((s) => {
  record(s.projectStore, "a", "Fact.");
  writeFileSync(join(s.projectStore, "INDEX.md"), "- [a] Fact.\n");
  writeFileSync(join(s.projectStore, "PENDING.md"), "x\n");
  assert.deepEqual(recordNames(s.projectStore), ["a"]);
}));

test("a project without a store gets none created", withScaffold((s) => {
  record(s.globalStore, "a", "Fact.");
  run(s);
  assert.deepEqual(readdirSync(s.proj), [".git"]);
}));

test("a sibling repository does not receive another project's index", withScaffold((s) => {
  record(s.projectStore, "mine", "Only for proj.");
  const other = join(s.base, "other");
  mkdirSync(join(other, ".git"), { recursive: true });
  assert.equal(run(s, { hook_event_name: "SessionStart", cwd: other }), null);
}));

test("a bad global store does not hide the project index, and the reverse", withScaffold((s) => {
  mkdirSync(join(s.globalStore, "broken.md"), { recursive: true });
  record(s.projectStore, "port", "Dev server is on 5173.");
  assert.equal(run(s).hookSpecificOutput.additionalContext, `# engram\n\n${projectHeading(s)}\n- [port] Dev server is on 5173.`);
  rmSync(s.globalStore, { recursive: true, force: true });
  rmSync(join(s.projectStore, "INDEX.md"));
  record(s.globalStore, "tabs", "Sam uses tabs.");
  mkdirSync(join(s.projectStore, "broken.md"), { recursive: true });
  assert.equal(run(s).hookSpecificOutput.additionalContext, `# engram\n\n${globalHeading(s)}\n- [tabs] Sam uses tabs.`);
}));

test("headings show the record folder with the home directory as ~", withScaffold((s) => {
  const home = mkdtempSync(join(tmpdir(), "engram-home-"));
  try {
    record(join(home, "engram"), "tabs", "Sam uses tabs.");
    const out = execFileSync("node", [LOADER], {
      input: JSON.stringify({ hook_event_name: "SessionStart", cwd: s.proj }),
      env: { ...process.env, HOME: home, CLAUDE_CONFIG_DIR: home, ENGRAM_ROOT: "" },
      encoding: "utf8",
    });
    assert.match(JSON.parse(out).hookSpecificOutput.additionalContext, /^# engram\n\n## global — ~\/engram\/<slug>\.md; open if its line is relevant\n/);
  } finally { rmSync(home, { recursive: true, force: true }); }
}));

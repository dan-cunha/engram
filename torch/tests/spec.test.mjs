import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, rmSync, mkdirSync, writeFileSync, readdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { PREPARE_DEFAULTS } from "../lib/prepare-config.mjs";
import { pendingDir, paneKey, writePending, claimPending } from "../lib/pending.mjs";
import { holdsWaitingTorch } from "../lib/pane-pending.mjs";
import { torchConfigFiles, findProjectRoot, sharedProjectRoot, savedDir as torchSavedDir, ROOT_MARKERS } from "../lib/paths.mjs";
import { parseFrontmatter, deriveTitle } from "../lib/text.mjs";
import { env, tc, draft, savedDir } from "./cli-helpers.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const spec = readFileSync(join(here, "..", "SPEC.md"), "utf8");
const prepareDir = join(here, "..", "skills", "prepare");
const prepareSkill = readFileSync(join(prepareDir, "SKILL.md"), "utf8");
const chainMode = readFileSync(join(prepareDir, "references", "chain-mode.md"), "utf8");
const torchSource = readFileSync(join(here, "..", "lib", "torch.mjs"), "utf8");
const NO_ROOT_OVERRIDE = { ENGRAM_ROOT: "" };
const FAKE_CONFIG_DIR = "/fake/claude-config";

function sectionBody(text, heading) {
  const start = text.indexOf(`\n## ${heading}\n`);
  assert.notEqual(start, -1, `SPEC.md has no "## ${heading}" section`);
  const rest = text.slice(start + 1);
  const next = rest.slice(3).search(/\n## /);
  return next === -1 ? rest : rest.slice(0, next + 3);
}

test("SPEC states the cap PREPARE_DEFAULTS configures", () => {
  const m = /^Cap: ([\d,]+) characters/m.exec(sectionBody(spec, "Size cap"));
  assert.ok(m, "no 'Cap: N characters' line");
  assert.equal(Number(m[1].replaceAll(",", "")), PREPARE_DEFAULTS.max_torch_chars);
});

const specHeadings = () => [...sectionBody(spec, "Sections").matchAll(/^- `## (\w+)`/gm)].map((m) => m[1]);

const specCap = () => Number(/^Cap: ([\d,]+) characters/m.exec(sectionBody(spec, "Size cap"))[1].replaceAll(",", ""));

function runTorch(e, args, input) {
  try { return { code: 0, out: tc(e, args, input, NO_ROOT_OVERRIDE), err: "" }; }
  catch (err) { return { code: err.status, out: String(err.stdout || ""), err: String(err.stderr || "") }; }
}

test("SPEC's cap is enforced by the torch CLI: at the cap passes, one over fails and says recompress, never truncate", () => {
  const e = env();
  const cap = specCap();
  assert.equal(runTorch(e, ["fit"], "x".repeat(cap)).code, 0);
  const over = runTorch(e, ["fit"], "x".repeat(cap + 1));
  assert.equal(over.code, 1);
  assert.match(over.err, new RegExp(`${cap + 1}/${cap} chars — OVER by 1; recompress, never truncate`));
  rmSync(e.base, { recursive: true, force: true });
});

test("SPEC measures the trimmed body in UTF-16 code units", () => {
  const e = env();
  const cap = specCap();
  assert.equal(runTorch(e, ["fit"], `\n  ${"x".repeat(cap)}  \n`).code, 0);
  assert.equal(runTorch(e, ["fit"], "😀".repeat(cap / 2)).code, 0);
  assert.equal(runTorch(e, ["fit"], "😀".repeat(cap / 2 + 1)).code, 1);
  rmSync(e.base, { recursive: true, force: true });
});

test("SPEC's cap is enforced by stash: over the cap writes nothing, at the cap stashes", () => {
  const e = env();
  const cap = specCap();
  const over = runTorch(e, ["stash", "--yes", "--name", "big"], "y".repeat(cap + 1));
  assert.equal(over.code, 1);
  assert.match(over.err, new RegExp(`${cap + 1}/${cap} chars — OVER by 1`));
  assert.equal(existsSync(join(savedDir(e), "big.md")), false);
  assert.equal(runTorch(e, ["stash", "--yes", "--name", "fits"], "y".repeat(cap)).code, 0);
  assert.equal(existsSync(join(savedDir(e), "fits.md")), true);
  rmSync(e.base, { recursive: true, force: true });
});

test("SPEC lists the seven sections in the order the format gives", () => {
  assert.deepEqual(specHeadings(), ["Plan", "Next", "Where", "State", "Moved", "Beliefs", "Traps"]);
});

test("SPEC names Next as the one section every torch has, and the draft always emits it", () => {
  assert.match(sectionBody(spec, "Sections"), /Every section is optional except `## Next`/);
  const e = env();
  const r = draft(e, []);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^## Next /m);
  rmSync(e.base, { recursive: true, force: true });
});

function assertListedInOrder(source, headings) {
  assert.ok(headings.length > 0, `${source}: no headings found`);
  const listed = specHeadings();
  for (const h of headings) assert.ok(listed.includes(h), `${source}: SPEC.md missing ## ${h}`);
  const positions = headings.map((h) => listed.indexOf(h));
  assert.deepEqual(positions, [...positions].sort((x, y) => x - y), `${source}: order differs from SPEC.md`);
}

const headingsIn = (block) => [...block.matchAll(/^## (\w+)/gm)].map((m) => m[1]);

test("SPEC lists every heading of the prepare template, in its order", () => {
  const shape = /## The torch shape[^\n]*\n+````\n([\s\S]*?)\n````/.exec(prepareSkill);
  assert.ok(shape, "template block not found in prepare SKILL.md");
  const headings = headingsIn(shape[1]);
  assert.ok(headings.includes("Next"));
  assertListedInOrder("prepare template", headings);
});

test("SPEC lists the chain-mode headings in their order", () => {
  const block = /````\n([\s\S]*?)\n````/.exec(chainMode);
  assert.ok(block, "shape block not found in chain-mode.md");
  assertListedInOrder("chain-mode.md", headingsIn(block[1]));
});

test("SPEC lists the headings renderDraft emits, in its order", () => {
  const body = /const body = \[([\s\S]*?)\]\.join/.exec(torchSource);
  assert.ok(body, "renderDraft body array not found in torch.mjs");
  const bySpread = { det: "Plan", whereLine: "Where", beliefBlock: "Beliefs", trapBlock: "Traps" };
  const headings = [];
  for (const m of body[1].matchAll(/"## (\w+)|\.\.\.(\w+)|^\s*(whereLine),/gm)) {
    const h = m[1] || bySpread[m[2] || m[3]];
    assert.ok(h, `unmapped renderDraft element ${m[0]}`);
    headings.push(h);
  }
  assert.deepEqual(headings, ["Plan", "Next", "Where", "Beliefs", "Traps"]);
  assertListedInOrder("renderDraft", headings);
});

test("SPEC's Next line section names every form the parser accepts, and where the action is read", () => {
  const section = sectionBody(spec, "Next line");
  for (const form of ["Plain", "Torch, 🔦", "Torch, paren"]) assert.match(section, new RegExp(`^- ${form}: `, "m"), `no ${form} form`);
  for (const label of ["`Next:`", "`**Next:**`", "`Next 🔦 (new session):`", "`(torch)`"]) assert.ok(section.includes(label), `Next line section omits ${label}`);
  assert.match(section, /Where: the last such line of the message/);
  assert.match(section, /Action text:/);
  assert.match(section, /a torch's `## Next` holds the action, never the `Next:` label/i);
});

test("SPEC's waiting-torch folder is the one pendingDir() returns", () => {
  const m = /^- Folder: `<config>\/([^/`]+)\/`/m.exec(sectionBody(spec, "Waiting torch"));
  assert.ok(m, "no waiting-torch folder line");
  const saved = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = FAKE_CONFIG_DIR;
  try {
    assert.equal(basename(pendingDir()), m[1]);
    assert.equal(dirname(pendingDir()), FAKE_CONFIG_DIR);
  } finally {
    if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = saved;
  }
});

const waitingBody = () => sectionBody(spec, "Waiting torch");

test("SPEC's pane-key order is the order paneKey tries its sources, as NAME=value", () => {
  const listed = [...waitingBody().matchAll(/^  \d+\. `(\w+)`$/gm)].map((m) => m[1]);
  assert.deepEqual(listed, ["TMUX_PANE", "WAVETERM_BLOCKID", "TERM_SESSION_ID", "ITERM_SESSION_ID"]);
  const everySet = Object.fromEntries(listed.map((name) => [name, `${name}-id`]));
  const remaining = { ...everySet };
  for (const name of listed) {
    assert.equal(paneKey(remaining), `${name}=${name}-id`);
    delete remaining[name];
  }
  assert.equal(paneKey(remaining), null);
  assert.equal(paneKey({ TMUX_PANE: "", WAVETERM_BLOCKID: "b" }), "WAVETERM_BLOCKID=b");
  assert.match(waitingBody(), /None set means no pane key, and nothing is parked/);
});

test("SPEC's claim marks are what claimPending leaves and holdsWaitingTorch reads", () => {
  assert.match(waitingBody(), /`<file>\.claim-<pid>-<8 hex>`/);
  assert.match(waitingBody(), /`<file>\.claimed` holding the record's `ts` as decimal text/);
  const e = env();
  const saved = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = e.cfg;
  try {
    const paneEnv = { TMUX_PANE: "%7" };
    const now = Date.now();
    const file = writePending("# t\n## Next   go", { env: paneEnv, now });
    assert.equal(holdsWaitingTorch(now, { env: paneEnv }), true);
    claimPending({ env: paneEnv, now });
    assert.equal(existsSync(file), false);
    assert.equal(readFileSync(`${file}.claimed`, "utf8"), String(now));
    assert.equal(holdsWaitingTorch(now, { env: paneEnv }), true);
    assert.equal(holdsWaitingTorch(now + 1, { env: paneEnv }), false);
    assert.equal(readdirSync(dirname(file)).some((name) => name.startsWith(`${basename(file)}.claim-`)), false);
    const midClaim = `${file}.claim-123-abcd1234`;
    writeFileSync(midClaim, JSON.stringify({ ts: now + 5 }));
    assert.equal(holdsWaitingTorch(now + 5, { env: paneEnv }), true);
  } finally {
    if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = saved;
    rmSync(e.base, { recursive: true, force: true });
  }
});

function savedFrontmatter(e, args, input) {
  const out = JSON.parse(tc(e, ["stash", "--yes", "--json", ...args], input, NO_ROOT_OVERRIDE));
  const raw = readFileSync(out.path, "utf8");
  const block = /^---\n([\s\S]*?)\n---\n/.exec(raw);
  assert.ok(block, "saved torch has no frontmatter block");
  return { out, raw, keys: block[1].split("\n").map((line) => line.slice(0, line.indexOf(":"))), fm: parseFrontmatter(raw).fm };
}

const specFrontmatter = () => [...sectionBody(spec, "Saved torches").matchAll(/^- `(\w+)` \((always(?: on a new save)?|optional)\)/gm)]
  .map((m) => ({ key: m[1], always: m[2] !== "optional" }));

test("SPEC's saved-torch frontmatter lists, in order, exactly the keys stash writes, and which are optional", () => {
  const documented = specFrontmatter();
  const e = env();
  const plain = savedFrontmatter(e, ["--name", "plain"], "# goal\n## Next\nGo.\n");
  assert.deepEqual(plain.keys, documented.filter((f) => f.always).map((f) => f.key));
  const full = savedFrontmatter(e, ["--name", "full", "--run", "r1", "--kind", "chain-done"], "# goal\n## Next\nGo.\n");
  assert.deepEqual(full.keys, documented.map((f) => f.key));
  assert.equal(full.fm.run, "r1");
  assert.equal(full.fm.kind, "chain-done");
  rmSync(e.base, { recursive: true, force: true });
});

test("SPEC's saved-torch value formats match what stash writes", () => {
  const section = sectionBody(spec, "Saved torches");
  assert.match(section, /`scope` \(always\): `project`/);
  assert.match(section, /`ttl` \(always\): `30d`/);
  assert.match(section, /`last_verified` \(always\): `YYYY-MM-DD`/);
  assert.match(section, /at most 6 words/);
  const today = () => new Date().toISOString().slice(0, 10);
  const e = env();
  const dayBefore = today();
  const { fm, out } = savedFrontmatter(e, ["--name", "Alpha Beta, gamma-delta epsilon zeta eta theta"], "# /goal Done when: the thing ships\n## Next\nGo.\n");
  assert.equal(fm.scope, "project");
  assert.equal(fm.ttl, "30d");
  const dayAfter = today();
  assert.match(fm.last_verified, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok([dayBefore, dayAfter].includes(fm.last_verified), `${fm.last_verified} is neither ${dayBefore} nor ${dayAfter}`);
  assert.equal(fm.project, e.proj);
  assert.equal(fm.title, "the thing ships");
  assert.equal(out.name, "alpha-beta-gamma-delta-epsilon-zeta");
  const long = savedFrontmatter(e, ["--name", "long"], `# ${"word ".repeat(30)}\n## Next\nGo.\n`);
  assert.equal(long.fm.title, `${"word ".repeat(10)}word…`);
  rmSync(e.base, { recursive: true, force: true });
});

test("SPEC's title rule: the 56-character cut falls back to a space only at index 34 or later, else cuts mid-word, and adds one ellipsis", () => {
  const section = sectionBody(spec, "Saved torches");
  assert.match(section, /over 56 characters is cut to its first 56 characters/);
  assert.match(section, /space sits at index 34 or later/);
  assert.match(section, /at most 57 characters/);
  const a = (n) => "a".repeat(n);
  const b = (n) => "b".repeat(n);
  assert.equal(deriveTitle(`${a(56)}`), a(56));
  assert.equal(deriveTitle(`${a(34)} ${b(40)}`), `${a(34)}…`);
  assert.equal(deriveTitle(`${a(33)} ${b(40)}`), `${a(33)} ${b(22)}…`);
  assert.equal(deriveTitle(`${a(20)} ${b(60)}`), `${a(20)} ${b(35)}…`);
  assert.equal(deriveTitle(`${a(20)} ${b(60)}`).length, 57);
});

test("SPEC's title derivation: first non-empty line, leading marks, /goal and one Handoff or Done when label with any separator, any case", () => {
  const section = sectionBody(spec, "Saved torches");
  assert.match(section, /first non-empty line/);
  assert.match(section, /`:`, `—`, `–` or `-` separator/);
  assert.equal(deriveTitle("\n  \n> - ## the goal"), "the goal");
  for (const sep of [":", "—", "–", "-"]) assert.equal(deriveTitle(`Handoff ${sep} ship it`), "ship it");
  assert.equal(deriveTitle("HANDOFF: ship   it"), "ship it");
  assert.equal(deriveTitle("done when - ship it"), "ship it");
  assert.equal(deriveTitle("/GOAL Done when: ship it"), "ship it");
  assert.equal(deriveTitle("Handoff: Done when: ship it"), "Done when: ship it");
  assert.equal(deriveTitle("# Handoff:"), "untitled");
});

test("SPEC's retitle keeps last_verified when present, dates a legacy file that lacks it today, and writes no project when there was none", () => {
  const section = sectionBody(spec, "Saved torches");
  assert.match(section, /Retitling keeps it when the file has one; a file without it gets the retitling day/);
  assert.match(section, /Retitling a file that had none writes none/);
  const e = env();
  mkdirSync(savedDir(e), { recursive: true });
  writeFileSync(join(savedDir(e), "dated.md"), "---\ntitle: old\nname: dated\nlast_verified: 2020-01-02\nproject: /somewhere/else\n---\nbody\n");
  writeFileSync(join(savedDir(e), "legacy.md"), "---\ntitle: old\nname: legacy\n---\nbody\n");
  const dayBefore = new Date().toISOString().slice(0, 10);
  tc(e, ["stash", "rename", "dated", "new"], "", NO_ROOT_OVERRIDE);
  tc(e, ["stash", "rename", "legacy", "new"], "", NO_ROOT_OVERRIDE);
  const dayAfter = new Date().toISOString().slice(0, 10);
  const dated = parseFrontmatter(readFileSync(join(savedDir(e), "dated.md"), "utf8")).fm;
  const legacy = parseFrontmatter(readFileSync(join(savedDir(e), "legacy.md"), "utf8")).fm;
  assert.equal(dated.last_verified, "2020-01-02");
  assert.equal(dated.title, "new");
  assert.ok([dayBefore, dayAfter].includes(legacy.last_verified));
  assert.equal(legacy.project, undefined);
  rmSync(e.base, { recursive: true, force: true });
});

test("SPEC's saved-torch name gets a project-hash suffix when another project owns the file", () => {
  assert.match(sectionBody(spec, "Saved torches"), /`-<first 6 hex of sha1\(project\)>` is appended/);
  const e = env();
  mkdirSync(savedDir(e), { recursive: true });
  writeFileSync(join(savedDir(e), "clash.md"), "---\ntitle: other\nname: clash\nproject: /some/other/proj\n---\nx\n");
  const { out } = savedFrontmatter(e, ["--name", "clash"], "# goal\n## Next\nGo.\n");
  assert.match(out.name, /^clash-[0-9a-f]{6}$/);
  rmSync(e.base, { recursive: true, force: true });
});

test("SPEC names the prepare.cut_threshold_tokens default PREPARE_DEFAULTS configures", () => {
  const config = sectionBody(spec, "Config");
  assert.match(config, /`prepare\.cut_threshold_tokens`/);
  const m = /`prepare\.cut_threshold_tokens` is [^.]*?default (\d+)/.exec(config);
  assert.ok(m, "no 'default N' stated for prepare.cut_threshold_tokens");
  assert.equal(Number(m[1]), PREPARE_DEFAULTS.cut_threshold_tokens);
});

test("SPEC's config files and layering are what torch config prepare reads", () => {
  const config = sectionBody(spec, "Config");
  assert.match(config, /Global file: `<config>\/torch\/config\.json`\. Project file: `<project root>\/\.torch\/config\.json`/);
  const e = env();
  const priorRoot = process.env.ENGRAM_ROOT;
  delete process.env.ENGRAM_ROOT;
  try {
    assert.equal(torchConfigFiles(e.proj).project, join(e.proj, ".torch", "config.json"));
  } finally {
    if (priorRoot !== undefined) process.env.ENGRAM_ROOT = priorRoot;
  }
  const prepare = () => JSON.parse(tc(e, ["config", "prepare", "--json"], "", NO_ROOT_OVERRIDE));
  assert.equal(prepare().cut_threshold_tokens, PREPARE_DEFAULTS.cut_threshold_tokens);
  mkdirSync(join(e.cfg, "torch"), { recursive: true });
  writeFileSync(join(e.cfg, "torch", "config.json"), JSON.stringify({ prepare: { cut_threshold_tokens: 90000 } }));
  assert.equal(prepare().cut_threshold_tokens, 90000);
  mkdirSync(join(e.proj, ".torch"), { recursive: true });
  writeFileSync(join(e.proj, ".torch", "config.json"), JSON.stringify({ prepare: { cut_threshold_tokens: 70000 } }));
  assert.equal(prepare().cut_threshold_tokens, 70000);
  rmSync(e.base, { recursive: true, force: true });
});

test("SPEC's engram-file fallback for cut_threshold_tokens holds per layer", () => {
  assert.match(sectionBody(spec, "Config"), /`<config>\/engram\/config\.json` \(global\) or `<project root>\/\.engram\/config\.json` \(project\)/);
  const e = env();
  const cut = () => JSON.parse(tc(e, ["config", "prepare", "--json"], "", NO_ROOT_OVERRIDE)).cut_threshold_tokens;
  mkdirSync(join(e.cfg, "engram"), { recursive: true });
  writeFileSync(join(e.cfg, "engram", "config.json"), JSON.stringify({ prepare: { cut_threshold_tokens: 80000 } }));
  assert.equal(cut(), 80000);
  mkdirSync(join(e.cfg, "torch"), { recursive: true });
  writeFileSync(join(e.cfg, "torch", "config.json"), JSON.stringify({ prepare: { cut_threshold_tokens: 90000 } }));
  assert.equal(cut(), 90000);
  mkdirSync(join(e.proj, ".engram"), { recursive: true });
  writeFileSync(join(e.proj, ".engram", "config.json"), JSON.stringify({ prepare: { cut_threshold_tokens: 60000 } }));
  assert.equal(cut(), 60000);
  mkdirSync(join(e.proj, ".torch"), { recursive: true });
  writeFileSync(join(e.proj, ".torch", "config.json"), JSON.stringify({ prepare: { cut_threshold_tokens: 50000 } }));
  assert.equal(cut(), 50000);
  rmSync(e.base, { recursive: true, force: true });
});

test("SPEC's project-root section names every marker findProjectRoot walks for, and .git", () => {
  assert.deepEqual(ROOT_MARKERS, [".engram", ".torch"]);
  const section = sectionBody(spec, "Project root");
  for (const name of [".git", ...ROOT_MARKERS]) assert.ok(section.includes(`\`${name}\``), `SPEC's Project root section omits ${name}`);
});

const hasRootMarkerAbove = (dir) => {
  for (let d = dirname(dir); ; d = dirname(d)) {
    if ([".git", ...ROOT_MARKERS].some((m) => existsSync(join(d, m)))) return d;
    if (dirname(d) === d) return null;
  }
};

const withTempBase = (t, body) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "torch-spec-root-")));
  try {
    const blocker = hasRootMarkerAbove(base);
    if (blocker) return t.skip(`${blocker} is above the temp dir and holds a root marker, so the walk would stop there`);
    const dir = (...parts) => { const d = join(base, ...parts); mkdirSync(d, { recursive: true }); return d; };
    body(base, dir);
  } finally { rmSync(base, { recursive: true, force: true }); }
};

test("SPEC's project-root walk text: nearest .git first, then nearest marker, then the working directory", () => {
  const section = sectionBody(spec, "Project root");
  assert.match(section, /First, the nearest directory that contains `\.git` \(a directory or a file\)/);
  assert.match(section, /If no ancestor has `\.git`, the nearest directory that contains `\.engram` or `\.torch`/);
  assert.match(section, /If neither is found, the working directory itself/);
  assert.match(section, /A `\.git` anywhere above beats a `\.engram` or `\.torch` closer to the working directory/);
});

test("findProjectRoot follows SPEC's walk on git, marker, mixed and bare layouts", (t) => {
  withTempBase(t, (base, dir) => {
    dir("gitdir", ".git"); dir("gitdir", "a", "b");
    assert.equal(findProjectRoot(join(base, "gitdir", "a", "b")), join(base, "gitdir"));
    dir("gitfile", "a"); writeFileSync(join(base, "gitfile", ".git"), "gitdir: /elsewhere\n");
    assert.equal(findProjectRoot(join(base, "gitfile", "a")), join(base, "gitfile"));
    for (const marker of [".engram", ".torch"]) {
      dir(`m${marker}`, marker); dir(`m${marker}`, "a", "b");
      assert.equal(findProjectRoot(join(base, `m${marker}`, "a", "b")), join(base, `m${marker}`));
    }
    dir("mixed", ".git"); dir("mixed", "inner", ".engram"); dir("mixed", "inner", ".torch"); dir("mixed", "inner", "deep");
    assert.equal(findProjectRoot(join(base, "mixed", "inner", "deep")), join(base, "mixed"));
    dir("mixed2", ".engram"); dir("mixed2", "inner", ".torch"); dir("mixed2", "inner", "deep");
    assert.equal(findProjectRoot(join(base, "mixed2", "inner", "deep")), join(base, "mixed2", "inner"));
    const bare = dir("bare", "a", "b");
    assert.equal(findProjectRoot(bare), bare);
  });
});

test("SPEC's shared-root text: ENGRAM_ROOT first, then a linked worktree maps to its main checkout", () => {
  const section = sectionBody(spec, "Project root");
  assert.match(section, /If `ENGRAM_ROOT` is set and non-empty, its value \(as an absolute path\) is the project root/);
  assert.match(section, /holds a `\.git` file \(a linked git worktree\) whose `gitdir` has a `commondir` that resolves to a `\.git` directory, the project root is the main checkout/);
  assert.match(section, /The project config file lives under this root, and `<project folder name>` is its base name/);
});

test("the project root honours ENGRAM_ROOT, then maps a linked worktree to its main checkout", (t) => {
  withTempBase(t, (base, dir) => {
    const main = dir("main"); dir("main", ".git", "worktrees", "wt");
    writeFileSync(join(main, ".git", "worktrees", "wt", "commondir"), "../..\n");
    const wt = dir("wt", "sub");
    writeFileSync(join(base, "wt", ".git"), `gitdir: ${join(main, ".git", "worktrees", "wt")}\n`);
    const saved = process.env.ENGRAM_ROOT;
    try {
      delete process.env.ENGRAM_ROOT;
      assert.equal(findProjectRoot(wt), join(base, "wt"));
      assert.equal(sharedProjectRoot(wt), main);
      assert.equal(torchConfigFiles(wt).project, join(main, ".torch", "config.json"));
      assert.equal(basename(torchSavedDir(wt)), "main");
      const override = dir("override-root");
      process.env.ENGRAM_ROOT = override;
      assert.equal(sharedProjectRoot(wt), override);
      assert.equal(torchConfigFiles(wt).project, join(override, ".torch", "config.json"));
      assert.equal(basename(torchSavedDir(wt)), "override-root");
      process.env.ENGRAM_ROOT = "";
      assert.equal(sharedProjectRoot(wt), main);
    } finally {
      if (saved === undefined) delete process.env.ENGRAM_ROOT; else process.env.ENGRAM_ROOT = saved;
    }
  });
});

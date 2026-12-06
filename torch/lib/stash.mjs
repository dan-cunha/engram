import { readFileSync, readdirSync, existsSync, writeFileSync, mkdirSync, rmSync, renameSync, statSync, realpathSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname, basename } from "node:path";
import { globalStoreDir, projectStoreDir, savedDir, savedRoot, retiredRoot, retiredDir, sharedProjectRoot } from "./paths.mjs";
import { parseFrontmatter } from "./text.mjs";
import { trackerSettled } from "./tracker.mjs";

// ---- stash: ephemeral torches parked on disk (NOT records) -----------------
// A stash is a dormant torch put down for a while. It lives in the saved folder
// (<config>/torch/saved/<project folder name>/), apart from the memory records,
// and its presence on disk means "dormant" (disk-presence ⟺ dormant). There is
// no index: listing scans the folder, and each file names its project.
export function stashDir(cwd = process.cwd()) {
  return savedDir(cwd);
}

export function parseStash(abs) {
  const { fm, body } = parseFrontmatter(readFileSync(abs, "utf8"));
  const name = fm.name || basename(abs).replace(/\.md$/, "");
  return {
    abs, name, title: fm.title || name,
    scope: fm.scope || "project",
    ttl: fm.ttl || "30d",
    last_verified: fm.last_verified || null,
    evidence: fm.evidence || null,
    verified_against: fm.verified_against || null,
    supersedes: fm.supersedes || null,
    project: fm.project || null,
    run: fm.run || null,
    kind: fm.kind || null,
    body,
  };
}

const CHAIN_DONE_BODY = /^##\s+Next\s+none — chain done at generation \d+/m;
export function isChainDoneStash(s) {
  return s.kind === "chain-done" || CHAIN_DONE_BODY.test(s.body || "");
}

const realOrNull = (p) => { try { return realpathSync(p); } catch { return null; } };

function sameProject(recorded, root) {
  const a = realOrNull(recorded), b = realOrNull(root);
  return a !== null && b !== null ? a === b : recorded === root;
}

// Two projects can share a folder name, so the default folder keeps only files that name this
// project, name no project, or name a path that is gone (a moved repo keeps its torches).
export function listStashes(cwd = process.cwd(), dir = stashDir(cwd)) {
  if (!existsSync(dir)) return [];
  const stashes = readdirSync(dir).filter((f) => f.endsWith(".md")).map((f) => parseStash(join(dir, f)));
  if (dir !== stashDir(cwd)) return stashes;
  const root = sharedProjectRoot(cwd);
  return stashes.filter((s) => !s.project || realOrNull(s.project) === null || sameProject(s.project, root));
}

export function splitStashes(cwd = process.cwd()) {
  const all = listStashes(cwd);
  return { stashes: all.filter((s) => !isChainDoneStash(s)), finished: all.filter(isChainDoneStash) };
}

function readStashProject(abs) {
  try { return parseStash(abs).project; } catch { return null; }
}

export function writeStash(cwd, { name, title, body, scope = "project", ttl = "30d", last_verified, run, kind, dir = stashDir(cwd), project = sharedProjectRoot(cwd) } = {}) {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const lv = last_verified || new Date().toISOString().slice(0, 10);
  let savedName = name;
  let abs = join(dir, `${name}.md`);
  if (project && existsSync(abs)) {
    const owner = readStashProject(abs);
    if (owner && !sameProject(owner, project)) {
      savedName = `${name}-${createHash("sha1").update(project).digest("hex").slice(0, 6)}`;
      abs = join(dir, `${savedName}.md`);
    }
  }
  const fm = [`title: ${title}`, `name: ${savedName}`, `scope: ${scope}`, `last_verified: ${lv}`, `ttl: ${ttl}`];
  if (project) fm.push(`project: ${project}`);
  if (run) fm.push(`run: ${run}`);
  if (kind) fm.push(`kind: ${kind}`);
  writeFileSync(abs, `---\n${fm.join("\n")}\n---\n${body}\n`);
  return abs;
}

// Atomic pop: re-verify the file against disk (the SessionStart title list is a
// cached snapshot — a concurrent session may have popped it), read, delete.
// Returns null if nothing matched / lost the race; throws if a substring matches several stashes.
export function popStash(cwd, slug, dir = stashDir(cwd), { exact = false } = {}) {
  const all = listStashes(cwd, dir);
  let s = all.find((x) => x.name === slug);
  if (!s && !exact) {
    const matches = all.filter((x) => x.name.includes(slug));
    if (matches.length > 1) throw new Error(`"${slug}" matches ${matches.length} stashed torches: ${matches.map((m) => m.name).join(", ")} — name one exactly`);
    s = matches[0];
  }
  if (!s || !existsSync(s.abs)) return null;
  const { name, title, body } = s;
  removeStashFile(s.abs);
  return { name, title, body };
}

function removeStashFile(abs) {
  rmSync(abs);
}

function moveStashFile(abs, destDir) {
  mkdirSync(destDir, { recursive: true });
  let dest = join(destDir, basename(abs));
  if (existsSync(dest)) dest = join(destDir, basename(abs).replace(/\.md$/, `-${Date.now()}.md`));
  renameSync(abs, dest);
  return dest;
}

export function pruneChainDoneStashes(cwd, { apply = false, dir = stashDir(cwd) } = {}) {
  const done = listStashes(cwd, dir).filter(isChainDoneStash);
  if (apply) for (const s of done) removeStashFile(s.abs);
  return done.map((s) => s.name);
}

export function retiredStashDir(cwd = process.cwd()) {
  return retiredDir(cwd);
}

const WHERE_SECTION = /^##[ \t]+Where\b([\s\S]*?)(?=^##[ \t]|(?![\s\S]))/m;
const NOTHING_TO_CHECK = "the tracker named nothing to check";
const UNKNOWN_NEVER_RETIRES = "a live query failed; unknown never retires";

export const whereSection = (body) => WHERE_SECTION.exec(body || "")?.[1] ?? "";

export function evaluateBlockedStash(s, answer) {
  const verdict = (retire, reason, evidence = []) => ({ name: s.name, abs: s.abs, retire, reason, evidence });
  if (answer.failure) return verdict(false, UNKNOWN_NEVER_RETIRES, [`tracker: unknown (${answer.failure})`]);
  if (answer.missing.length) return verdict(false, answer.missing.join("; "));
  if (!answer.refs.length) return verdict(false, NOTHING_TO_CHECK);
  const evidence = answer.refs.map((r) => (r.error ? `${r.label}: unknown (${r.error})` : `${r.label}: ${r.state}`));
  if (answer.refs.some((r) => r.error)) return verdict(false, UNKNOWN_NEVER_RETIRES, evidence);
  if (answer.refs.some((r) => r.settled !== true)) return verdict(false, answer.reasons.live, evidence);
  return verdict(true, answer.reasons.settled, evidence);
}

export function pruneBlockedStashes(cwd, { apply = false, dir = stashDir(cwd), retiredDir = retiredStashDir(cwd), settled = (text) => trackerSettled(cwd, text) } = {}) {
  const verdicts = listStashes(cwd, dir)
    .filter((s) => s.name.startsWith("chain-blocked-"))
    .map((s) => evaluateBlockedStash(s, settled(whereSection(s.body))));
  if (apply) for (const v of verdicts) if (v.retire) v.moved = moveStashFile(v.abs, retiredDir);
  return verdicts;
}

// Retitle a stash in place (frontmatter), preserving body and
// last_verified — a rename is not a re-verification of the work.
export function renameStash(cwd, slug, title, dir = stashDir(cwd), { exact = false } = {}) {
  const list = listStashes(cwd, dir);
  const s = list.find((x) => x.name === slug) || (exact ? null : list.find((x) => x.name.includes(slug)));
  if (!s) return null;
  writeStash(cwd, { name: s.name, title, body: s.body, scope: s.scope, ttl: s.ttl, last_verified: s.last_verified, run: s.run, kind: s.kind, dir, project: s.project });
  return { name: s.name, title };
}

export function listAllStashes() {
  const root = savedRoot();
  if (!existsSync(root)) return [];
  return readdirSync(root).sort().flatMap((folder) => {
    const dir = join(root, folder);
    let files;
    try {
      if (!statSync(dir).isDirectory()) return [];
      files = readdirSync(dir).filter((f) => f.endsWith(".md")).sort();
    } catch { return []; }
    return files.flatMap((f) => {
      try {
        const s = parseStash(join(dir, f));
        return [{ abs: s.abs, name: s.name, title: s.title, store: dir, last_verified: s.last_verified, ttl: s.ttl, project: s.project, ...(s.run ? { run: s.run } : {}) }];
      } catch { return []; }
    });
  });
}

function readLegacyIndex() {
  const p = join(globalStoreDir(), "stash-index.json");
  if (!existsSync(p)) return {};
  try {
    const idx = JSON.parse(readFileSync(p, "utf8"));
    return idx !== null && typeof idx === "object" && !Array.isArray(idx) ? idx : {};
  } catch { return {}; }
}

function withProjectLine(raw, root) {
  const frontmatter = raw.match(/^---(\r?\n)(?:([\s\S]*?)\r?\n)?---\r?\n/);
  if (!frontmatter) return `---\nproject: ${root}\n---\n${raw}`;
  const [whole, eol, block = ""] = frontmatter;
  if (/^project:/m.test(block)) return raw;
  const lines = block ? `${block}${eol}` : "";
  return `---${eol}${lines}project: ${root}${eol}---${eol}${raw.slice(whole.length)}`;
}

function copyForward(fromDir, toDir, project, bucket) {
  if (!existsSync(fromDir)) return;
  for (const f of readdirSync(fromDir).filter((x) => x.endsWith(".md")).sort()) {
    const from = join(fromDir, f);
    const content = withProjectLine(readFileSync(from, "utf8"), project);
    const to = join(toDir, f);
    const row = { name: f.replace(/\.md$/, ""), from, to, project };
    if (existsSync(to)) { (readFileSync(to, "utf8") === content ? bucket.skipped : bucket.clashes).push(row); continue; }
    mkdirSync(toDir, { recursive: true });
    writeFileSync(to, content);
    bucket.copied.push(row);
  }
}

export function importLegacyStashes(cwd) {
  const dirs = new Set([join(projectStoreDir(cwd), "stash")]);
  for (const [abs, meta] of Object.entries(readLegacyIndex())) dirs.add(meta?.store || dirname(abs));
  const result = { copied: [], skipped: [], clashes: [], retired: { copied: [], skipped: [], clashes: [] } };
  for (const dir of dirs) {
    const project = dirname(dirname(dir));
    const folder = basename(project);
    copyForward(dir, join(savedRoot(), folder), project, result);
    copyForward(join(dirname(dir), "stash-retired"), join(retiredRoot(), folder), project, result.retired);
  }
  return result;
}

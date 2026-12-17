// The deterministic half of a torch: stdout is the pasteable skeleton, stderr the provenance, heading menu and char budget.
import { readFileSync, readdirSync, existsSync, statSync, realpathSync } from "node:fs";
import { join, sep, basename, relative, dirname, resolve } from "node:path";
import { homedir } from "node:os";
import { execFileSync } from "node:child_process";
import { configDir, findProjectRoot } from "./paths.mjs";
import { PREPARE_DEFAULTS, prepareConfig } from "./prepare-config.mjs";
import { trackerBranch, trackerIssue } from "./tracker.mjs";

export { PREPARE_DEFAULTS, prepareConfig };

const HOME = homedir();
const MAX_KEY_PATHS = 6;
const MAX_HEADINGS = 14;

export function transcriptRoot() {
  return process.env.ENGRAM_TRANSCRIPT_ROOT || join(configDir(), "projects");
}

const tilde = (p) => (p === HOME ? "~" : p.startsWith(HOME + sep) ? `~${p.slice(HOME.length)}` : p);

// Lossy: two cwds can encode to one dir name, so a miss falls back to the `cwd` field inside the transcripts.
function encodeCwd(cwd) { return cwd.replace(/[^A-Za-z0-9]/g, "-"); }

function jsonlIn(dir) {
  try { return readdirSync(dir).filter((f) => f.endsWith(".jsonl")).map((f) => join(dir, f)); }
  catch { return []; }
}

export function firstCwd(path) {
  try {
    for (const line of readFileSync(path, "utf8").split("\n", 200)) {
      if (!line.trim()) continue;
      try { const d = JSON.parse(line); if (d.cwd) return d.cwd; } catch {}
    }
  } catch {}
  return null;
}

function mtime(p) { try { return statSync(p).mtimeMs; } catch { return 0; } }

// Subagent transcripts hide one level deeper, at <project>/<session>/subagents/.
function subagentsOf(main) {
  return jsonlIn(join(main.replace(/\.jsonl$/, ""), "subagents"));
}

// The project dir is keyed on the cwd the session STARTED in — usually an ancestor of the shell cwd, in either symlink spelling.
function cwdCandidates(cwd) {
  const out = new Set();
  for (const start of [resolve(cwd), realp(resolve(cwd))]) {
    for (let d = start; ; d = dirname(d)) {
      out.add(d);
      if (dirname(d) === d || d === HOME) break;
    }
  }
  return [...out];
}

function allProjectDirs(root) {
  try { return readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => join(root, e.name)); }
  catch { return null; }
}

/** Top-level transcripts for sessions keyed on this cwd (or an ancestor). */
function cwdTranscripts(cwd) {
  const root = transcriptRoot();
  const cands = cwdCandidates(cwd);
  const encodedDirs = cands.map((c) => join(root, encodeCwd(c))).filter((d) => existsSync(d));
  if (encodedDirs.length) return encodedDirs.flatMap(jsonlIn);
  const dirs = allProjectDirs(root);
  if (!dirs) return [];
  const set = new Set(cands.map(realp));
  return dirs.flatMap(jsonlIn).filter((f) => { const c = firstCwd(f); return c && set.has(realp(c)); });
}

/** Resolve the transcript for this session: a session id/prefix is searched across every project dir, else newest for this cwd. */
export function resolveSession(cwd, sessionId) {
  let files;
  if (sessionId) {
    const dirs = allProjectDirs(transcriptRoot());
    if (!dirs) return null;
    files = dirs.flatMap(jsonlIn).filter((f) => basename(f, ".jsonl").startsWith(sessionId));
  } else {
    files = cwdTranscripts(cwd);
  }
  if (!files.length) return null;
  const main = files.sort((a, b) => mtime(b) - mtime(a))[0];
  return { id: basename(main, ".jsonl"), main, subagents: subagentsOf(main) };
}

const PATH_TOKEN = /(?:~\/|\.{0,2}\/)?(?:[\w.@+-]+\/)*[\w.@+-]+\.[A-Za-z][\w]{0,4}/g;
const PATH_DENY = /\.(jsonl|lock|png|jpg|jpeg|gif|pdf|zip|gz|tgz)$|(^|\/)node_modules\//;

// Under bypass permissions the edits go through the shell, so tool `file_path` inputs alone see nothing.
function pathsInCommand(cmd, root, cwd, sink) {
  for (const tok of cmd.match(PATH_TOKEN) || []) {
    if (PATH_DENY.test(tok)) continue;
    const abs = tok.startsWith("~/") ? join(HOME, tok.slice(2))
      : tok.startsWith("/") ? tok
      : [join(root, tok), join(cwd, tok)].find((c) => isFile(c));
    if (!abs || NOISE.test(abs) || !isFile(abs)) continue;
    sink(abs);
  }
}

function isFile(p) { try { return statSync(p).isFile(); } catch { return false; } }

// git reports a resolved toplevel while the transcript records the unresolved cwd; an unnormalized prefix test renders every key path absolute.
function realp(p) { try { return realpathSync(p); } catch { return p; } }

const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
const READ_TOOLS = new Set(["Read"]);
// Session scratch is never a cold session's key path.
const NOISE = /(\/\.claude\/projects\/|\/scratchpad\/|^\/tmp\/|^\/private\/tmp\/|\.jsonl$)/;

/** Walk a session's records for the facts a torch needs: branch, files touched, commands run. */
export function scanSession(session, root = process.cwd(), cwd = root) {
  const paths = new Map();   // abs -> { weight, last }
  const bash = [];
  let branch = null, n = 0, i = 0;
  for (const f of [session.main, ...session.subagents]) {
    let lines;
    try { lines = readFileSync(f, "utf8").split("\n"); } catch { continue; }
    for (const line of lines) {
      if (!line.trim()) continue;
      let d; try { d = JSON.parse(line); } catch { continue; }
      n++; i++;
      if (d.gitBranch) branch = d.gitBranch;
      if (d.type !== "assistant") continue;
      for (const b of d.message?.content || []) {
        if (b?.type !== "tool_use") continue;
        const w = EDIT_TOOLS.has(b.name) ? 3 : READ_TOOLS.has(b.name) ? 1 : 0;
        const p = b.input?.file_path || b.input?.notebook_path;
        if (w && typeof p === "string" && !NOISE.test(p)) {
          const cur = paths.get(p) || { weight: 0, last: 0 };
          paths.set(p, { weight: cur.weight + w, last: i });
        }
        if (b.name === "Bash" && typeof b.input?.command === "string") {
          bash.push(b.input.command);
          const at = i;
          pathsInCommand(b.input.command, root, cwd, (abs) => {
            const cur = paths.get(abs) || { weight: 0, last: 0 };
            paths.set(abs, { weight: cur.weight + 2, last: at });
          });
        }
      }
    }
  }
  return { branch, paths, bash, records: n };
}

const TRAP_LINE = /^\s*(?:[-*]\s+)?\[([A-Za-z0-9][\w-]{0,39})·(\d+)\]\s+(\S.*?)\s*$/;
// A skill body arrives as an ordinary user text record, so an injected SKILL.md would otherwise read as a pasted torch.
const SKILL_INJECT = /^\s*(?:<command-message>|<command-name>|Base directory for this skill:)|\nBase directory for this skill:/;

const HOOK_TORCH_HEADER = /^Torch carried from the previous session\b.*\n/m;

function hookTorchBodies(content) {
  const blobs = typeof content === "string" ? [content] : Array.isArray(content) ? content.map((b) => (typeof b === "string" ? b : b?.text)) : [];
  const bodies = [];
  for (const blob of blobs) {
    const header = typeof blob === "string" && HOOK_TORCH_HEADER.exec(blob);
    if (header) bodies.push(blob.slice(header.index + header[0].length));
  }
  return bodies;
}

function textBlobs(content, tools) {
  if (typeof content === "string") return [content];
  if (!Array.isArray(content)) return [];
  const out = [];
  for (const b of content) {
    if (b?.type === "text" && typeof b.text === "string") out.push(b.text);
    else if (tools && b?.type === "tool_result") out.push(...textBlobs(b.content, tools));
  }
  return out;
}

function countedLinesIn(blob) {
  const found = { traps: [], beliefs: [] };
  if (SKILL_INJECT.test(blob)) return found;
  let inBeliefs = false;
  for (const l of blob.split("\n")) {
    if (/^#{1,6}\s/.test(l)) inBeliefs = /^##\s+Beliefs\b/.test(l);
    const m = TRAP_LINE.exec(l);
    if (m) found[inBeliefs ? "beliefs" : "traps"].push({ id: m[1], count: Number(m[2]), text: m[3] });
  }
  return found;
}

/** Inherited traps and beliefs ride the paste chain, never disk — the prior torch is in this session's transcript. */
export function inheritedCounted(session, kind, cap = PREPARE_DEFAULTS.max_torch_chars) {
  let lines;
  try { lines = readFileSync(session.main, "utf8").split("\n"); } catch { return null; }
  const records = [];
  const hookTorches = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    let d; try { d = JSON.parse(line); } catch { continue; }
    // User records only: the assistant's own emitted torch would double-increment every count.
    if (d.type === "user") records.push(d.message?.content);
    // After pend → /clear the torch arrives as SessionStart additionalContext, never as a user record.
    else if (d.type === "attachment" && d.attachment?.type === "hook_additional_context") hookTorches.push(...hookTorchBodies(d.attachment.content));
  }
  // A pasted torch beats any tool output, so a doc that merely quotes trap lines can never outrank one.
  for (const tools of [false, true]) {
    for (const c of records) {
      for (const blob of textBlobs(c, tools)) {
        // A torch is capped (and torches stashed under an older, larger cap still resume), so a blob over 4x the cap is a document quoting trap lines, not a torch.
        if (tools && blob.length > cap * 4) continue;
        const lines = countedLinesIn(blob)[kind];
        if (lines.length) return lines;
      }
    }
  }
  // Last resort: a torch pasted or loaded later in the session is newer than the one the hook delivered at start.
  for (const blob of hookTorches) {
    const lines = countedLinesIn(blob)[kind];
    if (lines.length) return lines;
  }
  return null;
}

export const inheritedTraps = (session, cap) => inheritedCounted(session, "traps", cap);

function rankPaths(paths) {
  return [...paths.entries()]
    .sort((a, b) => b[1].weight - a[1].weight || b[1].last - a[1].last)
    .map(([p]) => p);
}

// Anchored at a segment head: unanchored, it matches "test" inside a heredoc body and reports source text as the test command.
const TEST_RE = /^(node\s+--test|npm\s+(run\s+)?test|pnpm\s+(run\s+)?test|yarn\s+test|npx\s+(jest|vitest)|(jest|vitest|pytest|rspec|phpunit|tox)\b|go\s+test|cargo\s+test|make\s+test|(\.\/)?bin\/(test|rails)\b)/;

// The command the session actually ran beats a guess; newest wins, then package.json's own script.
function testCmd(bash, root) {
  for (let i = bash.length - 1; i >= 0; i--) {
    if (bash[i].includes("<<")) continue;   // heredoc body is data, not a command
    for (const line of bash[i].split("\n")) {
      for (const seg of line.split(/&&|;/)) {
        const s = seg.trim().replace(/^(\w+=\S+\s+)+/, "");
        if (!TEST_RE.test(s)) continue;
        return s.split(/\s+\|\s+/)[0].replace(/\s+2>&1.*$/, "").trim();
      }
    }
  }
  try {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    if (pkg.scripts?.test) return "npm test";
  } catch {}
  return null;
}

const PLAN_WORD = /(plan|spec|design|adr|rfc|roadmap|proposal)/i;
const PLAN_DENY = /^(readme|changelog|claude|skill|agents?)\./i;

function planFile(ranked) {
  return ranked.find((p) => {
    const b = basename(p);
    return /\.mdx?$/i.test(b) && PLAN_WORD.test(b) && !PLAN_DENY.test(b);
  }) || null;
}

function headingsOf(path) {
  let raw;
  try { raw = readFileSync(path, "utf8"); } catch { return []; }
  return raw.split("\n").filter((l) => /^#{1,3}\s+\S/.test(l)).map((l) => l.trim());
}

function git(root, args) {
  if (!existsSync(root)) return null;
  try { return execFileSync("git", ["-C", root, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); }
  catch { return null; }
}

/** repo@branch + short sha + clean/dirty. Null when root is not a git repo. */
function gitFacts(root) {
  const head = git(root, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (!head) return null;
  return {
    branch: head,
    short: git(root, ["rev-parse", "--short", "HEAD"]) || "?",
    dirty: (git(root, ["status", "--porcelain"]) || "") !== "",
  };
}

const MEASURE_LINES_LEFT = 5;

/** Build the draft. `det` counts only the deterministic lines, so the reported budget is what the model actually has left. */
export function renderDraft({ cwd = process.cwd(), sessionId, max, maxLines, tracker = { issue: (root, branch) => trackerIssue(cwd, root, branch), branch: (root, branch) => trackerBranch(cwd, root, branch) } } = {}) {
  // Where addresses a REPO, so the git toplevel wins over the engram project root.
  const root = git(cwd, ["rev-parse", "--show-toplevel"]) || findProjectRoot(cwd);
  const cfg = prepareConfig(cwd) || {};
  const cap = max ?? (cfg.max_torch_chars ?? PREPARE_DEFAULTS.max_torch_chars);
  const lineCap = maxLines ?? (cfg.max_torch_lines ?? PREPARE_DEFAULTS.max_torch_lines);
  const headroom = cfg.fit_check_headroom_chars ?? PREPARE_DEFAULTS.fit_check_headroom_chars;
  const notes = [];

  const envId = sessionId ? "" : process.env.CLAUDE_CODE_SESSION_ID || "";
  const session = (envId && resolveSession(cwd, envId)) || resolveSession(cwd, sessionId);
  if (sessionId && !session) return { error: `torch: no transcript for session "${sessionId}" under ${tilde(transcriptRoot())}` };
  const scan = session ? scanSession(session, root, cwd) : { branch: null, paths: new Map(), bash: [], records: 0 };
  if (!session) notes.push(`no transcript found under ${tilde(transcriptRoot())} — key paths and test cmd omitted; Where is git-derived only`);

  const g = gitFacts(root);
  const ranked = rankPaths(scan.paths);
  const rootReal = realp(root);
  const rel = (p) => {
    const r = realp(p);
    return r.startsWith(rootReal + sep) ? relative(rootReal, r) : tilde(p);
  };

  const where = [];
  if (g) where.push(`${tilde(root)}@${g.branch} ${g.dirty ? "dirty" : "clean"} at ${g.short}`);
  else { where.push(tilde(root)); notes.push(`${tilde(root)} is not a git repo — no branch/sha in Where`); }

  const branch = g?.branch || scan.branch;
  const issueKey = branch && tracker.issue?.(root, branch);
  const found = branch ? tracker.branch(root, branch) : { issue: null, review: null, reviewUnknown: null };
  const issue = issueKey || found.issue;
  if (issue) where.push(issue);
  if (g && found.review) where.push(found.review.line);
  else if (g && found.reviewUnknown) notes.push(found.reviewUnknown);

  const cmd = session ? testCmd(scan.bash, root) : null;
  if (cmd) where.push(`tests \`${cmd}\``);
  else notes.push(`no test command ran this session and no scripts.test in ${tilde(root)}/package.json — fill the test cmd into Where by hand, or drop it`);

  const keys = ranked.slice(0, MAX_KEY_PATHS).map(rel);
  where.push(...keys);

  const plan = planFile(ranked);
  const headings = plan ? headingsOf(plan) : [];

  const inherited = session ? inheritedTraps(session, cap) : null;
  const carried = (inherited || []).map((t) => ({ ...t, count: t.count + 1 }));
  const trapBlock = carried.length
    ? ["## Traps", ...carried.map((t) => `- [${t.id}·${t.count}] ${t.text}`), "<you: AUDIT every line above per stderr — keep only what earns its seat; add new ones as [id·0]>"]
    : ["## Traps  <you: [id·0] lines; drop this line if none>"];

  const inheritedBeliefs = session ? inheritedCounted(session, "beliefs", cap) : null;
  const beliefs = (inheritedBeliefs || []).map((b) => ({ ...b, count: b.count + 1 }));
  const beliefBlock = beliefs.length
    ? ["## Beliefs", ...beliefs.map((b) => `- [${b.id}·${b.count}] ${b.text}`), "<you: run the check of the one belief Next rests on unless N is 0 or 1 — reset to ·0 if it passes, drop if it fails or no longer bears on Next; add new inferences as [id·0]>"]
    : [];

  const det = [];
  if (plan) det.push(`## Plan   ${rel(plan)} — step <n>: <heading VERBATIM from the list on stderr> · next step <n+1>: <heading VERBATIM>`);
  const whereLine = `## Where  ${where.map((w) => String(w).replace(/\s+/g, " ").trim()).join(" · ")}`;

  const body = [
    "# <one-line goal — you>",
    "",
    ...det,
    "## Next   <you: single imperative next action>",
    whereLine,
    ...beliefBlock,
    ...trapBlock,
    "",
  ].join("\n");

  const detText = [...det, whereLine, ...beliefBlock, ...(carried.length ? trapBlock : [])].join("\n");
  const detChars = detText.length;
  const detLines = nonBlankLines(detText);
  const err = [];
  if (session) err.push(`draft from session ${session.id.slice(0, 8)} · ${scan.records} records · ${session.subagents.length} subagent transcript(s)`);
  if (plan) {
    err.push(`plan ${rel(plan)} — headings VERBATIM (copy, never paraphrase):`);
    headings.slice(0, MAX_HEADINGS).forEach((h, i) => err.push(`  ${i + 1}. ${h}`));
    if (headings.length > MAX_HEADINGS) err.push(`  … ${headings.length - MAX_HEADINGS} more — read ${rel(plan)} directly`);
  }
  if (carried.length) {
    err.push(`traps to AUDIT: ${carried.length} — counts ALREADY incremented, never re-count; keep a line only if it is unresolved, still true, bears on Next, and no record already holds it:`);
    for (const t of carried) {
      err.push(`  [${t.id}·${t.count}]`);
    }
  } else if (session) {
    notes.push("no prior-torch traps in this session's transcript — anything you add starts at ·0");
  }
  if (beliefs.length) err.push(`beliefs carried: ${beliefs.length} — counts ALREADY incremented, never re-count`);
  for (const n of notes) err.push(`note: ${n}`);
  const left = cap - detChars;
  const linesLeft = lineCap - detLines;
  const lineUse = `${detLines} deterministic lines / ${lineCap}`;
  err.push(detChars > cap || detLines > lineCap
    ? `OVER: ${detChars} deterministic chars / ${cap} · ${lineUse} — shed key paths from Where; recompress, never truncate`
    : left >= headroom && linesLeft >= MEASURE_LINES_LEFT
      ? `fit: ${detChars} deterministic chars / ${cap} — ${left} left · ${lineUse} — ${linesLeft} left, for the goal line, Next and Traps; skip \`torch fit\` unless your half runs past that`
      : `fit: ${detChars} deterministic chars / ${cap} — only ${left} left · ${lineUse} — only ${linesLeft} left, for the goal line, Next and Traps; measure with \`torch fit\` before emitting`);

  return { text: body, stderr: err.join("\n"), det: detChars, cap, detLines, lineCap, over: Math.max(0, detChars - cap) + Math.max(0, detLines - lineCap) };
}

// A torch is a paste-carried artifact — it costs the next session context before
// it has done anything, and in goal mode it becomes a `/goal` argument the CLI
// hard-rejects past 4000 chars. So the cap is measured, not eyeballed: models
// cannot count characters or lines, and "keep it terse" has never held a torch down.
// Returns { n, cap, lines, lineCap, charsOver, linesOver, over } — over > 0 means it does not fit.
export const nonBlankLines = (text) => text.split("\n").filter((l) => l.trim() !== "").length;

export function torchFit(body, cap, lineCap = PREPARE_DEFAULTS.max_torch_lines) {
  const n = body.length;
  const lines = nonBlankLines(body);
  const charsOver = Math.max(0, n - cap);
  const linesOver = lineCap == null ? 0 : Math.max(0, lines - lineCap);
  return { n, cap, lines, lineCap, charsOver, linesOver, over: charsOver + linesOver };
}

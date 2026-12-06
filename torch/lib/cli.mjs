import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { deriveTitle, slugify } from "./text.mjs";
import { listStashes, writeStash, popStash, pruneChainDoneStashes, pruneBlockedStashes, retiredStashDir, listAllStashes, renameStash, importLegacyStashes } from "./stash.mjs";
import { renderDraft, resolveSession, torchFit, prepareConfig, PREPARE_DEFAULTS } from "./torch.mjs";
import { writePending, paneKey } from "./pending.mjs";
import { trackerCommand, retiredBlockedKeyRefusal } from "./tracker.mjs";
import { handoffCommands, draftPendCommands, configPrepareCommand } from "./commands.mjs";

const PROG = process.env.TORCH_PROG || "torch";
const CWD = process.env.TORCH_CWD || process.cwd();
delete process.env.TORCH_PROG;
delete process.env.TORCH_CWD;

const COMMANDS = [...handoffCommands(PROG), ...draftPendCommands(PROG), configPrepareCommand(PROG)]
  .sort((a, b) => a.order - b.order);
const USAGE = Object.fromEntries(COMMANDS.map((c) => [c.name, c.usage]));
const CMD_FLAGS = Object.fromEntries(COMMANDS.map((c) => [c.name, Object.keys(c.flags)]));
const BOOL_FLAGS = new Set(["help", ...COMMANDS.flatMap((c) => Object.entries(c.flags).filter(([, kind]) => kind === "bool").map(([name]) => name))]);

// Valueless flags must not consume the following token (else a positional body
// gets eaten, e.g. `stash --yes "body"`).
function parseArgs(argv) {
  const flags = {}; const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      if (eq > 0) { flags[a.slice(2, eq)] = a.slice(eq + 1); continue; }
      const key = a.slice(2);
      if (BOOL_FLAGS.has(key)) { flags[key] = true; continue; }
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) { flags[key] = next; i++; }
      else flags[key] = true;
    } else pos.push(a);
  }
  return { flags, pos };
}

// parseArgs accepts any `--key`, so a flag a command does not read used to be
// absorbed in silence and resurface as a downstream "no body" or a no-op — which
// reads as a broken command rather than a typo. Checked against the registry's
// per-command flags before dispatch so the wrong name is named.
function unknownFlagError(cmd, flags) {
  const known = CMD_FLAGS[cmd];
  if (!known) return null;
  const bad = Object.keys(flags).filter((k) => k !== "help" && !known.includes(k));
  if (!bad.length) return null;
  return `${PROG} ${cmd}: unknown flag${bad.length > 1 ? "s" : ""} ${bad.map((b) => `--${b}`).join(", ")}\n`
    + `${cmd} takes: ${known.map((k) => `--${k}`).join(" ")}\n`
    + `\n${USAGE[cmd]}`;
}

function sleepMs(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }

// Transient on a non-blocking pipe under load — the writer is descheduled and
// fd 0 is not ready yet. Retry rather than treat it as end-of-input.
const STDIN_RETRY = new Set(["EAGAIN", "EWOULDBLOCK", "EINTR"]);
// Nothing is attached to fd 0; an empty body is the honest answer.
const STDIN_ABSENT = new Set(["EBADF", "ENXIO", "ENOENT"]);

// Returns "" only when stdin is genuinely empty or absent. A read that FAILS is
// not an empty body: swallowing it reports as "no torch body", which reads as a
// bad flag and sends you hunting the wrong bug.
function readStdin() {
  if (process.stdin.isTTY) return "";
  for (let attempt = 0; ; attempt++) {
    try { const text = readFileSync(0, "utf8"); return text.trim(); }
    catch (e) {
      if (STDIN_ABSENT.has(e.code)) return "";
      if (STDIN_RETRY.has(e.code) && attempt < 50) { sleepMs(2); continue; }
      console.error(`${PROG}: stdin was attached but could not be read (${e.code || e.message}).`);
      console.error(`This is not an empty body. Retry, or pass the text as an argument instead of a pipe.`);
      process.exit(1);
    }
  }
}

const stringFlag = (v) => (typeof v === "string" ? v : undefined);

const stashDirFlag = (flags) => stringFlag(flags["stash-dir"]);

function stashDie(error, json) {
  if (json) console.log(JSON.stringify({ ok: false, error }));
  else console.error(error);
  process.exit(1);
}

function cmdResume(flags, pos) {
  const json = flags.json === true;
  if (json && !pos[0]) stashDie(`${PROG} resume --json <slug>`, true);
  if (!pos[0]) return listStash(false);
  let popped;
  try { popped = popStash(CWD, pos[0], stashDirFlag(flags), { exact: json }); }
  catch (err) { stashDie(err.message, json); }
  if (!popped) stashDie(`no stashed torch matching "${pos[0]}"`, json);
  if (json) { console.log(JSON.stringify({ ok: true, name: popped.name, title: popped.title, body: popped.body })); return; }
  console.log(`─── ${popped.name} ───\n${popped.body}`);
  console.log(`\n(popped — stash deleted; the thread is ephemeral again. Re-stash at session end if still dangling.)`);
}

function listStash(all, { json = false, dir } = {}) {
  const rows = all ? listAllStashes() : listStashes(CWD, dir);
  if (json) { console.log(JSON.stringify(rows)); return; }
  const now = Date.now();
  if (!rows.length) { console.log(all ? "no stashed torches (any repo)" : "no stashed torches"); return; }
  console.log(all ? "stashed torches (all repos):" : "stashed torches:");
  for (const s of rows) {
    const age = s.last_verified ? `${Math.floor((now - Date.parse(s.last_verified)) / 864e5)}d` : "-";
    console.log(`  ${s.name}  (${age})  — ${s.title}${all ? `   [${s.store}]` : ""}`);
  }
  console.log(`\n${PROG} resume <slug> to inject + pop one`);
}

function posIntFlag(cmd, name, v, json = false) {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) stashDie(`${PROG} ${cmd}: --${name} must be a positive integer (got "${v}")`, json);
  return n;
}

function fitCap(flags, json = false) {
  return posIntFlag("fit", "max", flags.max, json) ?? (prepareConfig(CWD)?.max_torch_chars ?? PREPARE_DEFAULTS.max_torch_chars);
}

function fitOverError(cmd, f) {
  return `${cmd}: ${f.n}/${f.cap} chars — OVER by ${f.over}; recompress, never truncate`;
}

function cmdFit(flags, pos) {
  const json = flags.json === true;
  const body = (pos.join(" ") || readStdin()).trim();
  if (!body && !json) { console.error(`${PROG} fit: no torch body (pass text or pipe via stdin)`); process.exit(1); }
  const f = torchFit(body, fitCap(flags, json));
  if (json) {
    console.log(JSON.stringify({ ok: true, ...f }));
    if (f.over) process.exit(1);
    return;
  }
  if (f.over) { console.error(fitOverError("fit", f)); process.exit(1); }
  console.log(`fit: ${f.n}/${f.cap} chars — ok`);
}

function firstTranscriptCwd(file) {
  try {
    for (const line of readFileSync(file, "utf8").split("\n", 200)) {
      try { const cwd = JSON.parse(line).cwd; if (cwd) return cwd; } catch {}
    }
  } catch {}
  return null;
}

// The Bash call that runs `torch --pend` may sit in another repo (`cd x && torch ...`); the session's own transcript records where the session lives.
function sessionProjectDir() {
  const id = process.env.CLAUDE_CODE_SESSION_ID;
  const transcript = id && resolveSession(CWD, id);
  return (transcript && firstTranscriptCwd(transcript.main)) || CWD;
}

function cmdPend(flags) {
  if (!paneKey()) { console.log(`${PROG} pend: no terminal pane id, so nothing was pended; paste the torch after /clear.`); return; }
  const body = readStdin().trim();
  if (!body) { console.error(`${PROG} pend: no torch body on stdin`); process.exit(1); }
  console.log(`pended torch → ${writePending(body, { cwd: sessionProjectDir(), auto: flags.auto === true, recap: typeof flags.recap === "string" ? flags.recap : "" })} (claimed once by the next /clear in this pane, from this project)`);
}

// Deterministic Where/Plan, already fit-checked; a pipe carries only the torch, notes go to stderr.
function draft(flags, label) {
  const r = renderDraft({
    cwd: CWD,
    sessionId: typeof flags.session === "string" ? flags.session : undefined,
    max: posIntFlag(label, "max", flags.max),
  });
  if (r.error) { console.error(r.error); process.exit(1); }
  process.stdout.write(r.text);
  console.error(r.stderr);
  if (r.over) process.exit(1);
}

const cmdDraft = (flags) => draft(flags, "draft");

function cmdTorch(flags) {
  if (flags.pend === true) {
    if (!paneKey()) { console.log(`${PROG} torch --pend: no terminal pane id, so nothing was pended; paste the torch after /clear.`); return; }
    const body = readStdin().trim();
    if (!body) { console.error(`${PROG} torch --pend: no torch body on stdin`); process.exit(1); }
    console.log(`pended torch → ${writePending(body, { cwd: sessionProjectDir(), auto: flags.auto === true, recap: typeof flags.recap === "string" ? flags.recap : "" })} (claimed once by the next /clear in this pane, from this project)`);
    return;
  }
  if (flags.draft !== true) { console.log(USAGE.torch); return; }
  draft(flags, "torch");
}

function cmdStashPruneBlocked(apply) {
  const refusal = retiredBlockedKeyRefusal(CWD);
  if (refusal) { console.error(`${PROG} stash prune --blocked: ${refusal} — nothing was checked, nothing retired`); process.exit(1); }
  if (!trackerCommand(CWD)) { console.error(`${PROG} stash prune --blocked: no tracker configured (tracker.command) — nothing was checked, nothing retired`); process.exit(1); }
  const verdicts = pruneBlockedStashes(CWD, { apply });
  for (const v of verdicts) {
    console.log(`${v.retire ? (apply ? "RETIRED" : "RETIRE") : "KEEP"}  ${v.name} — ${v.reason}`);
    for (const e of v.evidence) console.log(`    ${e}`);
  }
  const n = verdicts.filter((v) => v.retire).length;
  console.log(`${apply ? "retired" : "DRY-RUN: would retire"} ${n} of ${verdicts.length} chain-blocked stash(es) to ${retiredStashDir(CWD)}`);
  if (!apply && n) console.log(`${PROG} stash prune --blocked --apply to move them`);
}

function cmdStash(flags, pos) {
  if (pos[0] === "ls") return listStash(flags.all === true, { json: flags.json === true, dir: stashDirFlag(flags) });
  if (pos[0] === "import-legacy") return cmdStashImportLegacy(flags.json === true);
  if (pos[0] === "prune" && flags.blocked === true) return cmdStashPruneBlocked(flags.apply === true);
  if (pos[0] === "prune") {
    const names = pruneChainDoneStashes(CWD, { apply: flags.apply === true });
    console.log(`${flags.apply === true ? "removed" : "DRY-RUN: would remove"} ${names.length} finished chain stash(es); chain-blocked and capped stashes are kept`);
    if (flags.apply !== true && names.length) console.log(`${PROG} stash prune --apply to delete them`);
    return;
  }
  if (pos[0] === "rename") {
    const slug = pos[1];
    const title = (pos.slice(2).join(" ").trim()) || (typeof flags.title === "string" ? flags.title : "");
    if (!slug || !title) stashDie(`${PROG} stash rename <slug> <new title>`, flags.json === true);
    let r;
    try { r = renameStash(CWD, slug, title, stashDirFlag(flags), { exact: flags.json === true }); }
    catch (err) { stashDie(err.message, flags.json === true); }
    if (!r) stashDie(`no stashed torch matching "${slug}"`, flags.json === true);
    console.log(flags.json === true ? JSON.stringify({ ok: true, name: r.name, title: r.title }) : `renamed ${r.name} → ${r.title}`);
    return;
  }
  const json = flags.json === true;
  const body = (pos.join(" ") || readStdin()).trim();
  if (!body) stashDie(`${PROG} stash: no torch body (pass text or pipe via stdin)`, json);
  if (flags.yes !== true) {
    stashDie([
      "refusing to stash: a torch is inline copy/paste TEXT, not a disk write.",
      'stash fires ONLY when the user\'s message contains the word "stash".',
      `if it did, re-run with --yes; otherwise emit the torch inline (${PROG}:prepare never stashes).`,
    ].join("\n"), json);
  }
  const f = torchFit(body, fitCap(flags, json));
  if (f.over) stashDie(fitOverError(`${PROG} stash`, f), json);
  const title = (typeof flags.title === "string" ? flags.title : "") || deriveTitle(body);
  const name = slugify(flags.name || title);
  const abs = writeStash(CWD, { name, title, body, run: stringFlag(flags.run), kind: stringFlag(flags.kind) });
  const savedName = basename(abs, ".md");
  if (json) { console.log(JSON.stringify({ ok: true, path: abs, name: savedName, title })); return; }
  console.log(`stashed: ${abs}  [${title}]  — ${PROG} resume ${savedName}  (rename: ${PROG} stash rename ${savedName} "<title>")`);
}

function cmdStashImportLegacy(json) {
  const result = importLegacyStashes(CWD);
  if (json) { console.log(JSON.stringify({ ok: true, ...result })); return; }
  for (const r of result.copied) console.log(`copied   ${r.name}  ${r.from} → ${r.to}`);
  for (const r of result.skipped) console.log(`skipped  ${r.name}  identical copy already saved`);
  for (const r of result.clashes) console.log(`CLASH    ${r.name}  differs from ${r.to}; not overwritten`);
  console.log(`imported ${result.copied.length}, skipped ${result.skipped.length}, clashes ${result.clashes.length}`);
  const { retired } = result;
  for (const r of retired.copied) console.log(`retired copied   ${r.name}  ${r.from} → ${r.to}`);
  for (const r of retired.skipped) console.log(`retired skipped  ${r.name}  identical copy already saved`);
  for (const r of retired.clashes) console.log(`retired CLASH    ${r.name}  differs from ${r.to}; not overwritten`);
  console.log(`retired imported ${retired.copied.length}, skipped ${retired.skipped.length}, clashes ${retired.clashes.length}`);
}

function cmdConfig(flags, pos) {
  if (flags.json !== true || pos[0] !== "prepare") { console.error(USAGE.config); process.exit(1); }
  console.log(JSON.stringify(prepareConfig(CWD)));
}

const HELP = `${PROG} — torches and stashes\n\n${COMMANDS.filter((c) => c.name !== "torch").map((c) => c.usage).join("\n")}`;

const HANDLERS = {
  resume: cmdResume,
  fit: cmdFit,
  draft: cmdDraft,
  pend: cmdPend,
  torch: cmdTorch,
  stash: cmdStash,
  config: cmdConfig,
};

const MODE_FLAGS = ["--pend", "--draft"];

// `torch --pend …` and `torch --draft …` are the flag forms of `pend` and `draft`, matching what `engram torch` accepted.
function flagModeArgv(argv) {
  if (!argv[0]?.startsWith("--")) return argv;
  const mode = MODE_FLAGS.find((flag) => argv.includes(flag));
  return mode ? [mode.slice(2), ...argv.filter((a) => !MODE_FLAGS.includes(a))] : argv;
}

export function main(argv) {
  const [cmd, ...rest] = flagModeArgv(argv);
  const { flags, pos } = parseArgs(rest);

  if (USAGE[cmd] && (flags.help === true || rest.includes("-h"))) {
    console.log(USAGE[cmd]);
    return;
  }
  const flagErr = unknownFlagError(cmd, flags);
  if (flagErr) { console.error(flagErr); process.exit(1); }

  if (Object.hasOwn(HANDLERS, cmd)) return HANDLERS[cmd](flags, pos);
  switch (cmd) {
    case undefined: case "help": case "--help": case "-h": return console.log(HELP);
    default: console.error(`unknown command: ${cmd}\n`); console.log(HELP); process.exit(1);
  }
}

main(process.argv.slice(2));

// The no-write invariant, asserted two ways: by source (no write call takes a
// rules path) and by observation (running every command leaves rules/ byte
// identical). Design verification 2 and 3.
//
// `chmod -w rules/` is deliberately NOT used as a control here: on macOS/APFS it
// permits writeFileSync/appendFileSync/`>` to files that already exist and
// blocks only create/unlink/rename, and the process can chmod its own restraint
// away. It would pass while the invariant was broken.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BIN = join(ROOT, "bin", "lane");

const WRITE_CALLS = /\b(writeFileSync|appendFileSync|createWriteStream|openSync|renameSync|unlinkSync|rmSync|mkdirSync|chmodSync|copyFileSync|writeFile|appendFile|cpSync|truncateSync)\b/;

// (file, expected write target) — the complete set of write call sites lane is
// allowed to have. A new write anywhere fails this test until it is listed.
const ALLOWED_WRITES = [
  { file: "lib/rules.mjs", fn: "writeStyle", target: "stylePath()" },
];

function sourceFiles() {
  const out = [];
  for (const dir of ["lib", "hooks", "loader"]) {
    let entries = [];
    try { entries = readdirSync(join(ROOT, dir)); } catch { continue; }
    for (const f of entries) if (f.endsWith(".mjs")) out.push(join(dir, f));
  }
  return out;
}

test("every write call site is on the allowlist", () => {
  const found = [];
  for (const rel of sourceFiles()) {
    const lines = readFileSync(join(ROOT, rel), "utf8").split("\n");
    lines.forEach((line, i) => {
      if (line.trim().startsWith("//")) return;
      if (line.includes("import")) return;
      if (WRITE_CALLS.test(line)) found.push({ rel, line: i + 1, text: line.trim() });
    });
  }
  for (const hit of found) {
    const ok = ALLOWED_WRITES.some((a) => a.file === hit.rel);
    assert.ok(ok, `unlisted write call in ${hit.rel}:${hit.line} — ${hit.text}\nAdd it to ALLOWED_WRITES only if it provably cannot target rules/.`);
  }
  assert.equal(found.length, ALLOWED_WRITES.length,
    `expected exactly ${ALLOWED_WRITES.length} write call site(s), found ${found.length}:\n`
    + found.map((f) => `  ${f.rel}:${f.line} ${f.text}`).join("\n"));
});

test("no write call site receives a rules path", () => {
  for (const rel of sourceFiles()) {
    const src = readFileSync(join(ROOT, rel), "utf8");
    src.split("\n").forEach((line, i) => {
      if (line.trim().startsWith("//")) return;
      if (!WRITE_CALLS.test(line)) return;
      assert.ok(!/rulesDir|RULES_DIR|\brules\b\s*\)/.test(line),
        `${rel}:${i + 1} passes a rules path to a write call — ${line.trim()}`);
    });
  }
});

test("the rules path is only ever read", () => {
  const src = readFileSync(join(ROOT, "lib", "rules.mjs"), "utf8");
  // rulesDir() feeds loadRules(); loadRules must only read.
  const load = src.slice(src.indexOf("export function loadRules"));
  const body = load.slice(0, load.indexOf("\n}\n") + 3);
  assert.ok(!WRITE_CALLS.test(body), "loadRules contains a write call");
  assert.match(body, /readFileSync|readdirSync|existsSync/, "loadRules should read");
});

test("no authorship command in the CLI surface", () => {
  const src = readFileSync(join(ROOT, "lib", "cli.mjs"), "utf8");
  // engram's CLI — the designated reuse source — ships a candidate inbox
  // (--inbox → PENDING with proposed_at, review --accept → writeRecord).
  // None of it may come across. Prose about editing a file to retire a rule is
  // fine and wanted; a dispatchable retire/revive is the thing being excluded.
  for (const tok of ["--inbox", "PENDING", "proposed_at", "--accept", "candidate"]) {
    assert.ok(!src.includes(tok), `CLI mentions \`${tok}\` — the candidate-inbox pattern must not come across from engram`);
  }
  const dispatch = src.slice(src.indexOf("switch (cmd)"));
  for (const verb of ["retire", "revive", "add", "edit", "review", "audit"]) {
    assert.ok(!new RegExp(`case "${verb}"`).test(dispatch), `dispatch has a \`${verb}\` command — lane must not author, propose, or retire a rule in code`);
  }
  const cmdFlags = src.slice(src.indexOf("const CMD_FLAGS"), src.indexOf("const USAGE"));
  for (const verb of ["retire", "revive", "add", "audit"]) {
    assert.ok(!cmdFlags.includes(`${verb}:`), `CMD_FLAGS declares \`${verb}\``);
  }
});

test("no sweeping git writes", () => {
  for (const rel of sourceFiles()) {
    const src = readFileSync(join(ROOT, rel), "utf8");
    for (const tok of ["add -A", "add .", "commit -a", "checkout --"]) {
      assert.ok(!src.includes(tok), `${rel} contains \`${tok}\` — could sweep rules/ into an unrelated commit`);
    }
  }
});

function hashTree(dir) {
  const out = {};
  for (const f of readdirSync(dir).sort()) {
    const p = join(dir, f);
    const st = statSync(p);
    out[f] = `${st.mode.toString(8)}:${st.size}:${createHash("sha256").update(readFileSync(p)).digest("hex")}`;
  }
  return out;
}

test("running every command leaves rules/ byte identical", () => {
  const dir = join(ROOT, "rules");
  const before = hashTree(dir);
  const styleDir = mkdtempSync(join(tmpdir(), "lane-styles-"));
  const env = { ...process.env, LANE_STYLE_DIR: styleDir };
  delete env.LANE_RULES_DIR;
  for (const args of [["build", "--reader", "ada"], ["build", "--check", "--reader", "ada"], ["build"], ["build", "--check"], ["rules"], ["rules", "--status", "pending"], ["status"], ["help"], ["bogus"]]) {
    try { execFileSync(BIN, args, { encoding: "utf8", stdio: "pipe", env }); } catch { /* non-zero exit is fine; a write is not */ }
  }
  rmSync(styleDir, { recursive: true, force: true });
  assert.deepEqual(hashTree(dir), before, "a lane command changed rules/");
});

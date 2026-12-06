// engram team projections — scrubber, person matching, and import guard. Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { scrub, scrubTree } from "../lib/scrub.mjs";

const LIB = resolve(dirname(fileURLToPath(import.meta.url)), "..", "lib");

const sample = (text, expected, why) => assert.equal(scrub(text), expected, why);

test("scrub: provider tokens", () => {
  assert.doesNotMatch(scrub("pat glpat-AbCdEfGhIjKlMnOpQrStUv end"), /glpat/);
  assert.doesNotMatch(scrub("gldt-AbCdEfGhIjKlMnOpQrStUv"), /gldt/);
  assert.doesNotMatch(scrub("ghp_abcdefghijklmnopqrstuvwxyz0123456789"), /ghp_/);
  assert.doesNotMatch(scrub("github_pat_11ABCDEFG0abcdefghijkl_mnopqrstuvwxyz"), /github_pat/);
  assert.doesNotMatch(scrub("xoxb-123456789012-abcdefghijkl"), /xoxb/);
  assert.doesNotMatch(scrub("https://hooks.slack.com/services/T000/B000/XXXXXXXX"), /hooks\.slack/);
  assert.doesNotMatch(scrub("AKIAIOSFODNN7EXAMPLE"), /AKIA/);
  assert.doesNotMatch(scrub("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r"), /eyJ/);
  assert.doesNotMatch(scrub("sk-ant-abcdefghijklmnopqrstuvwxyz"), /sk-ant/);
});

test("scrub: bearer and basic headers", () => {
  sample("Authorization: Bearer abcdef1234567890", "Authorization: Bearer [redacted]");
  sample("curl -H 'Authorization: Basic dXNlcjpwYXNzd29yZA=='", "curl -H 'Authorization: Basic [redacted]'");
});

test("scrub: PEM key blocks, terminated or cut off", () => {
  const key = "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\nabc\n-----END RSA PRIVATE KEY-----";
  sample(`before\n${key}\nafter`, "before\n[redacted key]\nafter");
  assert.equal(scrub("x -----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXk"), "x [redacted key]");
});

test("scrub: password / token / secret assignments", () => {
  sample("password=hunter2", "password=[redacted]");
  sample("DB_PASSWORD='s3cret value'", "DB_PASSWORD=[redacted]");
  sample("curl 'https://x/y?access_token=abc123&page=2'", "curl 'https://x/y?access_token=[redacted]&page=2'");
  sample("export CLIENT_SECRET=abc", "export CLIENT_SECRET=[redacted]");
  sample('{"api_key": "abc123", "n": 1}', '{"api_key": "[redacted]", "n": 1}');
  sample("token: abcdef", "token: [redacted]");
  assert.doesNotMatch(scrub("aws_secret_access_key = wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"), /wJalr/);
  sample("postgres://user:pa55@db.internal/x", "postgres://[redacted]@db.internal/x");
});

test("scrub: emails and home paths", () => {
  sample("ask jane.doe+qa@corp.example now", "ask [email] now");
  sample("/Users/jane/app/repo/a.js", "~/app/repo/a.js");
  sample("in /home/ci/work and /Users/jane", "in ~/work and ~");
});

test("scrub: run dirs, session logs, tmp paths, uuids, jsonl", () => {
  sample("see ~/.claude/chain/app/20261104-211703/gen-1.torch.md", "see [run dir]/gen-1.torch.md");
  sample("/Users/jane/.claude/chain/app/20261104-211703", "[run dir]");
  assert.doesNotMatch(scrub("~/.claude/projects/-Users-jane-app/1f2e3d4c-aaaa-bbbb-cccc-1234567890ab.jsonl"), /jsonl|1f2e3d4c/);
  sample("wrote /private/tmp/claude-502/x/out.txt ok", "wrote [tmp path] ok");
  sample("session 1f2e3d4c-aaaa-bbbb-cccc-1234567890ab", "session [id]");
  sample("tail gen-3.jsonl", "tail gen-3.log");
});

test("scrub: leaves ordinary text, URLs and commit hashes alone", () => {
  const text = "Reviewed https://gitlab.example/a/b/-/merge_requests/12 at 0d20239a687aa5970e88; verdict qa. See ~/app/x.";
  assert.equal(scrub(text), text);
});

test("scrubTree: scrubs every string leaf and builds new objects", () => {
  const src = { a: "password=x1", b: ["/Users/jane/x", { c: "mail a@b.co" }], n: 3, t: true, z: null };
  const out = scrubTree(src);
  assert.deepEqual(out, { a: "password=[redacted]", b: ["~/x", { c: "mail [email]" }], n: 3, t: true, z: null });
  assert.notEqual(out, src);
  assert.equal(src.a, "password=x1");
});

function loadPeople() {
  const sandbox = { URLSearchParams };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(readFileSync(join(LIB, "shared", "people.js"), "utf8"), sandbox);
  return sandbox.EngramPeople;
}

const plain = (v) => JSON.parse(JSON.stringify(v));
const card = (people, mrs = []) => ({ key: "PROJ-1", people, mrs });
const assignee = (name, slug) => ({ role: "Assignee", name, slug });
const author = (name, slug, username) => ({ role: "Author", name, slug, username });

test("people: owners are MR authors, falling back to the assignee", () => {
  const P = loadPeople();
  const withMr = card([assignee("Alice A", "alice-a")], [{ people: [author("Carol C", "carol-c", "ccoder")] }]);
  assert.deepEqual(plain(P.ownersOf(withMr)).map((p) => p.slug), ["carol-c"]);
  const noMr = card([assignee("Alice A", "alice-a")]);
  assert.deepEqual(plain(P.ownersOf(noMr)).map((p) => p.slug), ["alice-a"]);
});

test("people: a person matches on either the author or the assignee", () => {
  const P = loadPeople();
  const c = card([assignee("Alice A", "alice-a")], [{ people: [author("Carol C", "carol-c", "ccoder")] }]);
  assert.ok(P.matches(c, "alice-a"));
  assert.ok(P.matches(c, "carol-c"));
  assert.ok(P.matches(c, "CCoder"), "gitlab username, any case");
  assert.ok(!P.matches(c, "bob-b"));
  assert.ok(!P.matches(c, ""));
});

test("people: reporter and other roles never count", () => {
  const P = loadPeople();
  const c = card([{ role: "Reporter", name: "Rita R", slug: "rita-r" }]);
  assert.ok(!P.matches(c, "rita-r"));
  assert.ok(P.ownerUnknown(c));
});

test("people: a missing slug falls back to the slugified name; absent people is owner unknown", () => {
  const P = loadPeople();
  assert.ok(P.matches(card([{ role: "Assignee", name: "Dana De-Luca" }]), "dana-de-luca"));
  assert.ok(P.ownerUnknown({ key: "x" }));
  assert.ok(P.ownerUnknown(card([])));
  assert.ok(!P.ownerUnknown({ key: "x", children: [{ people: [author("C C", "c-c")] }] }), "raw provider shape works too");
});

test("people: collect counts cards per person once", () => {
  const P = loadPeople();
  const a = card([assignee("Alice A", "alice-a")], [{ people: [author("Alice A", "alice-a")] }]);
  const b = card([assignee("Alice A", "alice-a")]);
  const c = card([assignee("Bob B", "bob-b")]);
  assert.deepEqual(plain(P.collect([a, b, c])).map((p) => [p.slug, p.count]), [["alice-a", 2], ["bob-b", 1]]);
});

test("people: who resolves link first, then saved pref, then nobody; usernames map to slugs", () => {
  const P = loadPeople();
  const people = P.collect([card([assignee("Alice A", "alice-a")], [{ people: [author("Carol C", "carol-c", "ccoder")] }])]);
  assert.deepEqual({ ...P.resolveWho("#who=alice-a", "carol-c", people) }, { who: "alice-a", fromLink: true });
  assert.deepEqual({ ...P.resolveWho("", "carol-c", people) }, { who: "carol-c", fromLink: false });
  assert.deepEqual({ ...P.resolveWho("", "", people) }, { who: "", fromLink: false });
  assert.equal(P.resolveWho("who=CCoder", "", people).who, "carol-c");
});

const BANNED = [
  "stopRun", "clearRun", "detachDriver", "answerBlocked", "sendToSession", "newRun", "admitRecord", "refineRecord", "pruneRecord",
  "popStash", "setDismissed", "acceptPending", "rejectPending", "renameStash", "writeStash", "queuePending", "fillStarter",
  "readJsonBody", "execFile", "execFileSync", "execSync", "exec", "spawn", "spawnSync", "fork",
  "writeFileSync", "appendFileSync", "rmSync", "mkdirSync", "unlinkSync", "renameSync", "copyFileSync", "createWriteStream", "writeFile",
  "child_process", "readBody",
];
const OWN_FILES = new Set(["project.mjs", "scrub.mjs", "transcript.mjs"]);
const isOwn = (f) => OWN_FILES.has(f);
const READ_ONLY_NAMES = [
  "readRun", "newestTorch", "blockedQuestion", "questionHash", "runSummary", "withRunScopeAsync", "runDirsIn", "readDriverEvents", "execCwd",
  "generationIndexes", "torchPath", "torchFileName", "logPath", "handNotesPath",
];
const CHAIN_API_MODULE = "chain-forward.mjs";
const SIDE_EFFECT_IMPORTS = new Set(["shared/vocabulary.js"]);

function importsOf(source) {
  return [...source.matchAll(/\b(?:import|export)\s*(?:([\w*{}\s,]+?)\s*from\s*)?["']([^"']+)["']/g)].map((m) => ({ clause: (m[1] || "").trim(), from: m[2] }));
}

test("guard: re-exports are read as imports", () => {
  assert.deepEqual(importsOf('export { writeRun } from "./chain-core.mjs";'), [{ clause: "{ writeRun }", from: "./chain-core.mjs" }]);
  assert.deepEqual(importsOf('export * from "./store.mjs";'), [{ clause: "*", from: "./store.mjs" }]);
  assert.deepEqual(importsOf('export * as store from "./store.mjs";'), [{ clause: "* as store", from: "./store.mjs" }]);
  assert.deepEqual(importsOf('export {\n  readRun,\n  writeRun as w,\n} from "./chain-core.mjs";'), [{ clause: "{\n  readRun,\n  writeRun as w,\n}", from: "./chain-core.mjs" }]);
  assert.deepEqual(importsOf('export const a = "x"; export default "y";'), []);
});

test("guard: public modules import no mutating function and use no banned name", () => {
  const files = readdirSync(LIB).filter(isOwn);
  assert.deepEqual(files.sort(), [...OWN_FILES].sort());
  for (const f of files) {
    const source = readFileSync(join(LIB, f), "utf8");
    for (const name of BANNED) assert.doesNotMatch(source, new RegExp(`\\b${name}\\b`), `${f} mentions ${name}`);
    assert.doesNotMatch(source, /\bimport\s*\(/, `${f} uses a dynamic import`);
    assert.doesNotMatch(source, /\.on\(\s*["']data["']/, `${f} reads a request body`);
    for (const { clause, from } of importsOf(source)) {
      if (!from.startsWith(".")) continue;
      const base = from.replace(/^\.\//, "");
      if (isOwn(base)) continue;
      if (!clause && SIDE_EFFECT_IMPORTS.has(base)) continue;
      assert.equal(base, CHAIN_API_MODULE, `${f} imports ${from}, which is not a read-only dependency`);
      assert.equal(clause, "{ importChainApi }", `${f} must import only importChainApi from ${from}`);
    }
    const declarations = [...source.matchAll(/\bconst\s*\{([^}]*)\}\s*=\s*await importChainApi\(\)/g)];
    assert.equal(source.match(/\bimportChainApi\b/g)?.length ?? 0, declarations.length ? declarations.length + 1 : 0, `${f} uses importChainApi outside one destructured await`);
    for (const [, clause] of declarations) {
      const names = clause.split(",").map((n) => n.trim().split(/\s*:\s*/)[0]).filter(Boolean);
      for (const n of names) assert.ok(READ_ONLY_NAMES.includes(n), `${f} takes ${n} from the chain API`);
    }
  }
});

test("guard: the read-only dependency allowlist holds no banned name", () => {
  for (const n of READ_ONLY_NAMES) assert.ok(!BANNED.includes(n), n);
});

test("guard: the shared scripts that project.mjs loads contain no banned name, import, require or request verb", () => {
  const source = readFileSync(join(LIB, "shared", "vocabulary.js"), "utf8");
  for (const name of BANNED) assert.doesNotMatch(source, new RegExp(`(?<!\\.)\\b${name}\\b`), `vocabulary.js mentions ${name}`);
  assert.doesNotMatch(source, /\bimport\b|\brequire\s*\(|\bfetch\s*\(/, "vocabulary.js loads code or makes requests");
  assert.doesNotMatch(source, /method\s*:\s*["'](?:POST|PUT|DELETE|PATCH)/i);
  assert.doesNotMatch(source, /\bXMLHttpRequest\b|\bsendBeacon\b|\binnerHTML\b|\beval\(|new Function/);
});

test("guard: the shared people script contains no request-making verbs beyond GET", () => {
  for (const f of [join("shared", "people.js")]) {
    const source = readFileSync(join(LIB, f), "utf8");
    assert.doesNotMatch(source, /method\s*:\s*["'](?:POST|PUT|DELETE|PATCH)/i, f);
    assert.doesNotMatch(source, /\bXMLHttpRequest\b|\bsendBeacon\b|\binnerHTML\b|\beval\(|new Function/, f);
  }
});

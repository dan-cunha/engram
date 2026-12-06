// chain-stop hook: decisions against fake transcripts. Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync, symlinkSync, openSync, writeSync, closeSync, ftruncateSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { decide } from "../hooks/chain-stop.mjs";
import { lastContextTokens } from "../lib/context-tokens.mjs";

const HOOK = resolve(dirname(fileURLToPath(import.meta.url)), "..", "hooks", "chain-stop.mjs");

const assistant = (usage, extra = {}) => JSON.stringify({
  type: "assistant", message: { model: "claude-fable-5", usage, content: [] }, ...extra,
});
const usage = (input, read = 0, create = 0) => ({ input_tokens: input, cache_read_input_tokens: read, cache_creation_input_tokens: create });

function fixture(records) {
  const dir = mkdtempSync(join(tmpdir(), "engram-chain-stop-"));
  const transcript = join(dir, "t.jsonl");
  writeFileSync(transcript, records.join("\n") + "\n");
  return { dir, transcript, input: { transcript_path: transcript, session_id: "sess-123" } };
}

test("context is the newest assistant usage summed over input and both cache counters", () => {
  assert.equal(lastContextTokens([assistant(usage(10, 20, 30)), assistant(usage(1, 2, 3))].join("\n")), 6);
});

test("sidechain, synthetic, and zero-usage records are skipped", () => {
  const records = [
    assistant(usage(5, 90_000, 5_000)),
    assistant(usage(1, 1, 1), { isSidechain: true }),
    JSON.stringify({ type: "assistant", message: { model: "<synthetic>", usage: usage(7, 7, 7) } }),
    assistant(usage(0, 0, 0)),
    JSON.stringify({ type: "user", message: { usage: usage(9, 9, 9) } }),
  ];
  assert.equal(lastContextTokens(records.join("\n")), 95_005);
});

test("no usable record reads as null", () => {
  assert.equal(lastContextTokens(assistant(usage(0, 0, 0))), null);
  assert.equal(lastContextTokens("not json\n{}"), null);
});

test("a transcript too big to read whole is read by its tail", () => {
  const dir = mkdtempSync(join(tmpdir(), "engram-chain-stop-huge-"));
  const transcript = join(dir, "t.jsonl");
  const hugeBytes = 600 * 1024 * 1024;
  const fd = openSync(transcript, "w");
  ftruncateSync(fd, hugeBytes);
  writeSync(fd, "\n" + assistant(usage(1000, 50_000, 0)) + "\n", hugeBytes - 300);
  closeSync(fd);
  const verdict = decide({ runDir: dir, generation: "1", cut: 30_000, input: { transcript_path: transcript, session_id: "s" } });
  assert.equal(verdict.decision, "block");
  rmSync(dir, { recursive: true, force: true });
});

test("below the cut allows the stop", () => {
  const f = fixture([assistant(usage(1000, 20_000, 0))]);
  assert.equal(decide({ runDir: f.dir, generation: "1", cut: 30_000, input: f.input }), null);
  rmSync(f.dir, { recursive: true, force: true });
});

test("at or past the cut blocks with the torch path, session id, and k-rounded numbers", () => {
  const f = fixture([assistant(usage(2000, 30_000, 1000))]);
  const verdict = decide({ runDir: f.dir, generation: "4", cut: 30_000, input: f.input });
  assert.equal(verdict.decision, "block");
  assert.equal(
    verdict.reason,
    `chain: context 33k ≥ cut 30k. Run torch:prepare (normal mode; \`torch draft --session sess-123\`), then Write the torch to ${join(f.dir, "gen-4.torch.md")}. Nothing else this turn.`,
  );
  rmSync(f.dir, { recursive: true, force: true });
});

test("a trailing synthetic record does not hide a context past the cut", () => {
  const f = fixture([
    assistant(usage(10, 120_000, 0)),
    JSON.stringify({ type: "assistant", message: { model: "<synthetic>", usage: usage(0, 0, 0) } }),
  ]);
  assert.equal(decide({ runDir: f.dir, generation: "1", cut: 110_000, input: f.input }).decision, "block");
  rmSync(f.dir, { recursive: true, force: true });
});

test("an existing torch allows the stop even past the cut", () => {
  const f = fixture([assistant(usage(10, 200_000, 0))]);
  writeFileSync(join(f.dir, "gen-2.torch.md"), "# done\n");
  assert.equal(decide({ runDir: f.dir, generation: "2", cut: 110_000, input: f.input }), null);
  rmSync(f.dir, { recursive: true, force: true });
});

function runHook(args, stdin) {
  return spawnSync("node", [HOOK, ...args], { input: stdin, encoding: "utf8" });
}

test("the hook process blocks on stdout JSON and exits 0", () => {
  const f = fixture([assistant(usage(10, 50_000, 0))]);
  const r = runHook([f.dir, "1", "30000"], JSON.stringify(f.input));
  assert.equal(r.status, 0);
  assert.equal(JSON.parse(r.stdout).decision, "block");
  rmSync(f.dir, { recursive: true, force: true });
});

test("the hook process still blocks when invoked through a symlink", () => {
  const f = fixture([assistant(usage(10, 50_000, 0))]);
  try {
    const link = join(f.dir, "chain-stop-link.mjs");
    symlinkSync(HOOK, link);
    const r = spawnSync("node", [link, f.dir, "1", "30000"], { input: JSON.stringify(f.input), encoding: "utf8" });
    assert.equal(r.status, 0);
    assert.equal(JSON.parse(r.stdout).decision, "block");
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("the hook never throws: garbage stdin, missing transcript, bad argv all exit 0 silently", () => {
  const cases = [
    [["/nonexistent", "1", "100"], "not json at all"],
    [["/nonexistent", "1", "100"], ""],
    [["/nonexistent", "1", "100"], JSON.stringify({ transcript_path: "/nonexistent/t.jsonl", session_id: "s" })],
    [[], JSON.stringify({ transcript_path: 5 })],
    [["x", "y", "z"], "null"],
  ];
  for (const [args, stdin] of cases) {
    const r = runHook(args, stdin);
    assert.equal(r.status, 0, `argv ${args} stdin ${stdin}: ${r.stderr}`);
    assert.equal(r.stdout, "");
  }
});

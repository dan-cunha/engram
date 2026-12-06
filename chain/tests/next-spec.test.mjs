import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { isNextLine, isTorchNextLine, findNext, lastNextLine, nextBody, parseNext } from "../lib/next-parser.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SPEC = readFileSync(join(HERE, "..", "..", "torch", "SPEC.md"), "utf8");

function nextLineSection() {
  const start = SPEC.indexOf("\n## Next line\n");
  assert.notEqual(start, -1, "torch/SPEC.md has no '## Next line' section");
  const rest = SPEC.slice(start + 1);
  const end = rest.slice(3).search(/\n## /);
  return end === -1 ? rest : rest.slice(0, end + 3);
}

const EXAMPLE = /^- `(.+)` → `(.*?)`( \(asks\))?(?: \(parked: (.+)\))?$/;

function specExamples() {
  return nextLineSection().split("\n").map((line) => EXAMPLE.exec(line)).filter(Boolean).map(([, message, action, asks, parked]) => ({
    message: message.replaceAll("\\n", "\n"),
    action,
    asks: Boolean(asks),
    parked: parked ? [...parked.matchAll(/`([^`]+)`/g)].map((m) => m[1]) : [],
  }));
}

test("the spec's Next line section carries one example per form and the cases that are not Next lines", () => {
  const examples = specExamples();
  assert.ok(examples.length >= 26, `only ${examples.length} examples found`);
  assert.ok(examples.some((e) => e.action === "none"));
  assert.ok(examples.some((e) => e.asks));
  assert.ok(examples.some((e) => e.parked.length > 1));
});

test("every example in the spec's Next line section parses to the action and parked steps the spec gives", () => {
  for (const { message, action, asks, parked } of specExamples()) {
    const shown = JSON.stringify(message);
    const line = lastNextLine(message);
    assert.deepEqual(parseNext(message).stepsAbove, parked, shown);
    if (action === "none") {
      assert.equal(line, null, shown);
      assert.equal(findNext(message), null, shown);
      continue;
    }
    assert.notEqual(line, null, shown);
    assert.equal(nextBody(line), action, shown);
    assert.equal(findNext(message) === null, asks, shown);
    assert.equal(parseNext(message).line, line, shown);
  }
});

test("the spec's torch and plain forms are the ones the parser tags torch", () => {
  const lines = specExamples().filter((e) => e.action !== "none" && !e.asks && !e.message.includes("\n")).map((e) => e.message);
  const isTorchForm = (line) => line.includes("🔦") || line.includes("(torch)");
  assert.ok(lines.some(isTorchForm), "no torch form among the spec's examples");
  assert.ok(lines.some((line) => !isTorchForm(line)), "no plain form among the spec's examples");
  for (const line of lines) {
    assert.equal(isNextLine(line), true, line);
    assert.equal(isTorchNextLine(line), isTorchForm(line), line);
    assert.equal(findNext(line)?.torch, isTorchForm(line), line);
  }
});

test("the spec's 🔦 form takes any text without a colon, and the two-star limit stays on the other forms", () => {
  assert.match(nextLineSection(), /`🔦`, any text without a colon or a line break, `:`/);
  assert.equal(isTorchNextLine("Next 🔦 ***x***: go"), true);
  assert.equal(isTorchNextLine("Next 🔦 a: b: c"), true);
  assert.equal(nextBody("Next 🔦 a: b: c"), "b: c");
  assert.equal(isNextLine("Next (torch)***: go"), false);
  assert.equal(isNextLine("Next***: go"), false);
});

test("the spec's walk over parked steps skips blanks and list prefixes and stops at the first other line", () => {
  assert.match(nextLineSection(), /a leading list prefix \(optional indentation, then `-` or `\*`, then one or more whitespace characters\)/);
  const steps = parseNext("Next: a\n\n- Next: b\n* Next: c\nsome text\n- Next: d\nNext: e").stepsAbove;
  assert.deepEqual(steps, ["Next: d"]);
  assert.deepEqual(parseNext("some text\n\n- Next: b\n* Next: c\nNext: e").stepsAbove, ["Next: b", "Next: c"]);
});

test("the spec's list prefix: indentation, then - or *, then whitespace; a star pair or no space is not a prefix", () => {
  assert.deepEqual(parseNext("  - Next: b\n\t*  Next: c\nNext: e").stepsAbove, ["Next: b", "Next: c"]);
  assert.deepEqual(parseNext("**Next:** b\nNext: e").stepsAbove, ["**Next:** b"]);
  assert.deepEqual(parseNext("-Next: b\nNext: e").stepsAbove, []);
});

test("the spec's walk passes over a fenced block between two Next lines", () => {
  assert.match(nextLineSection(), /a fenced block between two Next lines is passed over and does not stop it/);
  assert.deepEqual(parseNext("Next: a\n```\nsome text\n```\nNext: b").stepsAbove, ["Next: a"]);
  assert.deepEqual(parseNext("Next: a\n~~~\nNext: x\n~~~\n\nNext: b").stepsAbove, ["Next: a"]);
});

test("the spec's fence rule: one flag, flipped by three backticks or three tildes, an unclosed fence hides the rest", () => {
  const section = nextLineSection();
  assert.match(section, /three backticks or three tildes flips a single in-fence flag, and either marker flips it/);
  assert.match(section, /`~~~` closes a fence opened by three backticks, and the reverse/);
  assert.equal(lastNextLine("```\nNext: a\n```"), null);
  assert.equal(lastNextLine("   ~~~\nNext: a\n~~~"), null);
  assert.equal(lastNextLine("```\nNext: a\n~~~"), null);
  assert.equal(lastNextLine("~~~\nNext: a\n```"), null);
  assert.equal(lastNextLine("```\nNext: a\n~~~\nNext: b"), "Next: b");
  assert.equal(lastNextLine("~~~\nNext: a\n```\nNext: b"), "Next: b");
  assert.equal(lastNextLine("Next: a\n```\nNext: b"), "Next: a");
  assert.equal(lastNextLine(undefined), null);
});

test("the spec's torch paragraph names the goal and stash switches and says only a message's Next line loses its label", () => {
  const section = nextLineSection();
  assert.match(section, /`torch:torch` first removes the words `goal` and `stash` from its arguments/);
  assert.match(section, /Any text left over is the Next, taken verbatim/);
  assert.match(section, /only that line has its label dropped/);
});

test("the spec's question rule: the Next line or any non-empty line below it ending in ? makes it a question", () => {
  assert.equal(findNext("Next: a?*"), null);
  assert.equal(findNext("Next: a\n\nok?  "), null);
  assert.equal(lastNextLine("Next: a?"), "Next: a?");
  assert.deepEqual(findNext("Next: a\n\nfine."), { text: "Next: a", torch: false });
});

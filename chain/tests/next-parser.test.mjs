import { test } from "node:test";
import assert from "node:assert/strict";
import * as parser from "../lib/next-parser.mjs";
import * as hook from "../hooks/next-autofire.mjs";
import * as torch from "../lib/chain-torch.mjs";

test("both callers use the shared parser, not copies of it", () => {
  assert.equal(hook.findNext, parser.findNext);
  assert.equal(hook.parkedStepsAbove, parser.parkedStepsAbove);
  assert.equal(torch.nextAction, parser.nextAction);
});

test("nextBody drops the Next label, its marker and the bold stars around the colon", () => {
  assert.equal(parser.nextBody("Next: run it"), "run it");
  assert.equal(parser.nextBody("**Next:** run it"), "run it");
  assert.equal(parser.nextBody("**Next 🔦 (new session):** run it"), "run it");
  assert.equal(parser.nextBody("Next (torch):  * run it  "), "run it");
});

test("isNextLine and isTorchNextLine tell plain, torch and non-Next lines apart", () => {
  assert.equal(parser.isNextLine("Next: a"), true);
  assert.equal(parser.isTorchNextLine("Next: a"), false);
  assert.equal(parser.isNextLine("Next 🔦 (new session): a"), true);
  assert.equal(parser.isTorchNextLine("Next 🔦 (new session): a"), true);
  assert.equal(parser.isNextLine("- Next: a"), false);
  assert.equal(parser.isNextLine("The Next: a"), false);
});

test("lastNextLine finds the Next line even when it asks a question", () => {
  assert.equal(parser.lastNextLine("Next: should I run it?"), "Next: should I run it?");
  assert.equal(parser.findNext("Next: should I run it?"), null);
  assert.equal(parser.lastNextLine("```\nNext: fenced\n```"), null);
  assert.equal(parser.lastNextLine(undefined), null);
});

test("findQueued reads a plain or bold Queued line outside fences and never reads it as a Next", () => {
  assert.equal(parser.findQueued("0 of 2 back.\n\n\u23f3 Queued: merge both."), "merge both.");
  assert.equal(parser.findQueued("**\u23f3 Queued:** merge both."), "merge both.");
  assert.equal(parser.findQueued("**\u23f3 Queued**: merge both."), "merge both.");
  assert.equal(parser.findQueued("```\n\u23f3 Queued: fenced\n```"), null);
  assert.equal(parser.findQueued("Queued: no hourglass"), null);
  assert.equal(parser.findQueued("0 of 2 back.\n\n\u23f3\uFE0F Queued: merge both."), "merge both.");
  assert.equal(parser.findQueued("- \u23f3 Queued: merge both."), "merge both.");
  assert.equal(parser.findQueued("* \u23f3 Queued: merge both."), "merge both.");
  assert.equal(parser.findQueued("> \u23f3 Queued: merge both."), "merge both.");
  assert.equal(parser.findQueued("\u23f3 Queued: merge both.\n\n"), "merge both.");
  assert.equal(parser.findQueued("\u23f3 Queued: merge both.\nThe agents are still running."), null);
  assert.equal(parser.findQueued(undefined), null);
  assert.equal(parser.isNextLine("\u23f3 Queued: merge both."), false);
  assert.equal(parser.findNext("\u23f3 Queued: merge both."), null);
  assert.equal(parser.lastNextLine("\u23f3 Queued: merge both."), null);
});

test("nextStart and normalizedNext read the torch's `## Next` section", () => {
  assert.equal(parser.nextStart("# g\n## Next\n\nline under\n## Where x"), "line under");
  assert.equal(parser.nextStart("# g\n## Where x"), "");
  assert.equal(parser.normalizedNext("# g\n## Next   do  it\nand\tthen\n## Where x"), "do it and then");
  assert.equal(parser.normalizedNext("# g\n## Where x"), null);
});

test("parseNext returns what findNext, lastNextLine and parkedStepsAbove return", () => {
  for (const message of ["- Next: a\nNext 🔦 (new session): b", "Next: should I?", "no next", undefined]) {
    assert.deepEqual(parser.parseNext(message), { next: parser.findNext(message), line: parser.lastNextLine(message), stepsAbove: parser.parkedStepsAbove(message) });
  }
});

// Characterization: one table of inputs run through both callers of the Next parsers, pinning what each returns today.
// The two never read the same text: the hook reads `Next:` lines of a chat message, chain-torch reads the `## Next` section of a torch file.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findNext, parkedStepsAbove, asksUserToCheck } from "../hooks/next-autofire.mjs";
import { nextAction, blockedState, closedReason, repeatedNext } from "../lib/chain-torch.mjs";
import { nextStart } from "../lib/next-parser.mjs";

const INPUTS = {
  plain: "Done.\n\nNext: run the migration tests.",
  torchEmoji: "Done.\n\nNext 🔦 (new session): run the migration tests.",
  torchParen: "Done.\n\nNext (torch): migrate the store.",
  boldPlain: "**Next:** run it",
  boldColonInside: "**Next**: run it",
  boldTorch: "**Next 🔦 label:** run it",
  indented: "  Next: a",
  listItem: "- Next: a",
  multiple: "Next: first\nbody\nNext: second\ntail",
  multipleMixed: "Next: parked one\nNext 🔦 (new session): last",
  stepsAbove: "- Next: one\n* Next: two\nNext: three",
  inFence: "Done.\n```\nNext: inside a fence\n```",
  fenceThenReal: "Next: real\n```\nNext: fenced\n```",
  trailingText: "Next: do it\nand then some prose\nmore prose",
  question: "Next: should I run it?",
  questionBelow: "Next: run it\nAnything else?",
  midLine: "The Next: step is nothing",
  nextly: "Nextly: no",
  none: "All done, nothing left.",
  empty: "",
  askCheckName: "Next: Sam check the logs",
  askCheckYou: "Done.\n\nNext: can you verify the screenshot",
  askCheckPlease: "**Next:** please test it on the device",
  notACheck: "Next: run the check script",
  tornSection: "# g\n\n## Next   do it\n## Where x",
  tornSectionBelow: "# g\n## Next\n\nline under\n## Where x",
  tornSectionThenHeading: "# g\n## Next\n## Where x",
  tornBlocked: "# g\n## Next   BLOCKED: which?\nAnswer: A\n## Where x",
  tornClosed: "# g\n## Next   CLOSED: never\n## Where x",
  tornClosedUnder: "# g\n## Next\nCLOSED: never\n## Where x",
  tornMultiLine: "# g\n## Next   do it\nand then\n### sub\nmore\n## Where x\n## Moved  none",
  tornInFence: "# g\n```\n## Next   fenced\n```",
  tornDeepHeading: "# g\n##   Next   spaced  \n## Moved none",
  tornNextNoun: "# g\n## Nextstep   no\n## Next   yes",
};

const EXPECTED = {
  plain: {"findNext":{"text":"Next: run the migration tests.","torch":false},"stepsAbove":[],"asksCheck":false,"nextAction":null,"blocked":null,"closed":null,"nextStart":"","repeated":null},
  torchEmoji: {"findNext":{"text":"Next 🔦 (new session): run the migration tests.","torch":true},"stepsAbove":[],"asksCheck":false,"nextAction":null,"blocked":null,"closed":null,"nextStart":"","repeated":null},
  torchParen: {"findNext":{"text":"Next (torch): migrate the store.","torch":true},"stepsAbove":[],"asksCheck":false,"nextAction":null,"blocked":null,"closed":null,"nextStart":"","repeated":null},
  boldPlain: {"findNext":{"text":"**Next:** run it","torch":false},"stepsAbove":[],"asksCheck":false,"nextAction":null,"blocked":null,"closed":null,"nextStart":"","repeated":null},
  boldColonInside: {"findNext":{"text":"**Next**: run it","torch":false},"stepsAbove":[],"asksCheck":false,"nextAction":null,"blocked":null,"closed":null,"nextStart":"","repeated":null},
  boldTorch: {"findNext":{"text":"**Next 🔦 label:** run it","torch":true},"stepsAbove":[],"asksCheck":false,"nextAction":null,"blocked":null,"closed":null,"nextStart":"","repeated":null},
  indented: {"findNext":{"text":"Next: a","torch":false},"stepsAbove":[],"asksCheck":false,"nextAction":null,"blocked":null,"closed":null,"nextStart":"","repeated":null},
  listItem: {"findNext":null,"stepsAbove":[],"asksCheck":false,"nextAction":null,"blocked":null,"closed":null,"nextStart":"","repeated":null},
  multiple: {"findNext":{"text":"Next: second","torch":false},"stepsAbove":[],"asksCheck":false,"nextAction":null,"blocked":null,"closed":null,"nextStart":"","repeated":null},
  multipleMixed: {"findNext":{"text":"Next 🔦 (new session): last","torch":true},"stepsAbove":["Next: parked one"],"asksCheck":false,"nextAction":null,"blocked":null,"closed":null,"nextStart":"","repeated":null},
  stepsAbove: {"findNext":{"text":"Next: three","torch":false},"stepsAbove":["Next: one","Next: two"],"asksCheck":false,"nextAction":null,"blocked":null,"closed":null,"nextStart":"","repeated":null},
  inFence: {"findNext":null,"stepsAbove":[],"asksCheck":false,"nextAction":null,"blocked":null,"closed":null,"nextStart":"","repeated":null},
  fenceThenReal: {"findNext":{"text":"Next: real","torch":false},"stepsAbove":[],"asksCheck":false,"nextAction":null,"blocked":null,"closed":null,"nextStart":"","repeated":null},
  trailingText: {"findNext":{"text":"Next: do it","torch":false},"stepsAbove":[],"asksCheck":false,"nextAction":null,"blocked":null,"closed":null,"nextStart":"","repeated":null},
  question: {"findNext":null,"stepsAbove":[],"asksCheck":false,"nextAction":null,"blocked":null,"closed":null,"nextStart":"","repeated":null},
  questionBelow: {"findNext":null,"stepsAbove":[],"asksCheck":false,"nextAction":null,"blocked":null,"closed":null,"nextStart":"","repeated":null},
  midLine: {"findNext":null,"stepsAbove":[],"asksCheck":false,"nextAction":null,"blocked":null,"closed":null,"nextStart":"","repeated":null},
  nextly: {"findNext":null,"stepsAbove":[],"asksCheck":false,"nextAction":null,"blocked":null,"closed":null,"nextStart":"","repeated":null},
  none: {"findNext":null,"stepsAbove":[],"asksCheck":false,"nextAction":null,"blocked":null,"closed":null,"nextStart":"","repeated":null},
  empty: {"findNext":null,"stepsAbove":[],"asksCheck":false,"nextAction":null,"blocked":null,"closed":null,"nextStart":"","repeated":null},
  askCheckName: {"findNext":{"text":"Next: Sam check the logs","torch":false},"stepsAbove":[],"asksCheck":true,"nextAction":null,"blocked":null,"closed":null,"nextStart":"","repeated":null},
  askCheckYou: {"findNext":{"text":"Next: can you verify the screenshot","torch":false},"stepsAbove":[],"asksCheck":true,"nextAction":null,"blocked":null,"closed":null,"nextStart":"","repeated":null},
  askCheckPlease: {"findNext":{"text":"**Next:** please test it on the device","torch":false},"stepsAbove":[],"asksCheck":true,"nextAction":null,"blocked":null,"closed":null,"nextStart":"","repeated":null},
  notACheck: {"findNext":{"text":"Next: run the check script","torch":false},"stepsAbove":[],"asksCheck":false,"nextAction":null,"blocked":null,"closed":null,"nextStart":"","repeated":null},
  tornSection: {"findNext":null,"stepsAbove":[],"asksCheck":false,"nextAction":{"line":2,"text":"do it"},"blocked":null,"closed":null,"nextStart":"do it","repeated":"do it"},
  tornSectionBelow: {"findNext":null,"stepsAbove":[],"asksCheck":false,"nextAction":{"line":3,"text":"line under"},"blocked":null,"closed":null,"nextStart":"line under","repeated":"line under"},
  tornSectionThenHeading: {"findNext":null,"stepsAbove":[],"asksCheck":false,"nextAction":null,"blocked":null,"closed":null,"nextStart":"## Where x","repeated":null},
  tornBlocked: {"findNext":null,"stepsAbove":[],"asksCheck":false,"nextAction":{"line":1,"text":"BLOCKED: which?"},"blocked":{"line":1,"answered":true},"closed":null,"nextStart":"BLOCKED: which?","repeated":"BLOCKED: which? Answer: A"},
  tornClosed: {"findNext":null,"stepsAbove":[],"asksCheck":false,"nextAction":{"line":1,"text":"CLOSED: never"},"blocked":null,"closed":"never","nextStart":"CLOSED: never","repeated":"CLOSED: never"},
  tornClosedUnder: {"findNext":null,"stepsAbove":[],"asksCheck":false,"nextAction":{"line":2,"text":"CLOSED: never"},"blocked":null,"closed":"never","nextStart":"CLOSED: never","repeated":"CLOSED: never"},
  tornMultiLine: {"findNext":null,"stepsAbove":[],"asksCheck":false,"nextAction":{"line":1,"text":"do it"},"blocked":null,"closed":null,"nextStart":"do it","repeated":"do it and then ### sub more"},
  tornInFence: {"findNext":null,"stepsAbove":[],"asksCheck":false,"nextAction":{"line":2,"text":"fenced"},"blocked":null,"closed":null,"nextStart":"fenced","repeated":"fenced ```"},
  tornDeepHeading: {"findNext":null,"stepsAbove":[],"asksCheck":false,"nextAction":{"line":1,"text":"spaced"},"blocked":null,"closed":null,"nextStart":"spaced","repeated":"spaced"},
  tornNextNoun: {"findNext":null,"stepsAbove":[],"asksCheck":false,"nextAction":{"line":2,"text":"yes"},"blocked":null,"closed":null,"nextStart":"yes","repeated":"yes"},
};

function resultsFor(input, runDir) {
  const withMoved = input + "\n## Moved   none";
  writeFileSync(join(runDir, "gen-1.torch.md"), withMoved + "\n");
  return {
    findNext: findNext(input),
    stepsAbove: parkedStepsAbove(input),
    asksCheck: asksUserToCheck(input, { user_name: "Sam" }),
    nextAction: nextAction(input),
    blocked: blockedState(input),
    closed: closedReason(input),
    nextStart: nextStart(input),
    repeated: repeatedNext(runDir, 2, withMoved)?.next ?? null,
  };
}

test("every caller's parse of the shared inputs is pinned", () => {
  const runDir = mkdtempSync(join(tmpdir(), "next-parse-"));
  try {
    assert.deepEqual(Object.keys(EXPECTED), Object.keys(INPUTS));
    for (const [name, input] of Object.entries(INPUTS)) assert.deepEqual(resultsFor(input, runDir), EXPECTED[name], name);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});

import { sectionStart } from "./torch-moved.mjs";

// ---- `Next:` lines in a chat message ----------------------------------------

const TORCH_NEXT = /^[\s*]*Next(?:\s*🔦[^:\n]*|\s*\(torch\))\*{0,2}:/;
const PLAIN_NEXT = /^[\s*]*Next\*{0,2}:/;
const LIST_PREFIX = /^\s*[-*]\s+/;
const FENCE = /^\s*(```|~~~)/;
const ENDS_WITH_QUESTION = /\?[*\s]*$/;

export const isTorchNextLine = (line) => TORCH_NEXT.test(line);
export const isNextLine = (line) => TORCH_NEXT.test(line) || PLAIN_NEXT.test(line);

export const nextBody = (text) => text.replace(/^[\s*]*Next[^:]*:[\s*]*/, "").trim();

function linesOutsideFences(message) {
  let inFence = false;
  const kept = [];
  for (const line of String(message ?? "").split("\n")) {
    if (FENCE.test(line)) inFence = !inFence;
    else if (!inFence) kept.push(line);
  }
  return kept;
}

function locateNext(message) {
  const lines = linesOutsideFences(message);
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!isNextLine(lines[i])) continue;
    const text = lines[i].trim();
    const asksUser = ENDS_WITH_QUESTION.test(text) || lines.slice(i + 1).some((l) => l.trim() && ENDS_WITH_QUESTION.test(l));
    return { text, torch: isTorchNextLine(lines[i]), asksUser, index: i, lines };
  }
  return null;
}

const stepsAboveLocated = (located) => {
  if (!located) return [];
  const steps = [];
  for (let i = located.index - 1; i >= 0; i--) {
    const line = located.lines[i].replace(LIST_PREFIX, "").trim();
    if (!line) continue;
    if (!isNextLine(line)) break;
    steps.unshift(line);
  }
  return steps;
};

const nextOf = (located) => located && !located.asksUser ? { text: located.text, torch: located.torch } : null;

export const parkedStepsAbove = (message) => stepsAboveLocated(locateNext(message));

export const findNext = (message) => nextOf(locateNext(message));

const QUEUED = /^\s*(?:[-*>]\s+)?[\s*]*⏳\uFE0F?\s*Queued\*{0,2}:[\s*]*/;

export function findQueued(message) {
  const closing = linesOutsideFences(message).findLast((l) => l.trim());
  return closing !== undefined && QUEUED.test(closing) ? closing.replace(QUEUED, "").trim() : null;
}

export const lastNextLine = (message) => locateNext(message)?.text ?? null;

export function parseNext(message) {
  const located = locateNext(message);
  return { next: nextOf(located), line: located?.text ?? null, stepsAbove: stepsAboveLocated(located) };
}

// ---- the `## Next` section of a torch file ----------------------------------

// A section carries its action on the heading line (`## Next   do x`) or on the line under it.
export function sectionLine(body, name) {
  const lines = body.split("\n");
  const headingRe = new RegExp(`^##\\s+${name}\\b\\s*`);
  const heading = lines.findIndex((l) => headingRe.test(l));
  if (heading < 0) return null;
  const inline = lines[heading].replace(headingRe, "").trim();
  if (inline) return { line: heading, text: inline };
  for (let i = heading + 1; i < lines.length; i++) {
    if (/^#{1,6}\s/.test(lines[i])) return null;
    if (lines[i].trim()) return { line: i, text: lines[i].trim() };
  }
  return null;
}

export const nextAction = (body) => sectionLine(body, "Next");

export const nextStart = (body) => sectionStart(body, "Next");

export function normalizedNext(body) {
  const lines = body.split("\n");
  const heading = lines.findIndex((l) => /^##\s+Next\b/.test(l));
  if (heading < 0) return null;
  const end = lines.findIndex((l, i) => i > heading && /^##\s/.test(l));
  const section = [lines[heading].replace(/^##\s+Next\b/, ""), ...lines.slice(heading + 1, end < 0 ? undefined : end)];
  return section.join(" ").replace(/\s+/g, " ").trim() || null;
}

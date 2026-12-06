import { readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { movedIsNone } from "./torch-moved.mjs";
import { torchPath, torchIndexes, triageIndexes, reviewIndexes, isClosed } from "./run-layout.mjs";
import { ChainError } from "./chain-core.mjs";
import { sectionLine, nextAction, normalizedNext } from "./next-parser.mjs";

export { nextAction };

// ---- torches ---------------------------------------------------------------

export function readTorch(runDir, n) {
  return existsSync(torchPath(runDir, n)) ? readFileSync(torchPath(runDir, n), "utf8").trim() : null;
}

export function newestTorch(runDir, below = Infinity) {
  const n = torchIndexes(runDir).filter((i) => i < below).at(-1);
  return n === undefined ? null : { n, body: readTorch(runDir, n) };
}

export function repeatedNext(runDir, n, body) {
  if (!movedIsNone(body)) return null;
  const launch = newestTorch(runDir, n);
  const next = normalizedNext(body);
  if (next === null || !launch?.body || next !== normalizedNext(launch.body)) return null;
  return { next, launchN: launch.n };
}

export function isStalledTorch(body) {
  const moved = sectionLine(body, "Moved");
  return moved !== null && moved.text.toLowerCase().replace(/[^a-z0-9]/g, "") === "none";
}

const NEXT_MARKER = /^(?:>\s*)*(?:(?:[-*+]|\d+[.)])\s+)?(?:\[[ xX]\]\s+)?(\*\*|__|\*|_)?(BLOCKED|CLOSED)(\1)?:(\1)?\s*/;

export function nextMarker(text) {
  const match = NEXT_MARKER.exec(text ?? "");
  if (!match) return null;
  const [lead, emphasis, kind, closedBefore, closedAfter] = match;
  let rest = text.slice(lead.length);
  if (emphasis && !closedBefore && !closedAfter) {
    const wrapped = rest.trimEnd();
    if (wrapped.endsWith(emphasis)) rest = wrapped.slice(0, -emphasis.length).trimEnd();
  }
  return { kind, rest };
}

const markerOfKind = (text, kind) => {
  const marker = nextMarker(text);
  return marker?.kind === kind ? marker : null;
};

export const isBlockedNext = (text) => markerOfKind(text, "BLOCKED") !== null;
export const isClosedNext = (text) => markerOfKind(text, "CLOSED") !== null;

export function blockedState(body) {
  const next = nextAction(body);
  if (!next || !isBlockedNext(next.text)) return null;
  const under = body.split("\n")[next.line + 1];
  return { line: next.line, answered: /^\s*Answer:/.test(under || "") };
}

export function closedReason(body) {
  const next = body && nextAction(body);
  const marker = next && markerOfKind(next.text, "CLOSED");
  if (!marker) return null;
  return marker.rest || markerOfKind(normalizedNext(body) ?? "", "CLOSED")?.rest || "";
}

export const isOpenBlock = (body) => {
  const state = body && blockedState(body);
  return Boolean(state && !state.answered);
};

// The open BLOCKED torches at the end of the run form one block. It is "triaged" once a triage generation was launched after
// the block's first torch, even if that generation left no torch; otherwise "untriaged". Markers are files, so this survives a restart.
export function blockTriage(runDir, below = Infinity) {
  const torches = torchIndexes(runDir).filter((i) => i < below);
  let first = null;
  for (let i = torches.length - 1; i >= 0 && isOpenBlock(readTorch(runDir, torches[i])); i--) first = torches[i];
  if (first === null) return null;
  return triageIndexes(runDir).some((i) => i > first) ? "triaged" : "untriaged";
}

export function blockedQuestion(body) {
  return blockedState(body) ? markerOfKind(nextAction(body).text, "BLOCKED").rest : null;
}

export const questionHash = (text) => createHash("sha256").update(String(text ?? "")).digest("hex").slice(0, 12);

export function openQuestion(runDir) {
  if (isClosed(runDir)) return null;
  const newest = newestTorch(runDir);
  return newest && isOpenBlock(newest.body) ? blockedQuestion(newest.body) : null;
}

export function insertAnswer(body, text) {
  const state = blockedState(body);
  if (!state) throw new ChainError("torch has no BLOCKED: Next line");
  const lines = body.split("\n");
  lines.splice(state.line + 1, 0, `Answer: ${text}`);
  return lines.join("\n");
}

export function stallCounts(runDir, below) {
  const reviews = reviewIndexes(runDir).filter((i) => i < below);
  const lastReview = reviews.length ? Math.max(...reviews) : -1;
  let stalled = 0, sinceReview = 0, counting = true;
  for (const i of torchIndexes(runDir).filter((i) => i < below).reverse()) {
    if (!isStalledTorch(readTorch(runDir, i))) break;
    stalled += 1;
    if (i <= lastReview) counting = false;
    if (counting) sinceReview += 1;
  }
  return { stalled, sinceReview };
}

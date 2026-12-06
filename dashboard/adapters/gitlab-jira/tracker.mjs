#!/usr/bin/env node
import { spawnSync, execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const LOOKUP_TIMEOUT_MS = 60000;
const REVIEW_LIST_TIMEOUT_MS = 15000;
const UNTRACKED_BRANCH = /^(main|master|develop|HEAD)$/;
const WHERE_CARD = /\bcard\s+([A-Z][A-Z0-9]*-\d+)\b/g;
const WHERE_MR_URL = /https:\/\/([^\s/]+)\/(\S+?)\/-\/merge_requests\/(\d+)/g;
const BRANCH_TICKET = /([A-Z][A-Z0-9]+-\d+)/;

const USAGE = [
  "usage: tracker.mjs [--settled-review-states a,b] [--settled-issue-statuses \"A,B\"] <verb>",
  "  each list flag may be repeated; every occurrence is split on commas, and \\, is a literal comma in a value",
  "  settled         stdin: text; stdout: { missing, refs, reasons }",
  "  issue <name>    stdout: { issue }; no network",
  "  branch <name>   run in the repo root; stdout: { issue, review, review_unknown }",
].join("\n");

const lower = (x) => String(x ?? "").trim().toLowerCase();
const values = (occurrences) => occurrences.flatMap((csv) => csv.split(/(?<!\\),/)).map((v) => lower(v.replaceAll("\\,", ","))).filter(Boolean);

function parseArgs(argv) {
  const rules = {
    reviewStates: ["merged", "closed"],
    issueStatuses: ["Ready For Release", "Released", "Done", "Won't Do"].map(lower),
  };
  const occurrences = { reviewStates: [], issueStatuses: [] };
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    if (positional.length) positional.push(argv[i]);
    else if (argv[i] === "--settled-review-states") occurrences.reviewStates.push(argv[++i] ?? "");
    else if (argv[i] === "--settled-issue-statuses") occurrences.issueStatuses.push(argv[++i] ?? "");
    else if (argv[i].startsWith("--")) fail(`unknown flag ${argv[i]}`);
    else positional.push(argv[i]);
  }
  for (const [rule, given] of Object.entries(occurrences)) if (given.length) rules[rule] = values(given);
  return { rules, verb: positional[0], args: positional.slice(1) };
}

function fail(message) {
  console.error(`${message}\n${USAGE}`);
  process.exit(2);
}

function call(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: "utf8", timeout: LOOKUP_TIMEOUT_MS });
  if (r.error) return { error: `${cmd}: ${r.error.code === "ETIMEDOUT" ? "timed out" : r.error.message}` };
  if (r.status !== 0) return { error: `${cmd} exited ${r.status}: ${(r.stderr || r.stdout || "").trim().split("\n")[0].slice(0, 160)}` };
  try { return { json: JSON.parse(r.stdout) }; } catch { return { error: `${cmd}: non-JSON response` }; }
}

function reviewState({ host, project, iid }) {
  const r = call("glab", ["api", "--hostname", host, `projects/${encodeURIComponent(project)}/merge_requests/${iid}`]);
  if (r.error) return r;
  return typeof r.json?.state === "string" ? { state: r.json.state } : { error: "glab: response has no state" };
}

function issueStatus(key) {
  const r = call("jira-api", ["GET", `/issue/${key}?fields=status`]);
  if (r.error) return r;
  const name = r.json?.fields?.status?.name;
  return typeof name === "string" && name ? { state: name } : { error: `jira-api: ${(r.json?.errorMessages || []).join("; ") || "response has no status"}` };
}

function namedIn(text) {
  const cards = [...new Set([...text.matchAll(WHERE_CARD)].map((m) => m[1]))];
  const mrs = new Map();
  for (const m of text.matchAll(WHERE_MR_URL)) mrs.set(`${m[1]}/${m[2]}!${m[3]}`, { host: m[1], project: m[2], iid: Number(m[3]) });
  return { cards, mrs: [...mrs.values()] };
}

function settled(text, rules) {
  const { cards, mrs } = namedIn(text);
  const missing = [!cards.length && "names no card", !mrs.length && "names no MR URL"].filter(Boolean);
  const reasons = {
    live: "an MR is still open or a card is before Ready For Release",
    settled: "every MR is merged or closed and every card is at or past Ready For Release",
  };
  if (missing.length) return { missing, refs: [], reasons };
  const lookup = (label, r, accepted) => (r.error ? { label, error: r.error } : { label, state: r.state, settled: accepted.includes(lower(r.state)) });
  const refs = [
    ...mrs.map((m) => lookup(`MR ${m.project}!${m.iid}`, reviewState(m), rules.reviewStates)),
    ...cards.map((key) => lookup(`card ${key}`, issueStatus(key), rules.issueStatuses)),
  ];
  return { missing, refs, reasons };
}

function hasRemote() {
  try { return execFileSync("git", ["remote"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() !== ""; }
  catch { return false; }
}

function reviewFor(branch) {
  if (!branch || UNTRACKED_BRANCH.test(branch) || !hasRemote()) return { review: null };
  let out;
  try {
    out = execFileSync("glab", ["mr", "list", "--source-branch", branch, "--output", "json"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: REVIEW_LIST_TIMEOUT_MS });
  } catch { return unknownReview(branch); }
  try {
    const reviews = JSON.parse(out);
    if (!Array.isArray(reviews) || !reviews.length) return { review: null };
    const m = reviews[0];
    return { review: { line: `MR !${m.iid} ${m.state}${m.web_url ? ` ${m.web_url}` : ""}` } };
  } catch { return unknownReview(branch); }
}

const unknownReview = (branch) => ({
  review: null,
  review_unknown: `MR lookup failed (glab absent or errored) — query \`glab mr list --source-branch ${branch}\` before filling MR into Where`,
});

const issueFor = (branch) => BRANCH_TICKET.exec(branch || "")?.[1] ?? null;

function branchAnswer(branch) {
  return { issue: issueFor(branch), ...reviewFor(branch) };
}

const { rules, verb, args } = parseArgs(process.argv.slice(2));
if (verb === "settled") console.log(JSON.stringify(settled(readFileSync(0, "utf8"), rules)));
else if (verb === "issue") console.log(JSON.stringify({ issue: issueFor(args[0]) }));
else if (verb === "branch") console.log(JSON.stringify(branchAnswer(args[0])));
else fail(verb ? `unknown verb ${verb}` : "no verb");

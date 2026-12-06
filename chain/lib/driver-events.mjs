// The chain driver's structured event log: <runDir>/driver.jsonl, one JSON object per line. Readers use the fields;
// `text` is the human sentence and `display` the same sentence without its "generation N [attempt M: ]" lead.
import { appendFileSync } from "node:fs";
import { driverEventsPath } from "./run-layout.mjs";

const generationLead = (e) => `generation ${e.gen} `;

const howText = (e) => ({
  "launch-error": `launch error: ${e.error}`,
  timeout: "killed at the wall-clock cap",
  "idle-killed": "idle after a torch or DONE and a result, SIGTERM",
  exit: `exit ${e.exit}`,
})[e.how];

const foundText = (e) => `${e.overcap ? "torch (over cap, by path)" : e.found}${e.why ? ` (${e.why})` : ""}`;

// kind -> [lead, body, spend clause]
const SENTENCES = {
  refused: (e) => ["", `refused: ${e.reason}`],
  "orphan-reaped": (e) => ["", `generation pid ${e.pid} from a dead driver is still running; SIGTERM, it will be retried from the last torch`],
  "dirty-tree": (e) => ["", `warning: git tree at ${e.cwd} is dirty at run start`],
  "leftover-processes": (e) => ["", `leftover exclusive processes (left alone): ${e.pids.join(", ")}`],
  fatal: (e) => ["", `fatal: ${e.message}`],
  "review-generation": (e) => [generationLead(e), `is a review generation: no Done-when clause moved for ${e.stalled} generations`],
  "triage-generation": (e) => [generationLead(e), `is a triage generation for gen-${e.from}'s block`],
  launch: (e) => [`${generationLead(e)}attempt ${e.attempt}: `, `launching from gen-${e.from}.torch.md, cut ${e.cut}, model ${e.model}, effort ${e.effort ?? "default"}`],
  "generation-ended": (e) => [generationLead(e), `${howText(e)}; ${foundText(e)}`, `; spent $${e.spent.toFixed(2)}`],
  "gave-up": (e) => [generationLead(e), `gave up after ${e.attempts} attempts`],
  retrying: (e) => ["", `retrying generation ${e.gen} in ${e.seconds}s`],
  capped: (e) => ["", `generation cap ${e.maxGens} reached; torch stashed, exiting`],
  stalled: (e) => ["", `stopped after generation ${e.gen}: ${e.reason}; torch stashed, exiting`],
  "budget-reached": (e) => ["", `stopped after generation ${e.gen}: ${e.reason}; torch stashed, exiting`],
  stopped: () => ["", "STOP present; exiting"],
  "next-repeated": (e) => [generationLead(e), `Next repeated gen-${e.of}'s Next with Moved none, "${e.next}"; torch stashed, chain stopped (${e.runDir})`],
  blocked: (e, prog) => [generationLead(e), `BLOCKED; torch stashed, waiting for ${prog} answer`],
  closed: (e) => [generationLead(e), `CLOSED: ${e.reason}`],
  done: (e) => [generationLead(e), `DONE${e.checked ? "; check passed" : ""}`],
  "check-failed": (e) => [generationLead(e), `wrote DONE but the check exited ${e.code}; next generation gets the output`],
};

export function driverEvent(kind, fields, ts = new Date().toISOString(), prog = "chain") {
  const [lead, body, spendClause = ""] = SENTENCES[kind](fields, prog);
  const event = { ts, kind, gen: fields.gen ?? null, ...fields, text: `${lead}${body}${spendClause}`, display: `${body}${spendClause}` };
  if (spendClause) event.textWithoutSpend = `${lead}${body}`;
  return event;
}

export function appendDriverEvent(runDir, event) {
  appendFileSync(driverEventsPath(runDir), `${JSON.stringify(event)}\n`);
}

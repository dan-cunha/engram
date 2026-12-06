// Team projections: new objects built from field whitelists, never spreads of source objects.
import { createHash } from "node:crypto";
import { importChainApi } from "./chain-forward.mjs";
import { scrub } from "./scrub.mjs";
import { runTranscript } from "./transcript.mjs";
import "./shared/vocabulary.js";

const { readRun, newestTorch, blockedQuestion, questionHash, runSummary, withRunScopeAsync, runDirsIn, execCwd } = await importChainApi();

const STATE = { live: "running", blocked: "blocked", done: "done", stopped: "stopped", dead: "dead", closed: "closed" };
const TEXT_CHARS = 400;
const BOARD_FRESH_MS = 15000;

const str = (v, max = TEXT_CHARS) => (typeof v === "string" && v.trim() ? scrub(v.trim().slice(0, max)) : null);
const link = (v) => (typeof v === "string" && /^https:\/\/[^\s]+$/.test(v) ? v : null);
const iso = (v) => (typeof v === "string" && Number.isFinite(Date.parse(v)) ? v : null);

export function runId(key) {
  return createHash("sha256").update(String(key)).digest("hex").slice(0, 12);
}

export function publicPerson(p) {
  if (!p || typeof p !== "object") return null;
  if (p.role !== "Assignee" && p.role !== "Author") return null;
  const name = str(p.name, 120);
  if (!name) return null;
  return { role: p.role, name, slug: str(p.slug, 80), username: str(p.username, 80) };
}

const peopleOf = (list) => (Array.isArray(list) ? list : []).map(publicPerson).filter(Boolean);

export function publicRun(raw, kind) {
  const chain = raw?.chain;
  if (!chain || chain.cleared || !STATE[chain.state]) return null;
  let dir, summary;
  try { dir = raw.run_dir; summary = runSummary(dir); } catch { return null; }
  let question = null, hash = null;
  if (summary.state === "blocked") {
    const t = newestTorch(dir);
    const text = t && blockedQuestion(t.body);
    if (text) { question = str(text, 600); hash = questionHash(text); }
  }
  const state = STATE[summary.state];
  return {
    id: runId(chain.key),
    slug: str(summary.slug, 80),
    run: str(summary.run, 80),
    kind,
    label: str(raw.label, 40),
    state: raw.card_moved === true && (state === "stopped" || state === "dead") ? "superseded" : state,
    outcome: str(raw.status, 40),
    generations: Number.isInteger(summary.generations) ? summary.generations : 0,
    startedAt: iso(summary.started),
    lastActiveAt: iso(summary.active),
    result: summary.state === "live" ? null : str(summary.result),
    closedReason: summary.state === "closed" ? str(summary.closed?.reason) : null,
    blocked: question,
    questionHash: hash,
  };
}

export function teamRunSummary(s) {
  if (!s || typeof s !== "object") return null;
  return {
    slug: str(s.slug, 80),
    run: str(s.run, 80),
    name: str(s.name, 120),
    heading: str(s.heading, 200),
    state: STATE[s.state] ?? null,
    startedAt: iso(s.started),
    lastActiveAt: iso(s.active),
    generations: Number.isInteger(s.generations) ? s.generations : 0,
    result: s.state === "live" ? null : str(s.result),
    closedReason: s.state === "closed" ? str(s.closed?.reason) : null,
  };
}

export function teamRuns(list) {
  return (Array.isArray(list) ? list : []).map(teamRunSummary).filter(Boolean);
}

export function teamRunDetail(dir, ask = null) {
  const summary = runSummary(dir);
  let blocked = null, hash = null;
  if (summary.state === "blocked") {
    const t = newestTorch(dir);
    const text = t && blockedQuestion(t.body);
    if (text) { blocked = str(text, 600); hash = questionHash(text); }
  }
  return { summary: teamRunSummary(summary), blocked, questionHash: hash, ask: ask ?? null, ...runTranscript(dir, execCwd(readRun(dir)) ?? null) };
}

function runsOf(list, kindFor, dirs) {
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const kind = kindFor(raw);
    if (!kind) continue;
    const run = publicRun(raw, kind);
    if (!run) continue;
    dirs.set(run.id, raw.run_dir);
    out.push(run);
  }
  return out.sort((a, b) => Date.parse(b.lastActiveAt ?? 0) - Date.parse(a.lastActiveAt ?? 0));
}

const RANK = { running: 0, blocked: 1, dead: 2, stopped: 3, done: 4, closed: 5, superseded: 6 };

export function publicCard(item, sink = new Map(), vocab = globalThis.EngramVocabulary.defaults.data) {
  if (!item || typeof item !== "object") return null;
  const key = str(item.key, 40);
  if (!key) return null;
  const dirs = new Map();
  const mrs = (Array.isArray(item.children) ? item.children : []).map((mr) => ({
    key: str(mr?.key, 160),
    title: str(mr?.title, 200),
    url: link(mr?.url),
    status: str(mr?.status, 40),
    people: peopleOf(mr?.people),
    runs: runsOf(mr?.runs, () => vocab.reviewStage, dirs),
  })).filter((mr) => mr.key);
  const runs = runsOf(item.runs, (r) => Object.hasOwn(vocab.teamRunKinds, r?.label) ? vocab.teamRunKinds[r.label] : null, dirs);
  const all = [...runs, ...mrs.flatMap((mr) => mr.runs)];
  if (!all.length) return null;
  const people = peopleOf(item.people);
  const latest = all.slice().sort((a, b) => Date.parse(b.lastActiveAt ?? 0) - Date.parse(a.lastActiveAt ?? 0));
  const card = {
    key,
    title: str(item.title, 200),
    url: link(item.url),
    status: str(item.status, 60),
    skipped: str(item.skipped, 160),
    state: all.some((r) => r.state === "running") ? "running" : latest[0].state,
    lastActiveAt: latest[0].lastActiveAt,
    ownerUnknown: people.length === 0 && mrs.every((mr) => mr.people.length === 0),
    people,
    mrs,
    runs,
  };
  const ref = { key: card.key, title: card.title, url: card.url };
  for (const mr of mrs) for (const r of mr.runs) sink.set(r.id, { dir: dirs.get(r.id), run: r, card: ref, mr: mr.key });
  for (const r of runs) sink.set(r.id, { dir: dirs.get(r.id), run: r, card: ref, mr: null });
  return card;
}

export function publicBoard(workResult, sink = new Map(), vocabulary = {}) {
  const providers = Array.isArray(workResult?.providers) ? workResult.providers : [];
  const resolved = globalThis.EngramVocabulary.resolveVocabulary(vocabulary).data;
  const cards = [], actions = [];
  let checkedAt = null;
  let failed = 0;
  for (const p of providers) {
    if (!p || p.error) { failed++; continue; }
    const at = iso(p.checked);
    if (at && (!checkedAt || at < checkedAt)) checkedAt = at;
    for (const a of Array.isArray(p.teamActions) ? p.teamActions : []) {
      const entry = { source: str(p.name, 80), action: str(a?.action, 80), label: str(a?.label, 80), arg: str(a?.arg, 200) };
      if (entry.source && entry.action && entry.arg) actions.push(entry);
    }
    for (const item of Array.isArray(p.items) ? p.items : []) {
      const card = publicCard(item, sink, resolved);
      if (card) cards.push(card);
    }
  }
  cards.sort((a, b) => RANK[a.state] - RANK[b.state] || Date.parse(b.lastActiveAt ?? 0) - Date.parse(a.lastActiveAt ?? 0));
  return { generatedAt: new Date().toISOString(), checkedAt, sourcesFailed: failed, cards, actions, ...(Object.keys(vocabulary).length ? { vocabulary } : {}) };
}

export function createBoard(work, vocabularyOf = () => ({})) {
  let memo = null;
  const build = async () => {
    const w = await work();
    if (memo && memo.w === w && Date.now() - memo.at < BOARD_FRESH_MS) return memo;
    const sink = new Map();
    memo = { w, at: Date.now(), sink, board: await withRunScopeAsync(runDirsIn(w), () => publicBoard(w, sink, vocabularyOf(w))) };
    return memo;
  };
  return {
    board: async () => (await build()).board,
    async run(id) {
      const { sink } = await build();
      const hit = typeof id === "string" ? sink.get(id) : null;
      if (!hit) return null;
      let cwd = null;
      try { cwd = execCwd(readRun(hit.dir)) ?? null; } catch { return null; }
      return { card: hit.card, mr: hit.mr, run: hit.run, ...runTranscript(hit.dir, cwd) };
    },
  };
}

// engram dashboard server — loopback HTTP + JSON API; exits when the tab stops heartbeating.
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { rmSync } from "node:fs";
import { dirname, basename } from "node:path";
import { runEngram, existingDir } from "./engram-cli.mjs";
import { renderApp } from "./webapp.mjs";
import { importChainApi } from "./chain-forward.mjs";
import { warmGlobalStoreDir, StoreUnknownError } from "./app-store-dirs.mjs";
import { PeerError, sendToSession } from "./peer.mjs";
import { cachedFindings, commandProviders, dashboardConfig, DASHBOARD_DEFAULTS } from "./work-read.mjs";
import { cachedWork, chainStarters, fillStarter, readDismissed, setDismissed, runWorkAction } from "./work.mjs";
import { healthReport } from "./health.mjs";
import { commandFailure } from "./cmd-failure.mjs";
import { teamReachable } from "./route-map.mjs";
import { logTeamAction, readTeamActions } from "./team-actions.mjs";
import { createBoard, teamRuns, teamRunDetail } from "./project.mjs";
import { scrubTree } from "./scrub.mjs";
import "./shared/vocabulary.js";
import "./shared/runs.js";
import { QUESTION_MAX, askConfig, ask, currentAsk, threadDir, threadView } from "./ask.mjs";
import { SECURITY, refuseBind } from "./team-listener.mjs";
import { cachedHerdReads, readPending, validateAnswer, isRequestId, isPid, isSessionId, answerRequest, sendToPid, jumpToPid, peekSession } from "./herd.mjs";

const {
  ChainError, readRun, readDriverPid, processAlive, openQuestion, questionHash, costOnDay, tailEvents, feedFrom, lineAt,
  readRunFile, runAssets, readRunAsset, runSettings, runState, listRunsAsync, withRunScopeAsync, runSummary, generationState,
  liveSnapshot, generationSummaries, generationLogFile, newRun, preflight, detachDriver, answerBlocked, stopRun, clearRun,
  findRunDir, repoSlug, runKey, runKeyOf, isRunDir, isCleared, isAutotorch, runFiles,
} = await importChainApi();

export { SECURITY, refuseBind };

const SLUG = /^[a-z0-9][a-z0-9-]*$/i;
const MAX_BODY = 1 << 20;
const CHAIN_SEGMENT = /^[A-Za-z0-9._-]+$/;
const ANSWER_MAX = 2000;
const MOVED_ON = "that question has moved on";
const WORK_FRESH_MS = 50000;
const HEALTH_FRESH_MS = 10000;

const ADMIN_HEADERS = Object.freeze({ "cache-control": "no-store" });
const headersFor = (role) => (role === "team" ? SECURITY : ADMIN_HEADERS);

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let n = 0;
    const chunks = [];
    req.on("data", (c) => {
      n += c.length;
      if (n > MAX_BODY) { reject(new Error("body too large")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw.trim()) return resolve({});
      try { resolve(JSON.parse(raw)); } catch { reject(new Error("body is not JSON")); }
    });
    req.on("error", reject);
  });
}

async function readJsonObject(req) {
  let body;
  try { body = await readJsonBody(req); } catch (e) { return { error: e.message }; }
  if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "body must be a JSON object" };
  return { body };
}

const storeState = (cwd) => runEngram(cwd, ["state", "--json"]);

// Writes read-then-write the store, so two at once would race: one at a time, in arrival order.
let writeQueue = Promise.resolve();
function writeEngram(cwd, args, input = "") {
  const run = writeQueue.then(() => runEngram(cwd, args, input, 0));
  writeQueue = run.catch(() => {});
  return run;
}

async function dropRunStashes(serverCwd, key) {
  const cwd = existingDir(serverCwd);
  const { sameRunKey, slugOfKey } = globalThis.EngramRuns;
  for (const s of await runEngram(cwd, ["stash", "ls", "--all", "--json"])) {
    if (s.run === key || (basename(s.store) === slugOfKey(key) && sameRunKey(s.run, key))) await writeEngram(cwd, ["resume", "--json", `--stash-dir=${s.store}`, s.name]);
  }
}

async function stateFor(cwd) {
  const state = await storeState(cwd);
  return {
    ...state,
    starters: chainStarters(cwd).map((s) => ({ name: s.name, input: s.input, placeholder: s.placeholder, fields: s.fields.map(({ name, type, label, placeholder }) => ({ name, type, label, placeholder })) })),
  };
}

function storeUnavailable(send, e) {
  if (!(e instanceof StoreUnknownError)) throw e;
  return send(503, { error: e.message });
}

function decoded(segment) {
  try { return decodeURIComponent(segment); } catch { return null; }
}

// A handoff chains in the project it was saved from; a typed Next chains in the dashboard's project.
async function startRun(b, cwd, send) {
  if (b.starter !== undefined) return startStarter(b, cwd, send);
  const typed = String(b.goal || "").trim();
  if (!typed) return send(400, { error: "no Done-when condition" });
  const goal = /^done when:/i.test(typed) ? typed : `Done when: ${typed}`;
  const name = String(b.name || "").trim() || null;
  let runCwd = cwd, torchBody;
  if (b.handoff) {
    const h = (await runEngram(cwd, ["stash", "ls", "--all", "--json"])).find((x) => x.abs === b.handoff);
    if (!h) return send(404, { error: "that handoff is gone" });
    runCwd = h.project || cwd;
    torchBody = (await runEngram(cwd, ["stash", "ls", "--json", `--stash-dir=${h.store}`])).find((x) => x.name === h.name)?.body.trim();
    if (!torchBody) return send(404, { error: "that handoff is empty" });
  } else {
    const next = String(b.next || "").trim();
    if (!next) return send(400, { error: "no Next step" });
    torchBody = `# ${name || goal}\n\n## Next\n${next}`;
  }
  return launchRun(newRun({ goal, name, torchBody, cwd: runCwd, originSession: null }), send);
}

async function startStarter(b, cwd, send) {
  const s = chainStarters(cwd).find((x) => x.name === b.starter);
  if (!s) return send(404, { error: `no starter named ${b.starter}` });
  const f = fillStarter(s, b.input, b.fields);
  if (f.error) return send(400, { error: f.error });
  const runCwd = s.cwd || cwd;
  let prepared = [];
  if (f.prepare) {
    const p = await runCommand(f.prepare, runCwd);
    if (p.error) return send(409, { error: p.error });
    prepared = p.output;
  }
  if (f.command) {
    const r = await runCommand(f.command, runCwd);
    return r.error ? send(409, { error: r.error }) : send(200, { ok: true, command: true, value: f.value, output: [...prepared, ...r.output] });
  }
  const goal = /^done when:/i.test(f.goal) ? f.goal : `Done when: ${f.goal}`;
  return launchRun(newRun({ goal, name: f.name, check: f.check, torchBody: f.torch, maxGens: f.maxGens, cwd: runCwd, originSession: null }), send, { prepared });
}

const STARTER_TIMEOUT_MS = 180000;

function runCommand(command, cwd) {
  return new Promise((resolve) => {
    execFile(command[0], command.slice(1), { cwd, timeout: STARTER_TIMEOUT_MS, maxBuffer: 4 << 20, encoding: "utf8" }, (err, stdout, stderr) => {
      const out = String(stdout || "").trim().split("\n").filter(Boolean).slice(-5).map((l) => l.replace(/^\d{4}-\d\d-\d\dT\S+\s+/, ""));
      if (!err) return resolve({ output: out });
      const f = commandFailure({ stderr, stdoutTail: out.at(-1), err });
      if (f.detail) console.error(`engram dashboard: starter ${command[0]} failed: ${f.error}\n${f.detail}`);
      resolve({ error: f.error });
    });
  });
}

function launchRun(dir, send, extra = {}) {
  const run = readRun(dir);
  const problems = preflight(dir, run, runSettings(run));
  if (problems.length) { rmSync(dir, { recursive: true, force: true }); return send(409, { error: problems.join("; ") }); }
  return send(200, { ok: true, slug: basename(dirname(dir)), run: basename(dir), pid: detachDriver(dir, run), ...extra });
}

const hashOf = (q) => (q === null ? null : questionHash(q));

const gensMemo = new Map();

// One state per generation, for the board's pips; a run's files only change when its active stamp does.
function gensOf(r) {
  const sig = `${r.active}|${r.state}|${r.childAlive}`;
  const hit = gensMemo.get(r.dir);
  if (hit?.sig === sig) return hit.states;
  const states = [];
  for (let n = 1; n <= (r.latestGen ?? 0); n++) {
    try { states.push(generationState(r.dir, n, { latest: r.latestGen, childAlive: r.childAlive })); } catch { states.push("ended"); }
  }
  gensMemo.set(r.dir, { sig, states });
  return states;
}

const validSegment = (v) => v !== null && CHAIN_SEGMENT.test(v) && !/^\.+$/.test(v);

function chainRunDir(slug, run) {
  if (!validSegment(slug) || !validSegment(run)) return { status: 400, error: "bad chain run path" };
  const dir = findRunDir(slug, run);
  if (!isRunDir(dir)) return { status: 404, error: `no chain run ${runKey({ slug, run })}` };
  return { dir };
}

async function chainRoute(req, url, seg, ctx) {
  const { cwd, send } = ctx;
  const m = req.method;
  if (seg[2] === "runs" && m === "GET" && !seg[3]) {
    const runs = await listRunsAsync({ cwd, all: url.searchParams.get("all") === "1" });
    if (ctx.role === "team") return send(200, { repo: repoSlug(cwd), runs: teamRuns(runs) });
    return send(200, { repo: repoSlug(cwd), runs: runs.map((r) => ({ ...r, gens: gensOf(r) })), today: costOnDay() });
  }
  const guarded = (fn) => async () => {
    try { return await fn(); } catch (e) {
      if (e instanceof ChainError) return send(400, { error: e.message });
      throw e;
    }
  };
  if (seg[2] === "new" && m === "POST" && !seg[3]) return guarded(async () => startRun(await readJsonBody(req), cwd, send))();
  if (seg[2] !== "run") return send(404, { error: `no route for ${m} ${url.pathname}` });

  const resolveRunDir = async () => {
    const r = chainRunDir(decoded(seg[3] ?? ""), decoded(seg[4] ?? ""));
    if (r.error) { send(r.status, { error: r.error }); return null; }
    return r.dir;
  };
  const autotorch = (dir) => {
    if (!isAutotorch(dir)) return false;
    send(409, { error: "an auto-torch run has no driver to message, answer, or resume; it runs in its own terminal pane" });
    return true;
  };
  const driverAlive = (dir) => {
    const pid = readDriverPid(dir);
    if (!pid || !processAlive(pid)) return false;
    send(409, { error: `driver already alive, pid ${pid}` });
    return true;
  };

  if (m === "GET" && !seg[5]) {
    return guarded(async () => {
      const dir = await resolveRunDir();
      if (dir && ctx.role === "team") return send(200, await withRunScopeAsync([dir], () => teamRunDetail(dir, askConfig(cwd).enabled ? currentAsk(dir, cwd) : null)));
      return dir && send(200, await withRunScopeAsync([dir], () => ({ summary: runSummary(dir), live: liveSnapshot(dir), generations: generationSummaries(dir), files: runFiles(dir), questionHash: hashOf(openQuestion(dir)) })));
    })();
  }
  if (m === "GET" && seg[5] === "gen" && /^\d+$/.test(seg[6] || "") && ["events", "feed", "line"].includes(seg[7]) && !seg[8]) {
    return guarded(async () => {
      const dir = await resolveRunDir();
      if (!dir) return;
      const file = generationLogFile(dir, Number(seg[6]));
      const param = (name) => Number(url.searchParams.get(name) || "NaN");
      if (seg[7] === "line") return send(200, lineAt(file, param("at")));
      const from = Number.isInteger(param("from")) && param("from") > 0 ? param("from") : 0;
      return send(200, seg[7] === "feed" ? feedFrom(file, from) : tailEvents(file, from));
    })();
  }
  if (m === "GET" && seg[5] === "file" && !seg[6]) {
    return guarded(async () => {
      const dir = await resolveRunDir();
      return dir && send(200, readRunFile(dir, url.searchParams.get("path")));
    })();
  }
  if (m === "GET" && seg[5] === "assets" && !seg[6]) {
    return guarded(async () => {
      const dir = await resolveRunDir();
      return dir && send(200, runAssets(dir));
    })();
  }
  if (m === "GET" && seg[5] === "asset" && !seg[6]) {
    return guarded(async () => {
      const dir = await resolveRunDir();
      if (!dir) return;
      const asset = readRunAsset(dir, url.searchParams.get("path"));
      return asset ? send(200, asset) : send(404, { error: "not an asset of this run" });
    })();
  }
  if (m !== "POST" || seg[6]) return send(404, { error: `no route for ${m} ${url.pathname}` });

  if (seg[5] === "stop") {
    return guarded(async () => {
      const dir = await resolveRunDir();
      return dir && send(200, stopRun(dir));
    })();
  }
  if (seg[5] === "clear") {
    return guarded(async () => {
      const dir = await resolveRunDir();
      if (!dir) return;
      await clearRun(dir, { dropStashes: (key) => dropRunStashes(cwd, key) });
      return send(200, { ok: true });
    })();
  }
  if (seg[5] === "message") {
    return guarded(async () => {
      const dir = await resolveRunDir();
      if (!dir || autotorch(dir)) return;
      const text = String((await readJsonBody(req)).text || "").trim();
      if (!text) return send(400, { error: "no message text" });
      const live = await withRunScopeAsync([dir], () => liveSnapshot(dir));
      if (!live?.alive) return send(409, { error: "no live generation to message" });
      try {
        await sendToSession({ name: live.name, pid: live.pid, text });
      } catch (e) {
        if (e instanceof PeerError) return send(409, { error: e.message });
        throw e;
      }
      return send(200, { ok: true, generation: live.n });
    })();
  }
  if (seg[5] === "answer") {
    return guarded(async () => {
      const dir = await resolveRunDir();
      if (!dir || autotorch(dir) || driverAlive(dir)) return;
      const b = await readJsonBody(req);
      const text = typeof b.text === "string" ? b.text.trim() : "";
      if (!text || text.length > ANSWER_MAX) return send(400, { error: `answer must be 1 to ${ANSWER_MAX} characters` });
      if (typeof b.questionHash !== "string" || !b.questionHash) return send(400, { error: "questionHash is required" });
      const open = openQuestion(dir);
      if (open === null || questionHash(open) !== b.questionHash) return send(409, { error: MOVED_ON });
      const torch = answerBlocked(dir, text);
      if (ctx.role === "team") logTeamAction({ who: b.who, from: req.socket.remoteAddress, action: "answer", run: runKeyOf(dir), text });
      return send(200, { ok: true, torch, pid: detachDriver(dir, readRun(dir)) });
    })();
  }
  if (seg[5] === "resume") {
    return guarded(async () => {
      const dir = await resolveRunDir();
      if (!dir || autotorch(dir) || driverAlive(dir)) return;
      const run = readRun(dir);
      const problems = preflight(dir, run, runSettings(run));
      if (problems.length) return send(409, { error: problems.join("; ") });
      return send(200, { ok: true, pid: detachDriver(dir, run) });
    })();
  }
  return send(404, { error: `no route for ${m} ${url.pathname}` });
}

async function askRoute(req, url, seg, ctx) {
  const { cwd, send } = ctx;
  if (!askConfig(cwd).enabled) return send(503, { error: "the concierge is switched off" });
  if (req.method === "GET" && seg[2] && !seg[3]) {
    const dir = threadDir(decoded(seg[2]));
    const view = dir && threadView(dir, cwd);
    return view ? send(200, view) : send(404, { error: `no concierge thread ${decoded(seg[2])}` });
  }
  if (req.method !== "POST" || seg[2]) return send(404, { error: `no route for ${req.method} ${url.pathname}` });
  const parsed = await readJsonObject(req);
  if (parsed.error) return send(400, { error: parsed.error });
  const b = parsed.body;
  const r = chainRunDir(typeof b.slug === "string" ? b.slug : null, typeof b.run === "string" ? b.run : null);
  if (r.error) return send(r.status, { error: r.error });
  const text = typeof b.text === "string" ? b.text.trim() : "";
  if (!text || text.length > QUESTION_MAX) return send(400, { error: `a question must be 1 to ${QUESTION_MAX} characters` });
  if (b.thread !== undefined && (typeof b.thread !== "string" || !/^[a-f0-9]{12}$/.test(b.thread))) return send(404, { error: `no concierge thread ${String(b.thread).slice(0, 40)}` });
  if (isCleared(r.dir)) return send(404, { error: `no chain run ${b.slug}/${b.run}` });
  const state = await withRunScopeAsync([r.dir], () => runState(r.dir));
  const out = ask({ cwd, runDir: r.dir, thread: b.thread, text, who: b.who, state });
  if (ctx.role === "team" && out.status === 200) logTeamAction({ who: b.who, from: req.socket.remoteAddress, action: "ask", run: `${b.slug}/${b.run}`, text });
  return send(out.status, out.body);
}

async function herdRoute(req, url, seg, ctx) {
  const { send, herd } = ctx;
  const reject = (error, status = 400) => send(status, { ok: false, error });
  if (req.method === "GET" && seg[2] === "sessions" && !seg[3]) return send(200, await herd.sessions());
  if (req.method === "GET" && seg[2] === "pending" && !seg[3]) return send(200, await herd.pending());
  if (req.method === "GET" && seg[2] === "peek" && seg[3] && !seg[4]) {
    if (!isSessionId(seg[3])) return reject("sessionId must be letters, digits and hyphens");
    const result = await peekSession(seg[3]);
    return result.ok ? send(200, result.ack) : reject(result.error, 502);
  }
  if (req.method !== "POST" || seg[3] || !["answer", "send", "jump"].includes(seg[2])) return send(404, { error: `no route for ${req.method} ${url.pathname}` });

  const parsed = await readJsonObject(req);
  if (parsed.error) return reject(parsed.error);
  const { body } = parsed;
  const action = async (run) => {
    const result = await run();
    herd.invalidate();
    return result.ok ? send(200, result.ack) : send(502, { ok: false, error: result.error });
  };
  if (seg[2] === "answer") {
    if (!isRequestId(body.requestId)) return reject("requestId must be a UUID");
    const answer = validateAnswer(body.answer);
    if (answer.error) return reject(answer.error);
    if (answer.value.kind === "answers") {
      const pending = await readPending();
      if (!pending.available) return reject(pending.error, 502);
      const request = pending.requests.find((r) => String(r.requestId).toLowerCase() === body.requestId.toLowerCase());
      if (!request) return reject("no pending request with that requestId", 409);
      if (request.toolName !== "AskUserQuestion") return reject("answers only apply to AskUserQuestion requests");
    }
    return action(() => answerRequest(body.requestId, answer.value));
  }
  if (!isPid(body.pid)) return reject("pid must be a positive integer");
  if (seg[2] === "jump") return action(() => jumpToPid(body.pid));
  if (typeof body.text !== "string" || !body.text.trim()) return reject("text must be a non-empty string");
  return action(() => sendToPid(body.pid, body.text));
}

async function route(req, res, url, ctx) {
  const { cwd, send } = ctx;
  const seg = url.pathname.split("/").filter(Boolean);   // ["api", ...]
  const m = req.method;

  if (ctx.role === "team" && !teamReachable(m, url.pathname)) return send(404, { error: "not found" });

  if (seg[1] === "ping") return send(200, { ok: true });
  if (seg[1] === "state" && m === "GET") return send(200, await stateFor(cwd));
  if (seg[1] === "chain") return chainRoute(req, url, seg, ctx);
  if (seg[1] === "herd") return herdRoute(req, url, seg, ctx);
  if (seg[1] === "ask") return askRoute(req, url, seg, ctx);
  if (seg[1] === "health" && m === "GET" && !seg[2]) return send(200, await ctx.health());
  if (seg[1] === "findings" && m === "GET" && !seg[2]) return send(200, ctx.findings({ force: url.searchParams.get("refresh") === "1" }));
  if (seg[1] === "work" && m === "GET" && !seg[2]) {
    return send(200, ctx.role === "team" ? await ctx.board.board() : { ...(await ctx.work()), dismissed: readDismissed(), teamActions: readTeamActions() });
  }
  if (seg[1] === "work" && seg[2] === "dismissed" && m === "POST" && !seg[3]) {
    const body = await readJsonBody(req);
    if (!body || typeof body.items !== "object" || Array.isArray(body.items)) return send(400, { error: "items must be an object of key: ms" });
    try { return send(200, { dismissed: setDismissed(body.items) }); } catch (e) { return storeUnavailable(send, e); }
  }
  if (seg[1] === "work" && seg[2] === "action" && m === "POST" && !seg[3]) {
    const parsed = await readJsonObject(req);
    if (parsed.error) return send(400, { ok: false, error: parsed.error });
    const r = await runWorkAction(cwd, parsed.body, ctx.role);
    if (ctx.role === "team" && (r.status === 200 || r.status === 409)) logTeamAction({ who: parsed.body.who, from: req.socket.remoteAddress, action: "work", run: `${parsed.body.source}/${parsed.body.action}`, text: parsed.body.arg });
    if (r.status === 200 || r.status === 409) await ctx.work.renew();
    return send(r.status, r.body);
  }

  if (seg[1] === "stash" && seg[2]) {
    const name = decodeURIComponent(seg[2]);
    if (!SLUG.test(name)) return send(400, { error: `bad stash name: ${name}` });
    const store = url.searchParams.get("store");
    if (store && !(await runEngram(cwd, ["stash", "ls", "--all", "--json"])).some((x) => x.store === store)) return send(404, { error: `no stash store ${store}` });
    const storeArgs = store ? [`--stash-dir=${store}`] : [];
    if (m === "GET" && !seg[3]) {
      const s = (await runEngram(cwd, ["stash", "ls", "--json", ...storeArgs])).find((x) => x.name === name);
      return s ? send(200, s) : send(404, { error: `no stashed torch ${name}` });
    }
    if (m === "POST" && seg[3] === "pop") {
      const p = await writeEngram(cwd, ["resume", "--json", ...storeArgs, name]);
      return p.ok ? send(200, { name: p.name, title: p.title, body: p.body }) : send(404, { error: `no stashed torch ${name}` });
    }
    if (m === "POST" && seg[3] === "title") {
      const b = await readJsonBody(req);
      const title = String(b.title || "").trim();
      if (!title) return send(400, { error: "no title" });
      const r = await writeEngram(cwd, ["stash", "rename", "--json", ...storeArgs, `--title=${title}`, name]);
      return r.ok ? send(200, { ok: true, name: r.name, title: r.title }) : send(404, { error: `no stashed torch ${name}` });
    }
  }

  return send(404, { error: `no route for ${m} ${url.pathname}` });
}

export function serve({ cwd = process.cwd(), port = 0, bind = "127.0.0.1", hosts = [], alwaysOn = false, token = randomBytes(16).toString("hex"), team = null, onListen } = {}) {
  warmGlobalStoreDir();
  if (team) {
    const refused = refuseBind(team.bind);
    if (refused) throw new Error(refused);
  }
  const idleMs = Number(process.env.ENGRAM_DASHBOARD_TIMEOUT_MS) || dashboardConfig(cwd).idle_timeout_ms || DASHBOARD_DEFAULTS.idle_timeout_ms;
  const always = alwaysOn || Boolean(team);
  const teamLoopback = team && (team.bind === "127.0.0.1" || team.bind === "::1" || team.bind === "localhost");
  const allowedHosts = {
    admin: new Set(["127.0.0.1", "localhost", bind, ...hosts]),
    team: team ? new Set([team.bind, ...(teamLoopback ? ["127.0.0.1", "localhost"] : []), ...(team.hosts || [])]) : new Set(),
  };
  let lastSeen = Date.now();
  const pages = {};
  const work = cachedWork(cwd, WORK_FRESH_MS);
  work.refresh();
  const board = createBoard(work, (w) => globalThis.EngramVocabulary.overlayDeclared((w?.providers ?? []).map((p) => p?.vocabulary)));
  const findings = cachedFindings(cwd, { keepWarm: true });
  findings.refresh();
  const herd = cachedHerdReads();
  let healthCache = null, healthPending = null;
  const health = () => {
    if (healthCache && Date.now() - healthCache.at < HEALTH_FRESH_MS) return healthCache;
    return healthPending ??= healthReport(cwd)
      .then((h) => { healthCache = h; return h; })
      .finally(() => { healthPending = null; });
  };

  const handle = (req, res, role) => {
    if (role === "admin") lastSeen = Date.now();
    const send = (code, obj) => {
      res.writeHead(code, { ...headersFor(role), "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(role === "team" ? scrubTree(obj) : obj));
    };

    // The token below is the gate; these close DNS-rebinding and drive-by-POST in front of it.
    const rawHost = String(req.headers.host || "");
    const host = role === "team" ? rawHost.replace(/:\d+$/, "").replace(/^\[|\]$/g, "") : rawHost.split(":")[0];
    if (!allowedHosts[role].has(host)) return send(403, { error: "forbidden host" });
    const origin = req.headers.origin;
    if (origin && origin !== `http://${req.headers.host}`) return send(403, { error: "forbidden origin" });

    let url;
    try { url = new URL(req.url, "http://127.0.0.1"); }
    catch (e) { if (e?.code === "ERR_INVALID_URL") return send(400, { error: "bad request url" }); throw e; }

    if (url.pathname === "/" || url.pathname === "/index.html") {
      const hasFindings = role === "admin" && commandProviders(cwd, "findings").length > 0;
      const asking = askConfig(cwd).enabled;
      const pageKey = `${role}:${hasFindings}:${asking}`;
      const respond = (page) => {
        pages[pageKey] = page;
        res.writeHead(200, { ...headersFor(role), ...(role === "team" ? { "content-security-policy": page.csp } : {}), "content-type": "text/html; charset=utf-8" });
        res.end(page.html);
      };
      if (pages[pageKey]) return respond(pages[pageKey]);
      try { return respond(renderApp({ findings: hasFindings, role, ask: asking })); }
      catch (e) { if (!res.headersSent) send(500, { error: e.message }); return; }
    }
    if (!url.pathname.startsWith("/api/")) return send(404, { error: "not found" });
    if (role === "admin" && req.headers["x-engram-token"] !== token) return send(403, { error: "bad or missing session token" });

    Promise.resolve(route(req, res, url, { cwd, send, work, board, health, findings, herd, role }))
      .catch((e) => { if (!res.headersSent) send(500, { error: e.message }); });
  };

  const listener = (role) => createServer((req, res) => {
    try { handle(req, res, role); }
    catch {
      if (!res.headersSent) {
        res.writeHead(500, { ...headersFor(role), "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "server error" }));
      } else res.end();
    }
  });
  const server = listener("admin");
  const teamServer = team ? listener("team") : null;
  if (teamServer) {
    server.team = teamServer;
    server.once("close", () => { teamServer.closeAllConnections(); teamServer.close(); });
  }
  server.lastSeen = () => lastSeen;

  if (!always) {
    const idle = setInterval(() => {
      if (Date.now() - lastSeen > idleMs) { clearInterval(idle); server.close(() => process.exit(0)); }
    }, Math.max(1000, Math.min(5000, Math.floor(idleMs / 2))));
    idle.unref?.();
  }

  process.on("SIGINT", () => { teamServer?.close(); server.close(() => process.exit(0)); });
  server.on("error", (e) => { console.error(`engram dashboard: ${e.message}`); process.exit(1); });
  teamServer?.on("error", (e) => { console.error(`engram dashboard team listener: ${e.message}`); process.exit(1); });
  let pendingListens = teamServer ? 2 : 1;
  const listening = () => {
    if (--pendingListens) return;
    onListen?.({
      port: server.address().port, token, idleMs: always ? null : idleMs,
      ...(teamServer ? { team: { port: teamServer.address().port, bind: team.bind } } : {}),
    });
  };
  server.listen(port, bind, listening);
  teamServer?.listen(team.port ?? 4748, team.bind, listening);
  return server;
}

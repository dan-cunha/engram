(function (root) {
  var MIN_OPACITY = 0.4;
  var PIP_CAP = 8;
  var STOPPED_RUN = { blocked: 1, closed: 1, dead: 1, stopped: 1 };

  function vocabOf(vocab) { return vocab || root.EngramVocabulary.defaults; }

  function text(v) { return typeof v === "string" && v.trim() !== "" ? v : null; }
  function obj(v) { return v && typeof v === "object" && !Array.isArray(v) ? v : null; }
  function list(v) { return Array.isArray(v) ? v : []; }

  function tidyAction(a) {
    a = obj(a);
    return a && text(a.action) && text(a.arg) ? { action: a.action, arg: a.arg } : null;
  }

  function tidyMove(a) {
    var m = tidyAction(a);
    if (m && text(a.col)) m.col = a.col;
    if (m && text(a.text)) m.text = a.text;
    return m;
  }

  function tidyStage(s) {
    s = obj(s);
    if (!s || !text(s.key)) return null;
    var states = list(s.states).map(function (st) { st = obj(st); return st && text(st.key) ? { key: st.key, label: text(st.label) || st.key, finished: st.finished === true } : null; }).filter(Boolean);
    if (!states.length) return null;
    return { key: s.key, label: text(s.label) || s.key, states: states, move: tidyMove(s.move), requeue: tidyAction(s.requeue) };
  }

  function tidyCapacity(c) {
    c = obj(c);
    if (!c) return null;
    var n = function (v) { return typeof v === "number" && isFinite(v) ? v : null; };
    return {
      running: n(c.running), max: n(c.max), paused: c.paused === true,
      columns: list(c.columns).map(function (k) { k = obj(k); return k && text(k.stage) ? { stage: k.stage, label: text(k.label) || k.stage, running: n(k.running), max: n(k.max) } : null; }).filter(Boolean),
      holds: list(c.holds).map(function (h) { h = obj(h); return h && text(h.resource) ? { resource: h.resource, name: h.resource.split(":")[0], card: text(h.card) || "" } : null; }).filter(Boolean),
      lastPoll: text(c.lastPoll), nextPoll: text(c.nextPoll),
    };
  }

  function parseBoard(raw) {
    raw = obj(raw);
    if (!raw) return null;
    var stages = list(raw.stages).map(tidyStage).filter(Boolean);
    if (!stages.length) return null;
    var poller = obj(raw.poller);
    return {
      stages: stages,
      cards: text(raw.cards),
      owners: list(raw.owners).map(function (o) { o = obj(o); return o && text(o.key) ? { key: o.key, label: text(o.label) || o.key } : null; }).filter(Boolean),
      vulnStages: list(raw.vulnStages).map(function (s) { s = obj(s); return s && text(s.key) ? { key: s.key, label: text(s.label) || s.key } : null; }).filter(Boolean),
      capacity: tidyCapacity(raw.capacity),
      poller: poller ? { pause: tidyAction(poller.pause), resume: tidyAction(poller.resume) } : null,
    };
  }

  function columns(board) {
    var out = [];
    board.stages.forEach(function (st) {
      st.states.forEach(function (state, i) {
        out.push({ stage: st.key, state: state.key, key: st.key + "/" + state.key, label: state.label, stageLabel: st.label, first: i === 0, count: st.states.length });
      });
    });
    return out;
  }

  var TONES = { good: 1, bad: 1, warn: 1, muted: 1 };

  function tidyChip(c) {
    c = obj(c);
    return c && text(c.label) ? { label: c.label, tone: TONES[c.tone] ? c.tone : "muted" } : null;
  }

  function agentPhaseKeys(vocab) { return Object.keys(vocabOf(vocab).data.reviewAgentPhases); }

  function placeOf(raw, vocab) {
    raw = obj(raw);
    if (!raw || !text(raw.stage)) return null;
    var since = typeof raw.since === "number" ? raw.since : Date.parse(raw.since);
    var out = { stage: raw.stage, state: text(raw.state) || "", needs: raw.needs === true, since: since, reason: text(raw.reason) };
    var phaseKeys = agentPhaseKeys(vocab);
    var sh = list(raw.reviewAgent).filter(function (k) { return phaseKeys.indexOf(k) >= 0; });
    if (sh.length) out.reviewAgent = sh;
    var chip = tidyChip(raw.chip);
    if (chip) out.chip = chip;
    if (text(raw.owner)) out.owner = raw.owner;
    var hand = obj(raw.handoff), handAt = hand ? timeOf(hand.at) : NaN;
    if (isFinite(handAt)) out.handoff = { at: handAt, url: text(hand.url) };
    return out;
  }

  function timeOf(v) {
    var t = typeof v === "number" ? v : Date.parse(v);
    return isFinite(t) ? t : NaN;
  }

  function tidyPhase(p) {
    p = obj(p);
    if (!p || !text(p.phase)) return null;
    return { phase: p.phase, label: text(p.label) || p.phase, chip: text(p.chip), detail: text(p.detail), reason: text(p.reason), needs: p.needs === true, tone: TONES[p.tone] ? p.tone : "muted", at: timeOf(p.at), url: text(p.url) };
  }

  function tidyStep(s, phaseKeys) {
    s = obj(s);
    if (!s || !text(s.key) || !text(s.label)) return null;
    var state = s.state === "done" || s.state === "flag" || s.state === "stale" ? s.state : "todo";
    return { key: s.key, track: phaseKeys.indexOf(s.track) >= 0 ? s.track : phaseKeys[0], label: s.label, at: timeOf(s.at), url: text(s.url), state: state };
  }

  function reviewAgentOf(card, vocab) {
    var sh = obj(card && card.reviewAgent), phaseKeys = agentPhaseKeys(vocab);
    if (!sh) return null;
    var phases = {};
    phaseKeys.forEach(function (k) { var p = tidyPhase(sh[k]); if (p) phases[k] = p; });
    var steps = list(sh.steps).map(function (s) { return tidyStep(s, phaseKeys); }).filter(Boolean);
    return Object.keys(phases).length || steps.length ? { phases: phases, steps: steps } : null;
  }

  function reviewAgentPhase(card, place, vocab) {
    var sh = reviewAgentOf(card, vocab);
    return sh && place && place.owner === vocabOf(vocab).data.reviewAgentOwner && Object.prototype.hasOwnProperty.call(sh.phases, place.stage) ? sh.phases[place.stage] : null;
  }

  // The reason box on a card face: none when a chip carries the state (its tooltip holds the reason), else the place's own reason.
  function faceReason(card, place, vocab) {
    return chipOf(card, place, vocab) ? "" : (place && place.reason) || "";
  }

  function handoffOf(place, fmt, vocab) {
    var v = vocabOf(vocab).data, h = place && place.owner === v.handoffOwner && place.stage === v.handoffStage ? place.handoff : null;
    if (!h) return null;
    var when = typeof fmt === "function" ? fmt(h.at) : new Date(h.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    return { label: "From " + v.reviewAgentName + " \u00b7 " + when, short: "\u21b3 " + when, title: v.handoffTitle, at: h.at, url: h.url };
  }

  // The one chip a card face shows: the review agent's phase while its column holds the card, else the place's own chip. Muted turns warn when the card needs you.
  function chipOf(card, place, vocab) {
    var ph = reviewAgentPhase(card, place, vocab), c = ph ? { label: ph.chip || ph.label, tone: ph.tone, needs: ph.needs, title: ph.reason && ph.reason !== ph.label ? ph.label + " \u2014 " + ph.reason : ph.detail ? ph.label + " \u2014 " + ph.detail : ph.label } : null;
    if (!c && place && place.chip) c = { label: place.chip.label, tone: place.chip.tone, needs: false, title: place.reason || place.chip.label };
    return c ? { label: c.label, tone: c.tone === "muted" && c.needs ? "warn" : c.tone, title: c.title } : null;
  }

  function cellKey(board, place) {
    if (!place) return null;
    var st = board.stages.filter(function (s) { return s.key === place.stage; })[0];
    if (!st || !st.states.some(function (s) { return s.key === place.state; })) return null;
    return place.stage + "/" + place.state;
  }

  function dayStart(now) {
    var d = new Date(now);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  }

  function nextDayStart(now) {
    var d = new Date(now);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
  }

  function isFinished(board, place) {
    if (!place || place.needs) return false;
    var st = board.stages.filter(function (s) { return s.key === place.stage; })[0];
    return !!st && st.states.some(function (s) { return s.key === place.state && s.finished; });
  }

  function fadeOf(board, place, now) {
    if (!isFinished(board, place)) return { show: true, opacity: 1 };
    if (!isFinite(place.since)) return { show: false, opacity: 0 };
    if (place.since < dayStart(now)) return { show: false, opacity: 0 };
    var span = nextDayStart(now) - place.since;
    var frac = span > 0 ? Math.min(1, Math.max(0, (now - place.since) / span)) : 1;
    return { show: true, opacity: Math.round((1 - (1 - MIN_OPACITY) * frac) * 100) / 100 };
  }

  function bySince(a, b) {
    var x = isFinite(a.place.since) ? a.place.since : 0, y = isFinite(b.place.since) ? b.place.since : 0;
    return y - x || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  }

  // cards: [{ key, place }]. Cards with no usable place, or a place outside the board's columns, land in other.
  function laneFor(board, place) {
    if (place.needs) return "needs";
    var owned = list(board.owners).some(function (o) { return o.key === place.owner; });
    return owned ? "own:" + place.owner : "flow";
  }

  // Needs you stays one row for every owner; the rest split by owner when the board declares owners, else one flow row.
  function layout(board, cards, now) {
    var out = { needs: {}, flow: {}, own: {}, other: [], dropped: 0, opacity: {} };
    list(board.owners).forEach(function (o) { out.own[o.key] = {}; });
    cards.forEach(function (c) {
      var place = c.place, col = cellKey(board, place);
      if (!col) { out.other.push(c); return; }
      var fade = fadeOf(board, place, now);
      if (!fade.show) { out.dropped++; return; }
      out.opacity[c.key] = fade.opacity;
      var which = laneFor(board, place);
      var lane = which === "needs" ? out.needs : which === "flow" ? out.flow : out.own[place.owner];
      (lane[col] || (lane[col] = [])).push(c);
    });
    [out.needs, out.flow].concat(Object.keys(out.own).map(function (k) { return out.own[k]; })).forEach(function (lane) { Object.keys(lane).forEach(function (k) { lane[k].sort(bySince); }); });
    return out;
  }

  function vulnColumn(board, place) {
    if (!place) return null;
    var keys = board.vulnStages.map(function (s) { return s.key; });
    return [place.state, place.stage].filter(function (k) { return k && keys.indexOf(k) >= 0; })[0] || null;
  }

  function vulnLayout(board, groups) {
    var out = { cols: {}, other: [] };
    groups.forEach(function (g) {
      var col = vulnColumn(board, g.place);
      if (!col) { out.other.push(g); return; }
      (out.cols[col] || (out.cols[col] = [])).push(g);
    });
    return out;
  }

  function fillArg(template, key) { return String(template).replace(/\{key\}/g, key); }

  function destination(arg, fallback) {
    var i = String(arg).indexOf("=");
    var d = i >= 0 ? String(arg).slice(i + 1).trim() : "";
    return d || fallback;
  }

  // rows: [{ kind, status, at, chainState }]; only a stage's latest row that stopped without finishing may be requeued.
  function requeueRefusal(card, stage, vocab) {
    var rows = list(card.rows).filter(function (r) { return r && r.kind === stage.key; });
    var row = rows.sort(function (a, b) { return (b.at || 0) - (a.at || 0); })[0];
    if (!row) return card.key + " has no " + stage.label + " run to requeue";
    var v = vocabOf(vocab);
    var stopped = v.isStoppedRun(row.status) || (!v.isFinishedRun(row.status) && STOPPED_RUN[row.chainState]);
    return stopped ? null : "Only a " + stage.label + " run that stopped without finishing can be requeued; the latest is " + (row.status || "unknown");
  }

  function movePlan(stage, card) {
    return { ok: true, kind: "move", action: stage.move.action, arg: fillArg(stage.move.arg, card.key), text: stage.move.text ? fillArg(stage.move.text, card.key) : "Move " + card.key + " to " + destination(stage.move.arg, stage.label) + "?" };
  }

  // target: { stage } for a stage header, { col } for a state column.
  function dropPlan(board, card, target, vocab) {
    var place = card && card.place;
    if (!place || !card.key) return { ok: false, reason: "That card is not on the board" };
    if (target && target.stage) {
      var st = board.stages.filter(function (s) { return s.key === target.stage; })[0];
      if (!st) return { ok: false, reason: "Unknown stage" };
      if (!st.move) return { ok: false, reason: st.label + " has no move action" };
      return movePlan(st, card);
    }
    var col = columns(board).filter(function (c) { return c.key === (target && target.col); })[0];
    if (!col) return { ok: false, reason: "Drop on a stage header or its first column" };
    var landing = board.stages.filter(function (s) { return s.key === col.stage && s.move && s.move.col === col.state; })[0];
    if (landing) return movePlan(landing, card);
    if (!col.first) return { ok: false, reason: "Drop on the stage header or its first column to move, or on " + col.stageLabel + " " + col.label + " only when it is the first column" };
    var stage = board.stages.filter(function (s) { return s.key === col.stage; })[0];
    var refusal = null;
    if (!stage.requeue) refusal = stage.label + " cannot be requeued";
    else if (cellKey(board, place) === col.key) refusal = card.key + " is already in " + col.stageLabel + " " + col.label;
    else refusal = requeueRefusal(card, stage, vocab);
    if (!refusal) return { ok: true, kind: "requeue", action: stage.requeue.action, arg: fillArg(stage.requeue.arg, card.key), text: "Requeue " + card.key + " for " + stage.label + "?" };
    if (place.stage !== stage.key && stage.move) return movePlan(stage, card);
    return { ok: false, reason: refusal };
  }

  function age(since, now) {
    if (!isFinite(since)) return "";
    var s = Math.max(0, (now - since) / 1000);
    if (s < 60) return "now";
    if (s < 3600) return Math.floor(s / 60) + "m";
    if (s < 86400) return Math.floor(s / 3600) + "h";
    return Math.floor(s / 86400) + "d";
  }

  function pipClass(genState, runState, isLast, vocab) {
    if (genState === "opener") return null;
    if (genState === "running") return "run";
    if (genState === "blocked") return "block";
    if (genState === "done") return "done";
    if (vocabOf(vocab).isFailedGeneration(genState)) return "fail";
    if (isLast && runState === "dead") return "fail";
    return "past";
  }

  function pipWindow(pips, max) {
    pips = list(pips);
    var cap = max > 0 ? max : PIP_CAP;
    return pips.length > cap ? { hidden: pips.length - cap, shown: pips.slice(pips.length - cap) } : { hidden: 0, shown: pips };
  }

  // FNV-1a, so a project keeps its hue on every load.
  function projectHue(slug) {
    var h = 2166136261, s = String(slug == null ? "" : slug);
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
    return h % 360;
  }

  var CHAIN_STAGE = "chains";
  var CHAIN_STATES = [
    { key: "running", label: "Running" },
    { key: "stopped", label: "Stopped", finished: true },
    { key: "done", label: "Done today", finished: true },
  ];

  // A chain run's column and whether it waits on a person: blocked and dead runs need you, a waiting run needs you in whatever column it sits.
  function chainPlacement(run) {
    run = obj(run) || {};
    var p;
    if (run.state === "live") p = { state: "running" };
    else if (run.state === "blocked") p = { state: "running", needs: true, reason: text(run.question) ? "Blocked: " + run.question : "Blocked" };
    else if (run.state === "stopped" || run.state === "closed") p = { state: "stopped" };
    else if (run.state === "done" || (run.state === "ended" && run.ended)) p = { state: "done" };
    else p = { state: "stopped", needs: true, reason: "Driver died" };
    return run.waiting === true && !p.needs ? { state: p.state, needs: true, reason: "Waiting on you" } : p;
  }

  function chainBoard() {
    return parseBoard({ cards: "runs", stages: [{ key: CHAIN_STAGE, label: "Chains", states: CHAIN_STATES }] });
  }

  // The cell of a board where a run that needs you sits: the stage named by hint, else the first, in its running column if it has one, else its first.
  function chainNeedsCell(board, hint) {
    var st = board.stages.filter(function (s) { return s.key === hint; })[0] || board.stages[0];
    var state = st.states.filter(function (s) { return s.key === "running"; })[0] || st.states[0];
    return { stage: st.key, state: state.key };
  }

  function runCards(board) { return !!board && board.cards === "runs"; }

  function canDrop(board) {
    return !!board && board.stages.some(function (s) { return !!(s.move || s.requeue); });
  }

  function visible(board, place, now) {
    return !!cellKey(board, place) && fadeOf(board, place, now).show;
  }

  // On a run-card board a blocked run sits in its running column but waits on a person, so it counts as needs-you only.
  function running(board, place, live) {
    if (runCards(board) && place.needs) return false;
    return place.state === "running" || !!live;
  }

  function edgeOf(place, facts) {
    facts = facts || {};
    if (facts.failed) return "failed";
    if (place && place.needs) return "needs";
    if ((place && place.state === "running") || facts.running) return "running";
    return "";
  }

  function mineOf(card) {
    return list(card && card.people).some(function (p) { return p && p.role === "Assignee" && p.me === true; });
  }

  function assigneeNames(card) {
    return list(card && card.people).filter(function (p) { return p && p.role === "Assignee" && text(p.name); }).map(function (p) { return p.name; });
  }

  function repoOf(card, vocab) {
    var v = vocabOf(vocab);
    var repos = list(card && card.children).map(function (c) { return c && typeof c.key === "string" ? v.reviewRepo(c.key) : null; }).filter(function (r) { return r !== null; });
    return repos.length ? repos[0] : "";
  }

  function mrIid(card, vocab) {
    var v = vocabOf(vocab);
    var kids = list(card && card.children).filter(function (c) { return c && v.reviewNumber(c.key) !== null; });
    var open = kids.filter(function (c) { return !v.isReviewClosed(c.status); })[0] || kids[0];
    return open ? v.reviewNumber(open.key) : "";
  }

  // f: { kind, mine, repo, vital }; e: the entry's { kind, mine, repo, needs, running }.
  function passes(f, e) {
    if (f.kind && f.kind !== "all" && f.kind !== e.kind) return false;
    if (f.mine && !e.mine) return false;
    if (f.repo && f.repo !== e.repo) return false;
    if (f.vital === "needs" && !e.needs) return false;
    if (f.vital === "running" && !e.running) return false;
    return true;
  }

  function pollerState(capacity, vocab) {
    if (!capacity) return null;
    var words = vocabOf(vocab).data.pollerWords;
    return { paused: capacity.paused, label: capacity.paused ? words.paused : words.live, lastPoll: Date.parse(capacity.lastPoll), nextPoll: Date.parse(capacity.nextPoll) };
  }

  root.EngramBoard = {
    parseBoard: parseBoard, columns: columns, placeOf: placeOf, cellKey: cellKey, reviewAgentOf: reviewAgentOf, reviewAgentPhase: reviewAgentPhase, chipOf: chipOf, faceReason: faceReason, handoffOf: handoffOf, layout: layout, vulnColumn: vulnColumn, vulnLayout: vulnLayout,
    dropPlan: dropPlan, fillArg: fillArg, fadeOf: fadeOf, isFinished: isFinished, dayStart: dayStart, nextDayStart: nextDayStart,
    chainStates: CHAIN_STATES, chainStage: CHAIN_STAGE, chainPlacement: chainPlacement, chainBoard: chainBoard, chainNeedsCell: chainNeedsCell,
    age: age, pipClass: pipClass, pipWindow: pipWindow, projectHue: projectHue, runCards: runCards, canDrop: canDrop, visible: visible, running: running, edgeOf: edgeOf, mineOf: mineOf, assigneeNames: assigneeNames, repoOf: repoOf, mrIid: mrIid, passes: passes, pollerState: pollerState,
    MIN_OPACITY: MIN_OPACITY,
  };
})(typeof globalThis !== "undefined" ? globalThis : this);

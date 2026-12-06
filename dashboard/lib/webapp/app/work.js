// exports: focusAnswerBox, settleItem, copyBtn, holderOf, keyLink, openRun, paintWork, relatedHtml, runByKey, vocab, workDeclared, pollWork, work, boardCounts, boardState, attachSessions, attachWork, handoffByAbs, viewSessions, viewWork, workLoaded, workReady, WORK_POLL_MS, runTeamAction, boardAction, confirmDrop, runPoller, openNewChain, pickStarter, runVulnAction, selectItem, startChain, toggleVulnMore, drawerClick, dismissKey, dismissGroup, openHandoff, renameHandoff, dropHandoff, dismissWorkPanel, errorDetailHtml, workItems, plainResult
var Work = (function () {
  var PEOPLE = window.EngramPeople;
  var BOARD = window.EngramBoard;
  var VOCABULARY = window.EngramVocabulary;
  var ICON_UNDO = '<svg class="gl" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 14 4 9l5-5M4 9h11a5 5 0 0 1 0 10h-3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  var ICON_LINK = '<svg class="gl" viewBox="0 0 24 24" aria-hidden="true"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
  var ICON_MAX = '<svg class="gl" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  var ICON_MIN = '<svg class="gl" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  var ICON_X = '<svg class="gl" viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  // ---- work ------------------------------------------------------------------
  var work = { data: null, raw: null, error: null, busy: false, at: null, dismissed: {} };
  var WORK_POLL_MS = 60000;

  function nodeRuns(n) {
    return (n.children || []).reduce(function (all, ch) { return all.concat(nodeRuns(ch)); }, n.runs || []);
  }
  function looksBad(r) { var t = runShown(r).tone; return t === "warn" || t === "bad"; }

  // A provider's row can lag its chain run; the run on disk decides whether it is still going.
  var CHAIN_TONE = { good: "good", accent: "good", warn: "warn", bad: "bad", mute: "plain" };
  function runShown(r) {
    var c = r.chain;
    if (c && c.cleared) return { status: r.status, tone: "plain" };
    if (c && r.card_moved && (c.state === "stopped" || c.state === "dead")) return { status: "superseded", tone: "plain" };
    if (!c || r.tone !== "live" || c.state === "live") return { status: r.status, tone: r.tone };
    return { status: "run " + c.state.replace(/-/g, " "), tone: needsYou(c.state) ? "warn" : CHAIN_TONE[tone(c.state)[0]] || "plain" };
  }

  function pollWork() {
    if (work.busy) return;
    work.busy = true;
    api("/api/work").then(function (res) { if (TEAM) { work.raw = res; res = teamWork(res, chain.runs); } work.data = res; work.dismissed = res.dismissed || {}; work.error = null; work.at = Date.now(); if (TEAM) document.title = "engram \u00b7 " + vocab().data.teamTitle; },
      function (e) { work.error = "Could not load work: " + e.message; })
      .then(function () { work.busy = false; settleItem(); paintWork(); });
  }

  // ---- work: every card, run and handoff -----------------------------------------
  var ITEM_GROUPS = [["running", "Running"], ["needs", "Needs you"], ["queued", "Queued"], ["waiting", "Waiting on others"], ["skipped", "Skipped on purpose"], ["todo", "Up next"], ["done", "Done today"], ["superseded", "Superseded today"], ["earlier", "Earlier"]];
  var GROUP_GLYPH = { needs: ["warn", "tri"], running: ["good", "dot"], todo: ["mute", "ring"], queued: ["accent", "clock"], waiting: ["mute", "ring"], skipped: ["mute", "ring"], done: ["good", "check"], superseded: ["mute", "ring"], earlier: ["mute", "check"] };
  var STATE_GLYPH = { dead: ["bad", "x"], stopped: ["mute", "sq"], superseded: ["mute", "ring"], closed: ["mute", "ring"] };
  var QUIET_GROUPS = { waiting: 1, skipped: 1, todo: 1, done: 1, superseded: 1, earlier: 1 };
  var handoffBodies = {};
  var vocabMemo = { src: null, vocab: VOCABULARY.defaults };

  function workDeclared() {
    var src = TEAM ? work.raw : work.data;
    return TEAM ? [src && src.vocabulary] : ((src && src.providers) || []).map(function (p) { return p && p.vocabulary; });
  }

  function vocab() {
    var src = TEAM ? work.raw : work.data;
    if (src !== vocabMemo.src) vocabMemo = { src: src, vocab: VOCABULARY.resolveVocabulary(VOCABULARY.overlayDeclared(workDeclared())) };
    return vocabMemo.vocab;
  }

  function runByKey(k) { return (chain.runs || []).filter(function (r) { return runKey(r) === k; })[0] || null; }
  function runGroup(r) { return runNeeds(r) ? "needs" : r.state === "live" ? "running" : doneGroup(runActive(r)); }
  // A stopped or dead run on a card that has left its rule's statuses no longer needs anyone: it reads superseded.
  function stateOf(state, moved) { return state === "live" ? "running" : moved && (state === "stopped" || state === "dead") ? "superseded" : state; }
  function runTag(r) { return r ? vocab().runKind(plainTitle(r.name || r.heading)) : ""; }
  function isFolded(g) { return ui.folded[g] != null ? !!ui.folded[g] : !!FOLDED_BY_DEFAULT[g]; }
  function doneGroup(t) { return isFinite(t) && new Date(t).toDateString() === new Date().toDateString() ? "done" : "earlier"; }
  function plainResult(t) { return t ? String(t).replace(/\*\*|`/g, "") : ""; }
  function dismissedKeys(x) {
    var keys = [x.key];
    if (x.kind === "run") Object.keys(work.dismissed).forEach(function (k) { if (k !== x.key && k.indexOf("run:") === 0 && RUNS.sameRunKey(k.slice(4), x.key.slice(4))) keys.push(k); });
    return keys;
  }
  function isDismissed(x) { var at = dismissedKeys(x).map(function (k) { return work.dismissed[k]; }).filter(function (v) { return v != null; })[0]; return at != null && x.dismissable && !(x.active > at); }
  function isReview(r) { return vocab().isReviewRun(plainTitle(r.name || r.heading)); }
  function runActive(r) { var t = toMs(r.active); return isFinite(t) ? t : toMs(r.started); }
  function newestMs(list) { return list.reduce(function (m, t) { return isFinite(t) && !(t <= m) ? t : m; }, NaN); }
  function plainTitle(s) { return RUNS.plainTitle(s, vocab()); }
  function workReady() { return !!(S && chain.runs); }
  function workLoaded() { return !!(work.data || work.error); }

  function handoffRun(h) { return RUNS.handoffRunKey(h, chain.runs); }
  function plainGoal(r) { return RUNS.plainGoal(r); }

  function cardItem(p, it, i) {
    var v = vocab(), links = nodeRuns(it), keys = [];
    links.forEach(function (l) { if (l.chain && keys.indexOf(l.chain.key) < 0) keys.push(l.chain.key); });
    if (v.isIssueKey(it.key)) {
      var mention = new RegExp("\\b" + String(it.key).replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\b");
      (chain.runs || []).forEach(function (r) { var k = runKey(r); if (keys.indexOf(k) < 0 && mention.test([r.name, r.heading].join(" "))) keys.push(k); });
    }
    var runs = keys.map(runByKey).filter(Boolean);
    var moved = {};
    links.forEach(function (l) { if (l.chain && l.card_moved) moved[l.chain.key] = true; });
    var mrs = (it.children || []).filter(function (k) { return k.key; });
    // Newest wins: a bad row or a blocked or dead run counts only while no other run on the card has been active since.
    var seen = runs.map(function (r) { return { ref: r, at: runActive(r) }; })
      .concat(links.filter(function (l) { return !l.chain; }).map(function (l) { return { ref: l, at: toMs(l.updated) }; }));
    var current = function (own, t) { return !seen.some(function (s) { return s.ref !== own && s.at > t; }); };
    // A finished run files the card by what it left behind: a QA verdict still owed by a person, a chain still queued, a card with people, or a settled card.
    var settled = v.isSettled(it.status);
    var assignee = (it.people || []).filter(function (p) { return p && p.role === "Assignee"; })[0];
    var elsewhere = !!assignee && assignee.me === false;
    var owed = function (l) { return v.isVerdictRun(l.status) ? !elsewhere && (looksBad(l) || v.verdictOwedByCard(it.status)) : looksBad(l); };
    var active = newestMs(runs.map(runActive).concat(links.map(function (l) { return toMs(l.updated); })));
    var live = runs.some(function (r) { return r.state === "live"; }) || links.some(function (l) { return l.tone === "live" && !l.chain; });
    var queued = links.filter(function (l) { return v.isQueuedRun(l.status) && !l.chain; })[0];
    var latest = links.slice().sort(function (a, b) { return toMs(b.updated) - toMs(a.updated); })[0];
    var group = !settled && links.some(function (l) { return owed(l) && current(l.chain ? runByKey(l.chain.key) : l, toMs(l.updated)); })
      || runs.some(function (r) { return runNeeds(r) && !moved[runKey(r)] && current(r, runActive(r)); }) ? "needs"
      : live ? "running"
      : !links.length ? "todo"
      : settled || !it.status ? doneGroup(active)
      : queued ? "queued"
      : it.skipped ? "skipped"
      : "waiting";
    var newest = runs.slice().sort(function (a, b) { return toMs(b.started) - toMs(a.started); })[0];
    var states = runs.filter(function (r) { return current(r, runActive(r)); }).map(function (r) { return stateOf(r.state, moved[runKey(r)]); });
    var latestRun = runs.slice().sort(function (a, b) { return runActive(b) - runActive(a); })[0];
    var state = !runs.length ? null : live ? "running" : ["blocked", "dead"].filter(function (s) { return states.indexOf(s) >= 0; })[0] || stateOf(latestRun.state, moved[runKey(latestRun)]);
    if (state === "superseded" && (group === "waiting" || group === "done")) group = "superseded";
    var told = runs.filter(function (r) { return r.result; }).sort(function (a, b) { return runActive(b) - runActive(a); })[0];
    var meta = [it.title ? it.key : "", it.status || ""];
    var wait = group === "queued" ? vocab().resourceWait(queued.detail) : null;
    var shown = wait ? "waiting on " + wait.res : group === "queued" ? queuedText(queued) : group === "skipped" ? "Skipped · " + it.skipped : group === "waiting" && latest && v.isNoReviewRun(latest.status) ? it.status + " · no " + v.data.reviewNoun : it.status || "";
    return {
      kind: "card", provider: p.name, key: "card:" + p.name + ":" + (it.key || i), group: group, state: state, card: it, runs: keys,
      review: !!newest && isReview(newest), tag: runTag(newest), started: newest ? toMs(newest.started) : NaN,
      active: active, dismissable: !live && !!links.length, result: told ? plainResult(told.result) : "",
      title: it.title || it.key || "", meta: meta.filter(Boolean).join(" · "), ref: it.title ? it.key : "", status: shown, tone: wait ? "wait" : it.tone, queued: group === "queued" ? queuedText(queued) : "",
      text: [it.key, it.title, it.status].concat(mrs.map(function (c) { return c.key + " " + c.title; }), runs.map(function (r) { return RUNS.projectName(r.slug) + " " + r.goal; })).join(" "),
    };
  }

  function queuedText(l) {
    var kind = vocab().queuedKind(l.label), wait = vocab().resourceWait(l.detail);
    return wait ? kind + " queued, waiting on " + wait.res + " — in use by " + wait.by : kind + " queued" + (l.detail ? " · " + l.detail : "");
  }

  function runItem(r) {
    var k = runKey(r), state = r.state.replace(/-/g, " ");
    var meta = [RUNS.projectName(r.slug), r.state === "done" || r.state === "live" ? "" : state, r.latestGen > 1 ? r.latestGen + " generations" : ""];
    return { kind: "run", key: "run:" + k, group: runGroup(r), state: stateOf(r.state, false), runs: [k], review: isReview(r), started: toMs(r.started), active: runActive(r),
      dismissable: r.state !== "live", result: plainResult(r.result),
      title: RUNS.runTitle(r, vocab()), meta: meta.filter(Boolean).join(" · "), ref: RUNS.projectName(r.slug), status: meta.slice(1).filter(Boolean).join(" · "), text: [RUNS.projectName(r.slug), r.run, r.goal, r.name, r.heading].join(" ") };
  }

  function handoffItem(x) {
    var day = toMs(x.last_verified + "T00:00");
    var finished = RUNS.isFinishedChain(x);
    return { kind: "handoff", key: "handoff:" + x.abs, group: finished ? doneGroup(day) : "todo", abs: x.abs, runs: [], dayOnly: true, dismissable: finished,
      review: vocab().isHandoffReview(x.title), started: day, active: day,
      title: RUNS.handoffTitle(x, vocab()), meta: projectOf(x.store) + " · handoff", ref: projectOf(x.store), status: "handoff", text: x.title + " " + x.store };
  }

  function runCardItem(p, it, i, board, now) {
    if (!BOARD.visible(board, BOARD.placeOf(it.place, vocab()), now)) return null;
    if (it.status !== "handoff") return cardItem(p, it, i);
    var h = handoffByAbs(String(it.key).slice("handoff:".length));
    if (!h) return null;
    var x = handoffItem(h);
    x.provider = p.name; x.card = it;
    return x;
  }

  function workItems() {
    if (!workReady()) return [];
    var out = [], claimed = {}, claimedHandoffs = {}, prov = boardProvider(), board = boardState(), now = Date.now();
    ((work.data && work.data.providers) || []).forEach(function (p) {
      var byRun = p === prov && BOARD.runCards(board);
      (p.items || []).forEach(function (it, i) {
        var x = byRun ? runCardItem(p, it, i, board, now) : cardItem(p, it, i);
        if (!x) return;
        x.runs.forEach(function (k) { claimed[k] = true; });
        if (x.kind === "handoff") claimedHandoffs[x.abs] = true;
        out.push(x);
      });
    });
    (chain.runs || []).forEach(function (r) { if (!claimed[runKey(r)]) out.push(runItem(r)); });
    S.stashIndex.forEach(function (x) { if (!handoffRun(x) && !claimedHandoffs[x.abs]) out.push(handoffItem(x)); });
    var rank = {}, at = function (x) { var t = x.group === "running" ? x.started : x.active; return isFinite(t) ? t : -Infinity; };
    ITEM_GROUPS.forEach(function (g, i) { rank[g[0]] = i; });
    return out.sort(function (a, b) { return rank[a.group] - rank[b.group] || at(b) - at(a) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0); });
  }

  function currentItem() { var k = ui.item; return workItems().filter(function (x) { return x.key === k; })[0] || null; }
  function cardOfRun(key) { return workItems().filter(function (x) { return x.kind === "card" && x.runs.indexOf(key) >= 0; })[0] || null; }
  function holderOf(x) { return x ? (x.kind === "card" ? x : null) : chain.sel ? cardOfRun(chain.sel) : null; }
  function handoffByAbs(abs) { return S.stashIndex.filter(function (x) { return x.abs === abs; })[0] || null; }
  function handoffsOfRun(key) { return key ? S.stashIndex.filter(function (x) { return handoffRun(x) === key; }) : []; }
  function projectOf(store) { return RUNS.projectOf(store); }
  function stashAge(lastVerified) { return daysAgo(lastVerified ? Math.floor((Date.now() - Date.parse(lastVerified)) / 864e5) : null); }

  // The item to focus on: a run-backed card opens its run that needs you, else its live run, else its newest.
  function pickRun(x) {
    var runs = x.runs.map(runByKey).filter(Boolean).sort(function (a, b) { return toMs(b.started) - toMs(a.started); });
    var r = runs.filter(runNeeds)[0] || runs.filter(function (r) { return r.state === "live"; })[0] || runs[0];
    return r ? runKey(r) : null;
  }

  function openRun(key) {
    var holder = cardOfRun(key), switched = TAB !== "work";
    ui.item = holder ? holder.key : "run:" + key;
    ui.drawer = true; ui.handoff = null; ui.newChain = null; ui.renaming = null; ui.stopAsk = null;
    if (switched) go("work");
    selectRun(key);
    syncHash();
    if (switched) render(); else paintWork();
  }

  function selectItem(key) {
    ui.item = key; ui.handoff = null; ui.renaming = null;
    ui.drawer = true; ui.focusBox = false;
    syncHash();
    paintWork();
    var x = currentItem();
    if (x && x.kind === "handoff") loadHandoffBody(handoffByAbs(x.abs));
  }

  function viewWork() {
    return '<div class="work" id="work">'
      + '<div class="board" id="wb" aria-label="Chain board"><div class="bd-banner" id="bd-banner" role="status" hidden></div>'
      + '<div class="bd-drop" id="bd-drop" role="alert" hidden></div>'
      + '<div class="bd-scroll" id="bd-scroll" data-keep><div id="stk"></div><div id="bd-grid"></div><div id="bd-chains"></div><div id="bd-vulns"></div><div id="bd-other"></div><div id="bd-team"></div></div><div class="bd-hint" id="bd-hint" hidden></div></div>'
      + '<div class="scrim" id="scrim" data-dr="close" hidden></div>'
      + '<section class="focus" id="wf" aria-label="Focus"><div class="dr-bar" id="dr-bar" hidden></div><aside class="related" id="wr" aria-label="Related" hidden></aside><div class="wf-other" id="wf-other"></div><div class="ch-slot" id="wf-chain" hidden></div></section></div>';
  }

  function attachWork() {
    paintWork();
    if (herdFeedsWork()) pollHerdSessions(true);
  }

  function viewSessions() {
    return '<div class="sessions" id="sessions"><section class="hd" id="herd" aria-label="Live sessions" data-keep></section></div>';
  }

  function attachSessions() {
    paintHerd();
    pollHerd();
  }

  function chainShown() { return TAB === "work" && !!chain.sel && ui.newChain == null && !ui.handoff; }
  var DOCKED = window.matchMedia("(min-width:901px)");
  function isWide() { return ui.wide === true; }
  function isDocked() { return ui.drawer && !isWide() && DOCKED.matches; }

  // The focus panel shows the run of a run-backed item; any other item (or a closed panel) holds no run.
  function syncRunFocus(x) {
    var want = null;
    if (ui.drawer) {
      if (x) want = x.runs.indexOf(chain.sel) >= 0 ? chain.sel : pickRun(x);
      else if (ui.hashRun) want = chain.sel;
    }
    if (want === chain.sel) return;
    if (want) selectRun(want); else clearRunSel();
  }

  function paintWork() {
    paintVitals();
    var find = $("#find");
    if (find) find.placeholder = vocab().data.searchPlaceholder;
    if (TAB === "findings") return render();
    if (TAB !== "work" || !$("#wb")) return;
    var x = currentItem(), open = ui.drawer;
    syncRunFocus(x);
    var shell = $("#work"), inChain = chainShown();
    shell.classList.toggle("open", open);
    shell.classList.toggle("wide", open && isWide());
    shell.classList.toggle("docked", isDocked());
    $("#scrim").hidden = !open || isDocked();
    $("#wf").inert = !open;
    paintBoard();
    var other = $("#wf-other"), slot = $("#wf-chain");
    other.hidden = inChain;
    slot.hidden = !inChain;
    if (inChain && TEAM) paintTeamRun(slot);
    else if (inChain) {
      var root = chainRootEl();
      if (root.parentNode !== slot) { slot.appendChild(root); restoreChainScroll(); }
      paintAll();
    } else swap(other, ui.newChain != null ? newChainHtml() : ui.handoff ? handoffHtml(handoffByAbs(ui.handoff), true) : focusHtml(x));
    var bar = drawerBarHtml(x);
    $("#dr-bar").hidden = !bar;
    swap($("#dr-bar"), bar);
    var related = chain.sel ? "" : relatedHtml(x);
    $("#wr").hidden = !related;
    swap($("#wr"), related);
  }

  function whoOk(x) { return !ui.who || BOARD.runCards(boardState()) || (x.kind === "card" && PEOPLE.matches(x.card, ui.who)); }
  function whoPicker() {
    var people = PEOPLE.collect(workItems().filter(function (x) { return x.kind === "card"; }).map(function (x) { return x.card; }));
    if (!people.length && !ui.who) return "";
    var current = PEOPLE.resolveWho("who=" + encodeURIComponent(ui.who), "", people).who;
    var known = people.some(function (p) { return p.slug === current; });
    return '<select class="q-who" data-qwho="" aria-label="Show cards for">' + '<option value="">Everyone</option>'
      + (ui.who && !known ? '<option value="' + esc(current) + '" selected>' + esc(current) + "</option>" : "")
      + people.map(function (p) { return '<option value="' + esc(p.slug) + '"' + (p.slug === current ? " selected" : "") + ">" + esc(p.name) + " (" + p.count + ")</option>"; }).join("") + "</select>";
  }
  function shownItems() {
    return workItems().filter(function (x) {
      return whoOk(x) && (!ui.vital || ui.vital === "startup" || x.group === ui.vital) && finds(x.title + " " + x.meta + " " + x.text + " " + (x.result || ""))
        && (findTerm() || x.group !== "earlier") && (findTerm() || ui.showDismissed || !isDismissed(x));
    });
  }

  function otherGroupsHtml(items) {
    return ITEM_GROUPS.map(function (g) {
      var rows = items.filter(function (x) { return x.group === g[0]; });
      if (!rows.length) return "";
      var open = !!findTerm() || !!ui.vital || !isFolded(g[0]);
      var all = !TEAM && open && (g[0] === "done" || g[0] === "superseded") && rows.some(function (x) { return x.dismissable && !isDismissed(x); });
      var head = '<button type="button" class="q-h q-fold" data-qfold="' + g[0] + '" aria-expanded="' + open + '"><span class="q-caret" aria-hidden="true">' + (open ? "▾" : "▸") + "</span>"
        + esc(g[1]) + ' <span class="n">' + rows.length + "</span></button>";
      return '<section class="q-group q-g-' + g[0] + '"><div class="q-hrow">' + head
        + (all ? '<button type="button" class="link q-clear" data-qdismissall="' + g[0] + '">Dismiss all</button>' : "") + "</div>"
        + (open ? rows.map(otherRow).join("") : "") + "</section>";
    }).join("");
  }

  var vulnState = { busy: {}, error: {}, open: {} };

  function vulnTitle() { return work.data.providers.filter(function (p) { return p.vulns; })[0].vulns.title; }

  function vulnGroupText(g) {
    return [g.name, g.title, g.repo, g.severity].concat((g.children || []).map(function (c) { return c.key + " " + c.title + " " + c.status; })).join(" ");
  }

  function vulnRunLinks(g) {
    var seen = {};
    return (g.runs || []).filter(function (r) {
      if (!r.chain || seen[r.chain.key]) return false;
      seen[r.chain.key] = true;
      return true;
    }).map(function (r) {
      return '<button type="button" class="btn v-run" data-ch="run" data-v="' + esc(r.chain.key) + '" data-fk="vr:' + esc(r.chain.key) + '" title="Open this chain run">'
        + glyph(r.chain.state) + esc((r.label || "run") + " · " + r.chain.state.replace(/-/g, " ")) + "</button>";
    }).join("");
  }

  function vulnCard(c) {
    var key = c.url ? '<a class="mono v-key" href="' + esc(c.url) + '" target="_blank" rel="noopener">' + esc(c.key) + "</a>" : '<span class="mono v-key">' + esc(c.key) + "</span>";
    return '<div class="v-card">' + key + '<span class="v-title" title="' + esc(c.title || "") + '">' + esc(c.title || "") + "</span>"
      + '<span class="v-meta">' + (c.status ? '<span class="q-st ' + esc(c.tone || "plain") + '">' + esc(c.status) + "</span>" : "")
      + (c.severity ? '<span class="v-sev">' + esc(c.severity) + "</span>" : "")
      + (c.due ? '<span class="v-due">' + esc(vocab().data.dueLabel) + " " + esc(c.due) + "</span>" : "") + "</span></div>";
  }

  function vulnReviewAgent(g) {
    var s = g.reviewAgent, agent = vocab().data.reviewAgentName;
    if (!s || s.state === "onboarded") return "";
    if (s.state === "mr-open" && s.mr && s.mr.url) return '<p class="muted v-ra">' + esc(agent) + ' onboarding MR open: <a href="' + esc(s.mr.url) + '" target="_blank" rel="noopener">!' + esc(s.mr.iid) + "</a></p>";
    if (s.state === "missing") return '<p class="muted v-ra">Not onboarded to ' + esc(agent) + "</p>";
    return s.error ? '<p class="muted v-ra">' + esc(agent) + " state unavailable: " + esc(s.error) + "</p>" : "";
  }

  function vulnActions(p, g, one) {
    var id = p.name + "|" + g.key, busy = !!vulnState.busy[id];
    var list = Array.isArray(g.actions) ? g.actions : [];
    if (one) list = list.filter(function (a) { return a.action === g.recommended; }).concat(list).slice(0, 1);
    var actions = list.map(function (a) {
      return '<button type="button" class="btn' + (a.action === g.recommended ? " primary" : "") + '" data-vact="' + esc(a.action) + '" data-vsrc="' + esc(p.name) + '" data-vgrp="' + esc(g.key) + '" data-fk="va:' + esc(id + "|" + a.action) + '"'
        + (busy ? " disabled" : "") + ">" + esc(a.label || a.action) + "</button>";
    }).join("");
    return actions ? '<div class="v-actions">' + actions + (busy ? '<span class="muted v-busy">Running…</span>' : "") + "</div>" : "";
  }

  function vulnGroup(p, g, max) {
    var id = p.name + "|" + g.key, err = vulnState.error[id];
    var n = (g.count != null ? g.count : (g.children || []).length);
    return '<section class="v-group' + (g.urgent ? " v-urgent" : "") + '"><div class="v-head"><span class="v-name" title="' + esc(g.repo || g.name) + '">' + esc(g.name || g.title || g.key) + "</span>"
      + '<span class="v-n">' + esc(plural(n, "card")) + "</span>"
      + (g.severity ? '<span class="q-st ' + (g.urgent ? "warn" : "plain") + '">' + esc(g.severity) + "</span>" : "")
      + (g.due ? '<span class="v-due' + (g.urgent ? " v-late" : "") + '">' + esc(vocab().data.dueLabel) + " " + esc(g.due) + "</span>" : "") + "</div>"
      + (vulnRunLinks(g) ? '<div class="v-runs">' + vulnRunLinks(g) + "</div>" : "")
      + vulnReviewAgent(g)
      + vulnActions(p, g)
      + (err ? '<p class="err v-err" role="alert">' + esc(err) + "</p>" : "")
      + vulnChildren(id, g, max) + "</section>";
  }

  function vulnLaneCard(p, g, max) {
    var id = p.name + "|" + g.key, err = vulnState.error[id];
    var n = (g.count != null ? g.count : (g.children || []).length);
    var due = g.due ? vocab().data.dueLabel + " " + g.due : "";
    return '<section class="bd-card bd-vc' + (g.urgent ? " e-needs" : "") + '">'
      + '<div class="bd-kr"><span class="bd-key" title="' + esc(g.repo || g.name) + '">' + esc(g.repo || g.name || g.key) + '</span><span class="bd-tag bd-tag-vuln">' + esc(vocab().data.vulnNoun) + "</span>"
      + (g.severity ? '<span class="bd-meta">' + esc(g.severity) + "</span>" : "") + "</div>"
      + '<div class="bd-title" title="' + esc(g.name || g.title || g.key) + '">' + esc(g.name || g.title || g.key) + "</div>"
      + '<div class="bd-kr"><span class="bd-key">' + esc(plural(n, "card")) + '</span><span class="bd-meta' + (g.urgent ? " v-late" : "") + '">' + esc(due) + "</span></div>"
      + (vulnRunLinks(g) ? '<div class="v-runs">' + vulnRunLinks(g) + "</div>" : "")
      + vulnReviewAgent(g)
      + vulnActions(p, g)
      + (err ? '<p class="err v-err" role="alert">' + esc(err) + "</p>" : "")
      + vulnChildren(id, g, max) + "</section>";
  }

  function vulnChildren(id, g, max) {
    var kids = g.children || [], cut = max && !vulnState.open[id] && kids.length > max ? max : kids.length;
    return kids.slice(0, cut).map(vulnCard).join("")
      + (max && kids.length > max ? '<button type="button" class="link v-more" data-vmore="' + esc(id) + '">' + (cut < kids.length ? "Show " + (kids.length - cut) + " more" : "Show fewer") + "</button>" : "");
  }

  function runVulnAction(d) {
    var p = ((work.data && work.data.providers) || []).filter(function (x) { return x.name === d.vsrc && x.vulns; })[0];
    var g = p && (p.vulns.groups || []).filter(function (x) { return x.key === d.vgrp; })[0];
    var a = g && (g.actions || []).filter(function (x) { return x.action === d.vact; })[0];
    if (!a) return;
    var id = p.name + "|" + g.key, label = a.label || a.action;
    var n = g.count != null ? g.count : (g.children || []).length;
    return ask({ title: label + "?", text: label + " for " + (g.repo || g.name) + " (" + plural(n, "card") + ").", yes: label }).then(function (ok) {
      if (!ok || vulnState.busy[id]) return;
      vulnState.busy[id] = true;
      delete vulnState.error[id];
      paintWork();
      return api("/api/work/action", { method: "POST", body: { source: p.name, action: a.action, arg: a.arg } })
        .then(function () { return api("/api/work"); })
        .then(function (res) { work.data = res; work.dismissed = res.dismissed || {}; work.at = Date.now(); toast(label + " done"); },
          function (e) { vulnState.error[id] = e.message; })
        .then(function () { delete vulnState.busy[id]; paintWork(); });
    });
  }

  function dismissedNote() {
    if (TEAM) return "";
    var n = workItems().filter(function (x) { return isDismissed(x) && x.group !== "earlier"; }).length;
    if (!n && !ui.showDismissed) return "";
    return '<button type="button" class="link q-all" data-qshowdis>' + (ui.showDismissed ? "Hide dismissed" : "Show " + n + " dismissed") + "</button>";
  }

  function dismiss(items, undo) {
    var body = {};
    items.forEach(function (x) {
      if (!undo) { body[x.key] = isFinite(x.active) ? x.active : Date.now(); work.dismissed[x.key] = body[x.key]; return; }
      dismissedKeys(x).forEach(function (k) { body[k] = null; delete work.dismissed[k]; });
    });
    if (!undo && items.some(function (x) { return x.key === ui.item; })) { ui.item = null; ui.drawer = false; syncHash(); }
    paintWork();
    return api("/api/work/dismissed", { method: "POST", body: { items: body } }).then(function (res) { work.dismissed = res.dismissed || {}; paintWork(); },
      function (e) { toast("Could not save: " + e.message, true); });
  }

  function when(x) {
    var t = x.group === "running" ? x.started : x.active;
    if (!isFinite(t)) return "";
    var s = (Date.now() - t) / 1000, d = new Date(t);
    if (x.dayOnly) return d.toDateString() === new Date().toDateString() ? "today" : d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
    if (s < 60) return "now";
    if (s < 3600) return Math.floor(s / 60) + "m";
    if (s < 86400) return Math.floor(s / 3600) + "h";
    return s < 7 * 86400 ? d.toLocaleDateString(undefined, { weekday: "short" }) : d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  }

  function otherRow(x) {
    var g = STATE_GLYPH[x.state] || GROUP_GLYPH[x.group], at = when(x), quiet = !!QUIET_GROUPS[x.group], hidden = isDismissed(x);
    var tag = STATE_GLYPH[x.state] ? '<span class="q-state s-' + x.state + '">' + (x.state === "dead" ? "died" : x.state) + "</span>" : "";
    var m = /^\[([^\]]{1,14})\]\s*(.+)$/.exec(x.title), title = m ? m[2] : x.title, kind = m ? m[1] : x.tag;
    var tip = [x.title, x.meta, x.status !== x.meta ? x.status : "", x.queued, x.result, at ? new Date(x.group === "running" ? x.started : x.active).toLocaleString() : ""].filter(Boolean).join("\n");
    var x_btn = !x.dismissable || TEAM ? "" : hidden
      ? '<button type="button" class="q-x" data-undismiss="' + esc(x.key) + '" title="Show again" aria-label="Show again">' + ICON_UNDO + "</button>"
      : '<button type="button" class="q-x" data-dismiss="' + esc(x.key) + '" title="Dismiss: hide until it changes" aria-label="Dismiss">×</button>';
    return '<div class="q-item' + (hidden ? " q-hidden" : "") + '"><button type="button" class="q-row q-' + x.group + (x.state ? " q-s-" + x.state : "") + (quiet ? " q-quiet" : "") + '" data-item="' + esc(x.key) + '" data-fk="item:' + esc(x.key) + '" aria-current="' + (x.key === ui.item) + '" title="' + esc(tip) + '">'
      + '<svg class="gl t-' + g[0] + '" viewBox="0 0 12 12" aria-hidden="true">' + SHAPES[g[1]] + "</svg>"
      + '<span class="q-title">' + tag + esc(title) + "</span>"
      + (kind ? '<span class="q-tag">' + esc(kind) + "</span>" : "")
      + '<span class="q-when">' + esc(at) + "</span>"
      + (quiet ? "" : '<span class="q-meta">' + (x.ref ? '<span class="q-ref">' + esc(x.ref) + "</span>" : "")
        + (x.status ? '<span class="q-st ' + esc(x.tone || "plain") + '">' + esc(x.status) + "</span>" : "") + runDots(x) + "</span>")
      + "</button>" + x_btn + "</div>";
  }

  function runDots(x) {
    if (x.kind !== "card" || x.runs.length < 2) return "";
    var runs = sortRuns(x.runs.map(runByKey).filter(Boolean));
    var live = runs.filter(function (r) { return r.state === "live"; }).length;
    var label = runs.length + " runs" + (live ? ", " + live + " live" : "");
    return '<span class="q-runs" title="' + esc(label) + '" aria-label="' + esc(label) + '">' + runs.slice(0, 5).map(function (r) {
      return '<i class="t-' + dotTone(r.state) + (r.state === "live" ? " on" : "") + '"></i>';
    }).join("") + "<b>" + runs.length + "</b></span>";
  }

  function keyLink(n, kind) {
    if (!n || !n.key) return "";
    var a = n.url ? '<a class="mono" href="' + esc(n.url) + '" target="_blank" rel="noopener">' + esc(n.key) + "</a>" : '<span class="mono">' + esc(n.key) + "</span>";
    return '<span class="keycopy">' + a + copyBtn(n.key, kind + " ID", ICON_COPY) + (n.url ? copyBtn(n.url, kind + " link", ICON_LINK) : "") + "</span>";
  }
  function copyBtn(text, what, icon) {
    return '<button type="button" class="ibtn" data-copy="' + esc(text) + '" data-what="' + esc(what) + '" data-fk="copy:' + esc(what) + ":" + esc(text) + '" title="Copy ' + esc(what) + '" aria-label="Copy ' + esc(what) + '">' + icon + "</button>";
  }

  function focusHtml(x) {
    if (!x) return '<div class="blank">Pick a card on the board.</div>';
    if (x.kind === "handoff") return handoffHtml(handoffByAbs(x.abs), false);
    if (x.kind === "card") {
      var c = x.card;
      return '<div class="wf-card"><div class="dp-title"><h2>' + esc(c.title || c.key) + "</h2>" + pillHtml(c.status, c.tone) + "</div>"
        + (c.note ? '<p class="muted">' + esc(c.note) + "</p>" : "")
        + (c.error ? '<p class="err">' + esc(c.error) + "</p>" : "")
        + (x.group === "skipped" ? '<p class="muted">' + esc(x.key.slice(5, x.key.lastIndexOf(":"))) + ' skips this card on purpose: ' + esc(c.skipped) + ".</p>" : "")
        + (x.queued ? '<p class="muted">' + esc(x.queued) + ".</p>" : x.runs.length ? "" : '<p class="muted">No chain run is working on this card.</p>')
        + "</div>";
    }
    return '<div class="blank">Loading…</div>';
  }

  function pillHtml(text, toneName) {
    return text ? '<span class="pill ' + esc(toneName || "plain") + '">' + esc(text) + "</span>" : "";
  }

  function localStash(h) { return S.stashes.filter(function (s) { return s.store === h.store && s.name === h.name; })[0] || null; }
  function stashQuery(h) { return localStash(h) ? "" : "?store=" + encodeURIComponent(h.store); }
  function resumeCommand(h) {
    return localStash(h) || !h.project ? "! engram resume " + h.name : "cd " + JSON.stringify(h.project) + " && engram resume " + h.name;
  }

  function loadHandoffBody(h) {
    if (!h || localStash(h) || handoffBodies[h.abs] != null) return;
    handoffBodies[h.abs] = "";
    api("/api/stash/" + encodeURIComponent(h.name) + stashQuery(h)).then(function (s) { handoffBodies[h.abs] = s.body; paintWork(); },
      function (e) { handoffBodies[h.abs] = null; toast(e.message, true); });
  }

  function handoffHtml(h, back) {
    if (!h) return '<div class="blank">That handoff is gone.</div>';
    var local = localStash(h), body = local ? local.body : handoffBodies[h.abs];
    var renaming = ui.renaming === h.abs, command = resumeCommand(h);
    return '<div class="wf-card">' + (back ? '<button type="button" class="btn" data-handoff="">← Back to the run</button>' : "")
      + '<div class="dp-title">' + (renaming ? '<form class="rename" data-rename-form="' + esc(h.abs) + '"><input type="text" id="f-title" value="' + esc(h.title) + '" aria-label="Handoff name">'
        + '<button class="btn primary" type="submit">Save name</button><button class="btn" type="button" data-rename="">Cancel</button></form>' : "<h2>" + esc(h.title) + "</h2>")
      + '<span class="muted">' + esc(projectOf(h.store)) + " · saved " + esc(stashAge(h.last_verified)) + "</span></div>"
      + '<div class="copyfield"><button type="button" class="cmd mono" data-copy="' + esc(command) + '" data-what="resume command" title="Copy resume command">' + esc(command) + "</button>"
      + '<button class="btn primary" data-copy="' + esc(command) + '" data-what="resume command">Copy resume</button></div>'
      + (renaming ? "" : '<div class="actions"><button class="btn" data-newchain="' + esc(h.abs) + '">Start chain</button><button class="btn" data-rename="' + esc(h.abs) + '">Rename</button><span class="spacer"></span>'
        + '<button class="btn danger" data-drop="' + esc(h.abs) + '">Delete</button></div>')
      + '<div class="md">' + (body == null ? '<p class="muted">Could not read it.</p>' : body ? md(body) : '<p class="muted">Loading…</p>') + "</div></div>";
  }

  function newChainHtml() {
    var h = ui.newChain ? handoffByAbs(ui.newChain) : null, f = ui.chainForm;
    if (ui.newChain && !h) return '<div class="blank">That handoff is gone.</div>';
    var starters = h ? [] : S.starters || [], st = starters.filter(function (x) { return x.name === f.starter; })[0];
    var pick = starters.length ? '<div class="seg" role="group" aria-label="Chain kind">' + starters.concat([{ name: "" }]).map(function (x) {
      return '<button type="button" class="seg-btn" data-ncpick="' + esc(x.name) + '" aria-pressed="' + (x.name === (st ? st.name : "")) + '">' + esc(x.name || "Custom chain") + "</button>";
    }).join("") + "</div>" : "";
    if (st) return '<div class="wf-card"><div class="dp-title"><h2>' + esc(st.name) + "</h2></div>" + pick
      + '<form class="form" data-chain-form="1" autocomplete="off"><label class="field">' + esc(st.input)
      + '<input type="text" id="nc-input" value="' + esc(f.input) + '" placeholder="' + esc(st.placeholder) + '"></label>'
      + (st.fields || []).map(function (x) { return starterField(x, f.fields[x.name]); }).join("")
      + '<div class="actions"><button class="btn primary" type="submit">Start</button><button class="btn" type="button" data-newchain-cancel="1">Cancel</button></div></form></div>';
    return '<div class="wf-card"><div class="dp-title"><h2>New chain</h2><span class="muted mono">' + esc(h ? projectOf(h.store) : S.root) + "</span></div>" + pick
      + '<form class="form" data-chain-form="1" autocomplete="off">'
      + '<label class="field">Done when<small>A condition checkable against the repo or the world. Generations keep running until it holds.</small>'
      + '<textarea id="nc-goal" rows="3">' + esc(f.goal) + "</textarea></label>"
      + '<label class="field">Name <small>Optional. Two to four words.</small><input type="text" id="nc-name" value="' + esc(f.name) + '"></label>'
      + (h ? '<p class="muted">The first generation starts from the handoff ' + esc(quote(h.title)) + ".</p>"
        : '<label class="field">Next<small>The first step the first generation takes.</small><textarea id="nc-next" rows="4">' + esc(f.next) + "</textarea></label>")
      + '<div class="actions"><button class="btn primary" type="submit">Start chain</button><button class="btn" type="button" data-newchain-cancel="1">Cancel</button></div></form></div>';
  }

  function starterField(x, v) {
    if (x.type === "checkbox") return '<label class="check"><input type="checkbox" data-ncfield="' + esc(x.name) + '"' + (v === true ? " checked" : "") + "><span>" + esc(x.label) + "</span></label>";
    return '<label class="field">' + esc(x.label) + ' <small>Optional.</small><input type="text" data-ncfield="' + esc(x.name) + '" value="' + esc(v || "") + '" placeholder="' + esc(x.placeholder) + '"></label>';
  }

  function openNewChain(abs) {
    ui.newChain = abs; ui.handoff = null; ui.renaming = null;
    ui.drawer = true;
    var first = !abs && (S.starters || [])[0];
    ui.chainForm = { goal: "", name: "", next: "", starter: first ? first.name : "", input: "", fields: {} };
    paintWork();
    var g = $(first ? "#nc-input" : "#nc-goal"); if (g) g.focus();
  }

  function pickStarter(name) {
    ui.chainForm.starter = name;
    paintWork();
    var el = $(name ? "#nc-input" : "#nc-goal"); if (el) el.focus();
  }

  function startChain() {
    var f = ui.chainForm, body;
    if (!ui.newChain && f.starter) {
      body = { starter: f.starter, input: f.input.trim(), fields: f.fields };
      if (!body.input) return toast("Paste something to start from", true);
    } else {
      body = { goal: f.goal.trim(), name: f.name.trim() };
      if (ui.newChain) body.handoff = ui.newChain; else body.next = f.next.trim();
      if (!body.goal) return toast("A chain needs a Done-when condition", true);
      if (!ui.newChain && !body.next) return toast("A chain needs a first Next step", true);
    }
    var btn = app.querySelector("[data-chain-form] [type=submit]");
    if (btn) btn.disabled = true;
    return api("/api/chain/new", { method: "POST", body: body }).then(function (res) {
      if (res.command) return commandStarted(res);
      var key = RUNS.runKey(res);
      toast((res.prepared && res.prepared.length ? res.prepared.join(" · ") + " · " : "") + "Chain started (driver pid " + res.pid + ")");
      return api("/api/chain/runs?all=1").then(function (r) {
        chain.runs = sortRuns(r.runs);
        openRun(key);
      });
    }, function (e) { if (btn) btn.disabled = false; toast(e.message, true); });
  }

  function commandStarted(res) {
    toast(res.output.length ? res.output.join(" · ") : "Started " + res.value);
    return Promise.all([api("/api/chain/runs?all=1"), api("/api/work")]).then(function (r) {
      chain.runs = sortRuns(r[0].runs);
      work.data = r[1]; work.at = Date.now();
      ui.newChain = null;
      var card = workItems().filter(function (x) { return x.kind === "card" && x.card.key === res.value; })[0];
      if (card) selectItem(card.key);
      paintWork();
    });
  }

  function peopleHtml(n) {
    var list = (Array.isArray(n.people) ? n.people : []).filter(function (p) { return p && p.name; });
    return list.length ? '<dl class="rel-people">' + list.map(function (p) { return "<div><dt>" + esc(p.role || "") + "</dt><dd>" + esc(p.name) + "</dd></div>"; }).join("") + "</dl>" : "";
  }

  function rel(title, rows, inDetails) {
    if (!rows) return "";
    return inDetails ? detailRow(title, rows) : '<section class="rel"><h3 class="rel-h">' + esc(title) + "</h3>" + rows + "</section>";
  }

  function stepTime(t) {
    return isFinite(t) ? new Date(t).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";
  }

  function stepHtml(s) {
    var label = s.url ? '<a href="' + esc(s.url) + '" target="_blank" rel="noopener">' + esc(s.label) + "</a>" : "<span>" + esc(s.label) + "</span>";
    return '<li class="ra-step ' + s.state + " t-" + esc(s.track) + '">' + label + '<time class="muted">' + esc(stepTime(s.at)) + "</time></li>";
  }

  function reviewAgentHtml(c, inDetails) {
    var sh = BOARD.reviewAgentOf(c, vocab()), v = vocab().data;
    if (!sh) return "";
    var rows = Object.keys(sh.phases).map(function (k) {
      var p = sh.phases[k];
      return '<div class="rel-row ra-phase"><span class="muted">' + esc(v.reviewAgentPhases[k]) + '</span><span class="pill ' + (p.tone === "muted" ? (p.needs ? "warn" : "plain") : p.tone) + '">' + esc(p.label) + "</span>"
        + (p.detail ? '<span class="rel-t">' + esc(p.detail) + "</span>" : "")
        + (p.url ? '<a href="' + esc(p.url) + '" target="_blank" rel="noopener">Open</a>' : "") + "</div>";
    }).join("");
    var strip = sh.steps.length ? '<ol class="ra-strip" aria-label="' + esc(v.reviewAgentName + " timeline") + '">' + sh.steps.map(stepHtml).join("") + "</ol>" : "";
    var body = rows + strip;
    return inDetails ? detailRow(v.reviewAgentName, body) : '<section class="rel rel-ra"><h3 class="rel-h">' + esc(v.reviewAgentName) + "</h3>" + body + "</section>";
  }

  function relatedHtml(x, inDetails, holder) {
    if (!x && !(inDetails && chain.sel)) return "";
    if (holder === undefined) holder = holderOf(x);
    var c = holder && holder.card;
    var out = "";
    var run = inDetails ? selectedRun() : null;
    if (c) {
      var key = inDetails ? '<span class="rel-key">' + keyLink(c, vocab().data.issueNoun) + "</span>" : keyLink(c, vocab().data.issueNoun);
      var title = inDetails && run && c.title === runName(run) ? "" : '<span class="rel-t">' + esc(c.title || "") + "</span>";
      out += rel(vocab().data.cardHeading, '<div class="rel-row">' + key + pillHtml(c.status, c.tone) + title + "</div>" + peopleHtml(c), inDetails);
    }
    if (c && (c.children || []).length) {
      out += rel(vocab().data.reviewsHeading, c.children.map(function (m) {
        return '<div class="rel-row">' + keyLink(m, vocab().data.reviewNoun) + pillHtml(m.status, m.tone) + (m.title && m.title !== c.title ? '<span class="rel-t">' + esc(m.title) + "</span>" : "") + "</div>";
      }).join(""), inDetails);
    }
    out += reviewAgentHtml(c, inDetails);
    var sibs = inDetails && holder ? holder.runs.map(runByKey).filter(Boolean) : [];
    if (sibs.length > 1) {
      out += rel("Runs", sibs.map(function (r) {
        var k = runKey(r);
        return '<button type="button" class="rel-row rel-btn" data-ch="run" data-v="' + esc(k) + '" aria-current="' + (k === chain.sel) + '" title="' + esc(plainGoal(r)) + '">'
          + esc(runName(r) + " · " + r.state.replace(/-/g, " ") + " · " + ago(r.started)) + "</button>";
      }).join(""), inDetails);
    }
    var hs = handoffsOfRun(inDetails ? chain.sel : null);
    if (hs.length) {
      out += rel("Handoff", hs.map(function (h) {
        var command = resumeCommand(h);
        return '<div class="rel-row"><button type="button" class="link rel-t" data-handoff="' + esc(h.abs) + '">' + esc(h.title) + "</button>"
          + '<button type="button" class="btn" data-copy="' + esc(command) + '" data-what="resume command">Copy resume</button></div>';
      }).join(""), inDetails);
    }
    var files = inDetails && chain.sel && chain.detail ? chain.detail.files || [] : [];
    if (files.length) {
      out += rel("Loaded at start", files.map(function (f) {
        return '<button type="button" class="rel-row rel-btn mono" data-ch="file" data-v="' + esc(f) + '">' + esc(f) + "</button>";
      }).join(""), inDetails);
    }
    return out;
  }

  // ---- work: chain board ---------------------------------------------------------------
  var boardMemo = { raw: null, parsed: null };
  var SHAPE_PREFS = "engram-board-shape:v1";
  var DEFAULT_SHAPE = { stages: [4, 3, 1].map(function (n, i) { return { key: "s" + i, states: Array.apply(null, Array(n)).map(function (_, j) { return { key: "c" + j }; }) }; }) };
  var shapeSaved = "";
  var reduceMotion = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : { matches: false };

  function boardProvider() {
    return ((work.data && work.data.providers) || []).filter(function (p) { return p.board; })[0] || null;
  }
  function boardState() {
    var p = boardProvider();
    if (!p) return null;
    if (boardMemo.raw !== p.board) boardMemo = { raw: p.board, parsed: BOARD.parseBoard(p.board) };
    return boardMemo.parsed;
  }

  function cardRows(x) {
    return nodeRuns(x.card).map(function (l) { return { kind: l.kind || "", status: l.status || "", at: toMs(l.updated), chainState: l.chain ? l.chain.state : "" }; });
  }

  function boardEntries() {
    var prov = boardProvider();
    if (!prov || !workReady()) return [];
    return workItems().filter(function (x) { return !!x.card && x.provider === prov.name; }).map(function (x) {
      return { key: x.key, jira: x.card.key, x: x, card: x.card, place: BOARD.placeOf(x.card.place, vocab()), rows: cardRows(x) };
    });
  }

  function cardFacts(x) {
    var runs = x.runs.map(runByKey).filter(Boolean).sort(function (a, b) { return toMs(a.started) - toMs(b.started); });
    var pips = [], cost = 0;
    runs.forEach(function (r, ri) {
      cost += Number(r.cost || 0);
      var gens = r.gens || [];
      gens.forEach(function (g, gi) {
        var cls = BOARD.pipClass(g, r.state, ri === runs.length - 1 && gi === gens.length - 1, vocab());
        if (cls) pips.push({ cls: cls, sep: gi === 0 && ri > 0 });
      });
    });
    var live = runs.some(function (r) { return r.state === "live"; });
    var last = pips[pips.length - 1];
    var failed = x.state === "dead" || (!live && !!last && last.cls === "fail" && x.state !== "superseded");
    return { runs: runs, pips: pips, cost: cost, live: live, running: live, failed: failed };
  }

  function onBoard(x, board, prov, lane) {
    return (!!x.card && !!board && !!prov && x.provider === prov.name && !!BOARD.cellKey(board, BOARD.placeOf(x.card.place, vocab()))) || !!lane[x.key];
  }

  var CHAIN_BOARD = BOARD.chainBoard();

  // Chain runs no card claimed, on a board whose cards are not runs: needing runs join the needs lane, the rest get the chains lane.
  function chainEntries() {
    var board = boardState(), out = [], now = Date.now();
    if (!board || BOARD.runCards(board) || !workReady()) return out;
    workItems().forEach(function (x) {
      var r = x.kind === "run" && !isDismissed(x) ? runByKey(x.runs[0]) : null;
      if (!r) return;
      var pl = BOARD.chainPlacement(r), since = r.state === "live" ? toMs(r.started) : runActive(r);
      var face = BOARD.placeOf({ stage: BOARD.chainStage, state: pl.state, needs: !!pl.needs, since: since, reason: pl.reason });
      if (!BOARD.visible(CHAIN_BOARD, face, now)) return;
      var cell = face.needs ? BOARD.chainNeedsCell(board, runTag(r).toLowerCase()) : null;
      var place = cell ? BOARD.placeOf({ stage: cell.stage, state: cell.state, needs: true, since: since, reason: face.reason }) : face;
      out.push({ key: x.key, jira: "", x: x, card: { key: runKey(r), title: x.title, project: RUNS.projectName(r.slug), children: [] }, place: place, face: { board: CHAIN_BOARD, place: face }, needs: face.needs, live: r.state === "live" });
    });
    return out;
  }

  function chainKeys() {
    var m = {};
    chainEntries().forEach(function (e) { m[e.key] = true; });
    return m;
  }

  function chainPasses(e) {
    return BOARD.passes({ kind: ui.bf.kind, mine: ui.bf.mine, repo: ui.bf.repo, vital: ui.vital }, { kind: BOARD.chainStage, mine: false, repo: "", needs: e.needs, running: !e.needs && e.live })
      && whoOk(e.x) && finds([e.x.title, e.x.text].join(" "));
  }

  function otherPool() {
    var board = boardState(), prov = boardProvider(), lane = chainKeys();
    return workItems().filter(function (x) { return !onBoard(x, board, prov, lane) && whoOk(x) && !isDismissed(x); });
  }

  function otherItems() {
    var board = boardState(), prov = boardProvider(), kind = ui.bf.kind, lane = chainKeys();
    var kindWord = kind === "all" ? "" : kind === "vuln" ? "vuln" : ((board ? board.stages : []).filter(function (s) { return s.key === kind; })[0] || { label: kind }).label.toLowerCase();
    return shownItems().filter(function (x) {
      return !onBoard(x, board, prov, lane) && !ui.bf.mine && !ui.bf.repo && (!kindWord || String(x.tag || "").toLowerCase() === kindWord);
    });
  }

  function boardCounts() {
    var board = boardState(), now = Date.now(), n = { needs: 0, running: 0 };
    boardEntries().forEach(function (e) {
      if (!BOARD.cellKey(board, e.place) || !BOARD.fadeOf(board, e.place, now).show || !whoOk(e.x)) return;
      if (e.place.needs) n.needs++;
      if (BOARD.running(board, e.place, false)) n.running++;
    });
    chainEntries().forEach(function (e) { if (!whoOk(e.x)) return; if (e.needs) n.needs++; else if (e.live) n.running++; });
    otherPool().forEach(function (x) { if (x.group === "needs") n.needs++; else if (x.group === "running") n.running++; });
    return n;
  }

  function vulnEntries() {
    var out = [];
    ((work.data && work.data.providers) || []).forEach(function (p) {
      if (p.vulns) (p.vulns.groups || []).forEach(function (g) { out.push({ key: p.name + "|" + g.key, p: p, g: g, place: BOARD.placeOf(g.place, vocab()) }); });
    });
    return out;
  }

  function vulnPasses(v) {
    var g = v.g;
    var mine = (g.children || []).some(function (c) { return BOARD.mineOf(c); });
    var live = (g.runs || []).some(function (r) { return r.chain && r.chain.state === "live"; });
    return BOARD.passes({ kind: ui.bf.kind, mine: ui.bf.mine, repo: ui.bf.repo, vital: ui.vital }, { kind: "vuln", mine: mine, repo: String(g.repo || g.name || "").split("/").pop(), needs: false, running: live })
      && finds(vulnGroupText(g));
  }

  function cardRepo(card) { return BOARD.runCards(boardState()) ? String(card.project || "") : BOARD.repoOf(card, vocab()); }

  function entryPasses(e) {
    return BOARD.passes({ kind: ui.bf.kind, mine: ui.bf.mine, repo: ui.bf.repo, vital: ui.vital },
      { kind: e.place.stage, mine: BOARD.mineOf(e.card), repo: cardRepo(e.card), needs: e.place.needs, running: BOARD.running(boardState(), e.place, cardFacts(e.x).running) })
      && whoOk(e.x) && finds([e.x.title, e.x.text, e.jira].join(" "));
  }

  // A #run= link opens its card's panel once the board has loaded, or the run on its own when no card holds it.
  function settleItem() {
    if (!workReady() || !workLoaded()) return;
    if (ui.hashRun) {
      ui.hashRun = false;
      if (!ui.item) {
        var key = chain.sel, holder = key ? cardOfRun(key) : null;
        if (holder) ui.item = holder.key;
        else if (key && runByKey(key)) ui.item = "run:" + key;
        else { clearRunSel(); ui.drawer = false; syncHash(); }
      }
    }
    if (ui.item && !currentItem()) { ui.item = null; ui.drawer = false; syncHash(); }
  }

  function closeDrawer() {
    ui.drawer = false; ui.stopAsk = null;
    ui.newChain = null; ui.handoff = null; ui.renaming = null; ui.item = null;
    syncHash();
    paintWork();
  }

  function focusAnswerBox() {
    var el = chain.root && (chain.root.querySelector("#ch-answer") || chain.root.querySelector("#ch-message"));
    ui.focusBox = false;
    if (el) el.focus();
  }

  // ---- board: strip, banner, filters ----
  var SK_BAR = '<i class="sk-bar"></i>';

  function pollerHtml(board, loading) {
    if (BOARD.runCards(board)) return "";
    var vd = vocab().data, w = vd.pollerWords;
    if (loading) return '<span class="bd-slots">' + esc(w.slots) + ' <b>– / –</b></span><span class="bd-poll"><i aria-hidden="true"></i>' + esc(vd.pollerName) + " –</span>";
    var c = board && board.capacity, prov = boardProvider();
    if (!c) return '<span class="muted">No capacity information from this provider</span>';
    var st = BOARD.pollerState(c, vocab());
    var num_ = function (v) { return v == null ? "–" : String(v); };
    var times = [isFinite(st.lastPoll) ? w.polled + " " + ago(st.lastPoll) : "", isFinite(st.nextPoll) ? w.next + " " + clock(st.nextPoll) : ""].filter(Boolean).join(", ");
    var which = st.paused ? "resume" : "pause", a = board.poller && board.poller[which];
    var declared = !prov.actions || !a || prov.actions.indexOf(a.action) >= 0;
    var slots = c.columns.length ? "" : '<span class="bd-slots">' + esc(w.slots) + " <b>" + esc(num_(c.running)) + " / " + esc(num_(c.max)) + "</b></span>";
    return slots
      + '<span class="bd-poll ' + (st.paused ? "paused" : "live") + '"><i aria-hidden="true"></i>' + esc(vd.pollerName) + " " + esc(st.label) + "</span>"
      + (times ? '<span class="muted">' + esc(times) + "</span>" : "")
      + (a ? '<button type="button" class="btn" data-pact="' + which + '"' + (ui.pollerBusy || !declared ? " disabled" : "") + (declared ? "" : ' title="The dashboard config does not declare this action"') + ">" + esc(st.paused ? w.resume : w.pause) + "</button>" : "")
      + (ui.pollerErr ? '<span class="err bd-err" role="alert">' + esc(ui.pollerErr) + "</span>" : "");
  }

  function bannerHtml(board) {
    var c = board.capacity, a = board.poller && board.poller.resume;
    if (!c || !c.paused) return "";
    var vd = vocab().data;
    return "<span>" + esc(vd.pollerName + " " + vd.pollerWords.paused + " — no new runs start until " + vd.pollerWords.resumed) + "</span>" + (a ? '<button type="button" class="btn" data-pact="resume"' + (ui.pollerBusy ? " disabled" : "") + ">" + esc(vd.pollerWords.resume) + "</button>" : "");
  }

  function boardRepos(entries, vulns) {
    var seen = {};
    entries.forEach(function (e) { var r = cardRepo(e.card); if (r) seen[r] = 1; });
    vulns.forEach(function (v) { var r = String(v.g.repo || v.g.name || "").split("/").pop(); if (r) seen[r] = 1; });
    return Object.keys(seen).sort();
  }

  function filterCount() { return (ui.bf.kind !== "all" ? 1 : 0) + (ui.bf.mine ? 1 : 0) + (ui.bf.repo ? 1 : 0) + (ui.who ? 1 : 0); }

  function teamActionsList() { return (work.raw && work.raw.actions) || []; }
  function teamActionsHtml() {
    return teamActionsList().map(function (a, i) { return '<button type="button" class="btn" data-tact="' + i + '">' + esc(a.label || a.action) + "…</button>"; }).join("");
  }

  function runTeamAction(i) {
    var a = teamActionsList()[i], re = null;
    if (!a) return;
    try { re = new RegExp(a.arg); } catch (e) { return; }
    return askText({ title: a.label || a.action, text: "Argument to run it with.", yes: "Run", max: 1024, check: function (v) { return re.test(v) ? "" : "That is not an accepted argument."; } }).then(function (arg) {
      if (arg === null) return;
      return api("/api/work/action", { method: "POST", body: { source: a.source, action: a.action, arg: arg } })
        .then(function () { toast((a.label || a.action) + ": done"); pollWork(); pollRuns(); }, function (e) { toast(e.message, true); });
    });
  }

  function teamStripHtml() {
    var list = (work.data && work.data.teamActions) || [];
    if (TEAM || !list.length) return "";
    var what = function (l) { return l.action === "answer" ? "answered " + l.run + (l.text ? ": " + l.text : "") : "ran " + l.run + (l.text ? " " + l.text : ""); };
    return '<details class="bd-team" data-sec="team"' + (ui.openSections.team ? " open" : "") + '><summary>Team activity <span class="n">' + list.length + "</span></summary><ul>"
      + list.map(function (l) { return '<li title="' + esc(l.from || "") + '"><time>' + esc(clock(l.at)) + "</time> <b>" + esc(l.who || "Someone") + "</b> " + esc(what(l)) + "</li>"; }).join("") + "</ul></details>";
  }

  function menuHtml(board, entries, vulns, sk, chains, loading) {
    var kinds = [["all", "All"]].concat(board ? board.stages.map(function (s) { return [s.key, sk && !sk.labeled ? null : s.label]; }) : []);
    if (vulns.length) kinds.push(["vuln", vulnTitle()]);
    if (chains.length || ui.bf.kind === BOARD.chainStage) kinds.push([BOARD.chainStage, "Chains"]);
    var byRun = BOARD.runCards(board), repos = boardRepos(entries, vulns), off = sk ? " disabled" : "", noun = byRun ? "project" : "repo";
    var views = [["stack", "Stack"], ["board", "Board"]].map(function (v) {
      return '<button type="button" class="seg-btn" data-sview="' + v[0] + '" aria-pressed="' + (ui.view === v[0]) + '">' + v[1] + "</button>";
    }).join("");
    var kindSeg = kinds.map(function (k) {
      return '<button type="button" class="seg-btn" data-bf="kind" data-v="' + esc(k[0]) + '" aria-pressed="' + (ui.bf.kind === k[0]) + '"' + off + ">" + (k[1] == null ? '<i class="sk-bar sk-pill"></i>' : esc(k[1])) + "</button>";
    }).join("");
    var who = byRun ? "" : whoPicker();
    var repo = repos.length || ui.bf.repo ? '<select class="q-who" data-bfrepo="" aria-label="' + esc(noun) + '"><option value="">All ' + esc(noun) + "s</option>" + repos.map(function (r) { return '<option value="' + esc(r) + '"' + (r === ui.bf.repo ? " selected" : "") + ">" + esc(r) + "</option>"; }).join("") + "</select>" : "";
    var poller = TEAM ? "" : pollerHtml(board, loading);
    var stats = S && !TEAM && !loading ? vitalsExtraHtml() : "";
    return '<div class="tb-menu" id="tb-menu" role="group" aria-label="View and filters">'
      + '<div class="tbm-s"><span class="tbm-h">View</span><div class="seg" role="group" aria-label="View">' + views + "</div></div>"
      + '<div class="tbm-s"><span class="tbm-h">Kind</span><div class="seg" role="group" aria-label="Kind">' + kindSeg + "</div></div>"
      + '<div class="tbm-s"><span class="tbm-h">Show</span><div class="tbm-row">'
      + (byRun || TEAM ? "" : '<button type="button" class="btn bd-mine" data-bf="mine" aria-pressed="' + ui.bf.mine + '" title="Cards assigned to you"' + off + ">Mine</button>")
      + who + repo + "</div></div>"
      + (TEAM && teamActionsHtml() ? '<div class="tbm-s"><span class="tbm-h">Actions</span><div class="tbm-row">' + teamActionsHtml() + "</div></div>" : "")
      + (poller ? '<div class="tbm-s"><span class="tbm-h">' + esc(vocab().data.pollerName) + '</span><div class="tbm-row">' + poller + "</div></div>" : "")
      + (stats ? '<div class="tbm-s tbm-stats">' + stats + "</div>" : "") + "</div>";
  }

  function toolsHtml(board, entries, vulns, sk, chains, loading) {
    var n = filterCount();
    return '<div class="tb-menu-wrap"><button type="button" class="btn tb-more" data-menu="1" data-fk="tb:more" aria-haspopup="true" aria-expanded="' + ui.menuOpen + '" aria-controls="tb-menu" title="View and filters" aria-label="View and filters' + (n ? ", " + n + " active" : "") + '"><span aria-hidden="true">⋯</span>' + (n ? '<b class="tb-n">' + n + "</b>" : "") + "</button>"
      + (ui.menuOpen ? menuHtml(board, entries, vulns, sk, chains, loading) : "") + "</div>"
      + (TEAM ? "" : '<button type="button" class="btn primary bd-new" data-newchain="" title="New chain" aria-label="New chain"' + (sk ? " disabled" : "") + ">+ New</button>");
  }

  function dropBarHtml() {
    var dr = ui.drop;
    if (!dr) return "";
    return '<span class="bd-drop-t">' + esc(dr.plan.text) + "</span>"
      + (dr.busy ? '<span class="muted">Working…</span>' : '<button type="button" class="btn primary" data-dact="yes">Confirm</button><button type="button" class="btn" data-dact="no">Cancel</button>')
      + (dr.error ? '<span class="err bd-err">' + esc(dr.error) + "</span>" : "");
  }

  function placeDrop(el, dr) {
    if (!dr || !dr.at) return;
    var m = 8, gap = 12, w = el.offsetWidth, h = el.offsetHeight, vw = window.innerWidth, vh = window.innerHeight;
    var x = dr.at.x + gap, y = dr.at.y + gap;
    if (x + w > vw - m) x = vw - m - w;
    if (y + h > vh - m) y = dr.at.y - gap - h;
    el.style.left = Math.max(m, x) + "px";
    el.style.top = Math.max(m, y) + "px";
  }

  // ---- board: cards ----
  function mrLink(c) {
    var kids = (c.children || []).filter(function (m) { return m.url; });
    return kids.filter(function (m) { return !vocab().isReviewClosed(m.status); })[0] || kids[0] || null;
  }

  function quickActions(e, facts, one) {
    var x = e.x, c = e.card;
    if (ui.stopAsk === x.key) {
      return '<span class="bd-ask">Stop this run?</span><button type="button" class="bd-qb danger" data-bact="stop-yes" data-bk="' + esc(x.key) + '">Stop</button><button type="button" class="bd-qb" data-bact="stop-no" data-bk="' + esc(x.key) + '">Keep</button>';
    }
    var live = facts.runs.filter(function (r) { return r.state === "live"; })[0], blocked = facts.runs.filter(function (r) { return r.state === "blocked"; })[0];
    var drivable = (blocked || live) && (blocked || live).kind !== "autotorch";
    var pick = live || blocked || facts.runs[facts.runs.length - 1];
    var mr = mrLink(c);
    var answer = drivable && (!TEAM || blocked) ? '<button type="button" class="bd-qb" data-bact="answer" data-bk="' + esc(x.key) + '">' + (blocked ? "Answer…" : "Message…") + "</button>" : "";
    var stop = live && !TEAM ? '<button type="button" class="bd-qb danger" data-bact="stop" data-bk="' + esc(x.key) + '">Stop</button>' : "";
    var dismiss = !TEAM && e.face && x.dismissable ? '<button type="button" class="bd-qb" data-dismiss="' + esc(x.key) + '" title="Dismiss: hide until it changes">Dismiss</button>' : "";
    var mrBtn = mr ? '<a class="bd-qb" data-ext="" href="' + esc(mr.url) + '" target="_blank" rel="noopener" title="Open ' + esc(mr.key) + '">' + esc(vocab().data.reviewNoun) + ' ↗</a>' : "";
    var jira = c.url ? '<a class="bd-qb" data-ext="" href="' + esc(c.url) + '" target="_blank" rel="noopener" title="Open ' + esc(c.key) + ' in ' + esc(vocab().data.issueNoun) + '">' + esc(vocab().data.issueNoun) + ' ↗</a>' : "";
    if (one) return answer || mrBtn || jira || stop || dismiss;
    return answer + stop + dismiss + mrBtn + jira + (pick && !TEAM ? '<button type="button" class="bd-qb" data-copy="' + esc(pick.dir) + '" data-what="run dir" title="Copy run dir">' + ICON_COPY + "</button>" : "");
  }

  function genBadge(facts) {
    var n = facts.pips.length;
    if (!n) return "";
    var tip = esc(plural(n, "generation"));
    return '<span class="bd-gen" role="img" aria-label="' + tip + '" title="' + tip + '"><i class="bd-dot ' + facts.pips[n - 1].cls + '"></i>' + n + "</span>";
  }

  function projectChip(project) {
    return '<span class="bd-proj" style="--ph:' + BOARD.projectHue(project) + '" title="' + esc(project) + '">' + esc(project) + "</span>";
  }

  function runPips(facts) {
    var n = facts.pips.length;
    if (!n) return "";
    var w = BOARD.pipWindow(facts.pips), tip = esc(plural(n, "generation"));
    return '<span class="bd-pips" role="img" aria-label="' + tip + '" title="' + tip + '">' + (w.hidden ? '<span class="bd-more">+' + w.hidden + "</span>" : "")
      + w.shown.map(function (p) { return '<i class="bd-dot ' + p.cls + '"></i>'; }).join("") + "</span>";
  }

  function runModel(facts) {
    var r = facts.runs[facts.runs.length - 1];
    var label = r ? modelEffort(r.model, r.effort) : "";
    return label ? '<span class="bd-runas" title="' + esc(label) + '">' + esc(label) + "</span>" : "";
  }

  function handoffChip(p) {
    var h = BOARD.handoffOf(p, undefined, vocab());
    return h ? '<span class="bd-sh bd-from" title="' + esc(h.label + " (" + h.title + " at " + new Date(h.at).toLocaleString() + ")") + '">' + esc(h.short) + "</span>" : "";
  }

  function outcomeChip(p, c) {
    var chip = BOARD.chipOf(c, p, vocab());
    return chip ? '<span class="bd-sh bd-ph ' + chip.tone + '" title="' + esc(chip.title) + '">' + esc(chip.label) + "</span>" : "";
  }

  function boardCard(e, opacity, board) {
    if (e.face) { board = e.face.board; e = { x: e.x, card: e.card, place: e.face.place, face: e.face }; }
    var x = e.x, c = e.card, p = e.place, facts = cardFacts(x);
    var edge = BOARD.edgeOf(p, facts), stage = board.stages.filter(function (s) { return s.key === p.stage; })[0];
    var iid = vocab().isReviewStage(p.stage) ? BOARD.mrIid(c, vocab()) : "";
    var cell = BOARD.cellKey(board, p), fin = BOARD.isFinished(board, p);
    var age = BOARD.age(p.since, Date.now()), cost = facts.cost ? dollars(facts.cost) : "", tag = stage.label + (iid ? " " + iid : "");
    var byRun = BOARD.runCards(board), runRow = byRun ? runPips(facts) + runModel(facts) : "";
    return '<div class="bd-card s' + (board.stages.indexOf(stage) % STAGE_COLORS) + (edge ? " e-" + edge : "") + (fin ? " fin" : "") + (x.key === ui.item ? " sel" : "") + '" role="button" tabindex="0"' + (BOARD.canDrop(board) ? ' draggable="true"' : "") + ' data-item="' + esc(x.key) + '" data-flip="' + esc(x.key) + '" data-cell="' + esc(cell) + '" data-sig="' + esc([cell, p.needs, edge, p.owner || "", (BOARD.chipOf(c, p, vocab()) || {}).label || "", (BOARD.handoffOf(p, undefined, vocab()) || {}).label || ""].join("|")) + '"'
      + (opacity < 1 ? ' style="--fade:' + opacity + '"' : "") + ">"
      + (byRun ? '<div class="bd-head">' + projectChip(c.project || "") + "</div>"
        : '<div class="bd-head"><span class="bd-key" title="' + esc(c.key) + '">' + esc(c.key) + "</span>" + genBadge(facts) + "</div>")
      + '<div class="bd-title" title="' + esc(c.title || "") + '">' + esc(c.title || c.key) + "</div>"
      + (byRun ? (runRow ? '<div class="bd-run">' + runRow + "</div>" : "")
        : '<div class="bd-chips"><span class="bd-tag" title="' + esc(tag) + '">' + esc(tag) + "</span>" + handoffChip(p) + outcomeChip(p, c) + "</div>")
      + (age || cost ? '<div class="bd-foot"' + (age ? ' title="' + esc("In this state for " + age) + '"' : "") + '><span class="bd-age">' + esc(age) + '</span><span class="bd-cost">' + esc(cost) + "</span></div>" : "")
      + (BOARD.faceReason(c, p, vocab()) ? '<div class="bd-reason" title="' + esc(p.reason) + '">' + esc(BOARD.faceReason(c, p, vocab())) + "</div>" : "")
      + '<div class="bd-qa">' + quickActions(e, facts) + "</div></div>";
  }

  function stageClasses(board) {
    var m = {};
    board.stages.forEach(function (s, i) { m[s.key] = " s" + (i % STAGE_COLORS); });
    return m;
  }

  function settledKey(board, cols) {
    var last = cols[cols.length - 1];
    if (!last || cols.length < 2) return null;
    var stage = board.stages.filter(function (s) { return s.key === last.stage; })[0];
    var state = stage && stage.states.filter(function (s) { return s.key === last.state; })[0];
    return state && state.finished ? last.key : null;
  }

  function cellOpen(c, sc, settled) {
    return '<div class="bd-cell' + (sc[c.stage] || "") + (c.first ? " first" : "") + (c.key === settled ? " bd-cell-released" : "") + '"';
  }

  function cellBody(c, settled, cards) {
    return c.key === settled && cards ? '<div class="bd-rel">' + cards + "</div>" : cards;
  }

  function laneRow(cols, lane, cells, label, cls, board, opacity) {
    var sc = stageClasses(board), settled = settledKey(board, cols);
    var any = lane !== "needs" || cols.some(function (c) { return (cells[c.key] || []).length; });
    if (!any) return '<div class="bd-row bd-lane ' + cls + ' empty"><div class="bd-lab">' + label + '</div><div class="bd-none">' + "Nothing needs you" + "</div></div>";
    return '<div class="bd-row bd-lane ' + cls + '"><div class="bd-lab">' + label + "</div>" + cols.map(function (c) {
      return cellOpen(c, sc, settled) + (BOARD.canDrop(board) ? ' data-drop-col="' + esc(c.key) + '"' : "") + ' data-lane="' + lane + '">'
        + cellBody(c, settled, (cells[c.key] || []).map(function (e) { return boardCard(e.e, opacity[e.key], board); }).join("")) + "</div>";
    }).join("") + "</div>";
  }

  var SK_FLOW = [2, 1, 1, 2, 1, 1, 2];
  var STAGE_COLORS = 3;

  function skeletonLane(cols, lane, label, cls, rows, board) {
    var sc = stageClasses(board), settled = settledKey(board, cols);
    if (lane === "needs" && !rows) return '<div class="bd-row bd-lane ' + cls + ' empty"><div class="bd-lab">' + label + '</div><div class="bd-none"><i class="sk-bar sk-wide"></i></div></div>';
    return '<div class="bd-row bd-lane ' + cls + '"><div class="bd-lab">' + label + "</div>" + cols.map(function (c, i) {
      var n = lane === "needs" ? (i % 3 === 0 ? rows : 0) : SK_FLOW[i % SK_FLOW.length];
      return cellOpen(c, sc, settled) + ">" + cellBody(c, settled, new Array(n + 1).join('<div class="bd-card sk" aria-hidden="true"><div class="bd-head"><i class="sk-bar sk-key"></i><i class="sk-bar sk-gen"></i></div><i class="sk-bar sk-wide"></i><i class="sk-bar"></i><i class="sk-bar sk-chip"></i><i class="sk-bar sk-short"></i></div>')) + "</div>";
    }).join("") + "</div>";
  }

  function lanesOf(lay) {
    return [{ cells: lay.needs }, { cells: lay.flow }].concat(Object.keys(lay.own || {}).map(function (k) { return { cells: lay.own[k] }; }));
  }

  function gridHtml(board, lay, sk) {
    var cols = BOARD.columns(board), cap = board.capacity, slotCol = cols.filter(function (c) { return c.state === "running"; })[0];
    var tpl = ' style="--cols:' + cols.length + '"';
    var sum = function (lane) { return sk ? "–" : Object.keys(lane).reduce(function (n, k) { return n + lane[k].length; }, 0); };
    var name = function (text) { return sk && !sk.labeled ? SK_BAR : esc(text); };
    var count = function (c) {
      if (sk) return "–";
      if (cap && !cap.columns.length && c === slotCol && cap.running != null && cap.max != null) return cap.running + " / " + cap.max;
      return lanesOf(lay).reduce(function (n, l) { return n + (l.cells[c.key] || []).length; }, 0);
    };
    var stageCap = function (s) {
      var k = !sk && cap && cap.columns.filter(function (x) { return x.stage === s.key; })[0];
      if (!k || k.running == null || k.max == null) return "";
      var text = "(" + esc(k.running) + "/" + esc(k.max) + ")";
      return " " + (k.running >= k.max ? '<span class="' + (k.running > k.max ? "t-bad" : "t-warn") + '">' + text + "</span>" : text);
    };
    var stages = '<div class="bd-row bd-stages"' + tpl + '><div class="bd-lab"></div>' + board.stages.map(function (s, i) {
      return '<div class="bd-stage s' + (i % STAGE_COLORS) + '"' + (BOARD.canDrop(board) ? ' data-drop-stage="' + esc(s.key) + '"' : "") + ' style="--span:' + s.states.length + '">' + name(s.label) + stageCap(s) + "</div>";
    }).join("") + "</div>";
    var states = '<div class="bd-row bd-states"' + tpl + '><div class="bd-lab"></div>' + cols.map(function (c) {
      return '<div class="bd-col"><span>' + name(c.label) + '</span><span class="ct">' + count(c) + "</span></div>";
    }).join("") + "</div>";
    var rowTpl = function (html) { return html.replace('<div class="bd-row', '<div' + tpl + ' class="bd-row'); };
    var needsLabel = 'Needs you <span class="n">' + sum(sk ? null : lay.needs) + "</span>";
    var flows = board.owners && board.owners.length ? board.owners.map(function (o) { return { key: o.key, label: o.label, cls: "bd-flow-lane bd-own-" + o.key + (o.key === vocab().data.reviewAgentOwner ? " bd-own-agent" : ""), cells: lay && lay.own[o.key] }; }).concat(lay && Object.keys(lay.flow).length ? [{ key: "flow", label: "Flow", cls: "bd-flow-lane", cells: lay.flow }] : [])
      : [{ key: "flow", label: "Flow", cls: "bd-flow-lane", cells: lay && lay.flow }];
    return '<div class="bd-wide"' + tpl + '><div class="bd-top">' + stages + states + "</div>"
      + rowTpl(sk ? skeletonLane(cols, "needs", needsLabel, "bd-needs-lane", sk.needs, board) : laneRow(cols, "needs", lay.needs, needsLabel, "bd-needs-lane", board, lay.opacity))
      + flows.map(function (f) {
        var label = esc(f.label) + ' <span class="n">' + sum(sk ? null : f.cells) + "</span>";
        return rowTpl(sk ? skeletonLane(cols, "flow", label, f.cls, 0, board) : laneRow(cols, f.key, f.cells, label, f.cls, board, lay.opacity));
      }).join("") + "</div>";
  }

  function chainLaneHtml(list) {
    if (!list.length) return "";
    var cols = BOARD.columns(CHAIN_BOARD), tpl = ' style="--cols:' + cols.length + '"';
    var lay = BOARD.layout(CHAIN_BOARD, list.map(function (e) { return { key: e.key, place: e.place, e: e }; }), Date.now());
    var states = '<div class="bd-row bd-vstates"' + tpl + '><div class="bd-lab"></div>' + cols.map(function (c) {
      return '<div class="bd-col"><span>' + esc(c.label) + '</span><span class="ct">' + (lay.flow[c.key] || []).length + "</span></div>";
    }).join("") + "</div>";
    var label = 'Chains <span class="n">' + list.length + "</span>";
    var lane = laneRow(cols, "chains", lay.flow, label, "bd-flow-lane bd-chain-lane", CHAIN_BOARD, lay.opacity).replace('<div class="bd-row', "<div" + tpl + ' class="bd-row');
    return '<section class="bd-chains"' + tpl + ">" + states + lane + "</section>";
  }

  function vulnLaneHtml(board, vulns) {
    if (!vulns.length) return "";
    var shown = vulns.filter(vulnPasses);
    var lay = BOARD.vulnLayout(board, shown), stages = board.vulnStages;
    var tpl = ' style="--cols:' + stages.length + '"';
    var lists = stages.map(function (s) {
      return (lay.cols[s.key] || []).sort(function (a, b) { return (b.place.since || 0) - (a.place.since || 0); });
    });
    var states = '<div class="bd-row bd-vstates"' + tpl + '><div class="bd-lab"></div>' + stages.map(function (s, i) {
      return '<div class="bd-col"><span>' + esc(s.label) + '</span><span class="ct">' + lists[i].length + "</span></div>";
    }).join("") + "</div>";
    var cells = stages.map(function (s, i) {
      return '<div class="bd-cell">' + lists[i].map(function (v) { return vulnLaneCard(v.p, v.g, 4); }).join("") + "</div>";
    }).join("");
    var open = !!findTerm() || (ui.folded.vulns != null ? !ui.folded.vulns : true);
    var head = '<div class="bd-lh"><button type="button" class="q-h q-fold" data-qfold="vulns" aria-expanded="' + open + '"><span class="q-caret" aria-hidden="true">' + (open ? "▾" : "▸") + "</span>" + esc(vulnTitle()) + " <span class=\"n\">" + shown.length + "</span></button></div>";
    var body = states + '<div class="bd-row bd-lane bd-vuln-lane"' + tpl + '><div class="bd-lab">' + esc(vulnTitle()) + ' <span class="n">' + shown.length + "</span></div>" + cells + "</div>";
    return '<section class="bd-vulns"' + tpl + '>' + head + (open ? body : "") + "</section>";
  }

  function otherLaneHtml(board, vulns) {
    var items = otherItems();
    var loose = vulns.filter(function (v) { return !(board && BOARD.vulnColumn(board, v.place)) && vulnPasses(v); });
    var n = items.length + loose.length;
    if (!n) return "";
    var open = !!findTerm() || !!ui.vital || (ui.folded.other != null ? !ui.folded.other : !board || items.some(function (x) { return x.group === "needs"; }));
    var hint = board ? "Handoffs and older runs with no card" : "Everything the work providers listed; none supplies a board";
    var head = '<div class="bd-lh"><button type="button" class="q-h q-fold" data-qfold="other" aria-expanded="' + open + '"><span class="q-caret" aria-hidden="true">' + (open ? "▾" : "▸") + "</span>Other <span class=\"n\">" + n + '</span></button><span class="muted bd-lhint">' + hint + "</span></div>";
    return '<section class="bd-other">' + head + (open ? '<div class="bd-obody">' + otherGroupsHtml(items) + loose.map(function (v) { return vulnGroup(v.p, v.g); }).join("") + dismissedNote() + "</div>" : "") + "</section>";
  }

  // ---- work: stack ----
  var STACK_CAP = 15;
  var STOPPED_STATE = { blocked: 1, dead: 1, failed: 1, stopped: 1 };
  var RECENT_GROUPS = { done: 1, queued: 1, superseded: 1 };

  function stateLabel(board, place) {
    var st = board.stages.filter(function (s) { return s.key === place.stage; })[0];
    var k = st && st.states.filter(function (s) { return s.key === place.state; })[0], name = k ? k.label : place.state || "";
    if (!st) return name;
    return board.stages.length === 1 || st.label === name ? name : st.label + " · " + name;
  }

  function reviewAgentPhases(c) {
    var sh = BOARD.reviewAgentOf(c, vocab()), list = sh ? sh.steps : [];
    if (!list.length) return null;
    var last = -1;
    list.forEach(function (s, i) { if (s.state === "done") last = i; });
    var cur = last + 1 < list.length ? last + 1 : -1;
    return { hidden: 0, steps: list.map(function (s, i) {
      return { label: s.label, state: i === cur ? "now" : s.state === "done" ? "done" : "todo", mark: s.state === "flag" || s.state === "stale" ? s.state : "", title: s.label + (isFinite(s.at) ? " · " + stepTime(s.at) : "") };
    }) };
  }

  function stagePhases(board, place) {
    var at = -1;
    board.stages.forEach(function (s, i) { if (s.key === place.stage) at = i; });
    if (at < 0 || board.stages.length < 2) return null;
    return { hidden: 0, steps: board.stages.map(function (s, i) {
      return { label: i === at ? stateLabel(board, place) : s.label, state: i < at ? "done" : i === at ? "now" : "todo", mark: "", title: s.label };
    }) };
  }

  function vulnPhases(board, col) {
    var stages = board ? board.vulnStages : [], at = -1;
    stages.forEach(function (s, i) { if (s.key === col) at = i; });
    if (at < 0 || stages.length < 2) return null;
    return { hidden: 0, steps: stages.map(function (s, i) { return { label: s.label, state: i < at ? "done" : i === at ? "now" : "todo", mark: "", title: s.label }; }) };
  }

  function runGens(r) {
    var gens = r && r.gens && r.gens.length ? r.gens : [], n = r ? Number(r.generations) || 0 : 0;
    if (gens.length || n < 1) return gens;
    return Array.apply(null, Array(n)).map(function (_, i) { return i < n - 1 ? "handed-off" : r.state === "live" ? "running" : r.state === "blocked" ? "blocked" : r.state === "done" ? "done" : "ended"; });
  }

  function genPhases(runs) {
    var r = runs[runs.length - 1], gens = runGens(r);
    if (!gens.length) return null;
    var live = r.state === "live";
    var steps = gens.map(function (g, i) {
      var last = i === gens.length - 1, cls = BOARD.pipClass(g, r.state, last, vocab());
      var fail = cls === "fail" || (cls === "run" && !live && r.state === "dead");
      return { label: "Gen " + (i + 1), state: live && (cls === "run" || cls === "block") ? "now" : "done", mark: fail ? "fail" : cls === "block" && !live ? "flag" : "", title: "Generation " + (i + 1) + " · " + String(g).replace(/-/g, " ") };
    });
    var w = BOARD.pipWindow(steps, 8);
    return { steps: w.shown, hidden: w.hidden };
  }

  function stepperHtml(ph, compact) {
    return '<ol class="stk-steps' + (compact ? " stk-compact" : "") + '" aria-label="Phases">' + (ph.hidden ? '<li class="stk-earlier" aria-hidden="true">+' + ph.hidden + "</li>" : "") + ph.steps.map(function (s, i, all) {
      var rule = i < all.length - 1 ? '<i class="stk-rule' + (s.state === "done" && all[i + 1].state !== "todo" ? " on" : "") + '"></i>' : "";
      return '<li class="stk-step ' + s.state + (s.mark ? " " + s.mark : "") + '"' + (s.state === "now" ? ' aria-current="step"' : "") + ' title="' + esc(s.title) + '"><span class="stk-tr"><i class="stk-dot"></i>' + rule + "</span>" + (compact ? "" : '<span class="stk-sl">' + esc(s.label) + "</span>") + "</li>";
    }).join("") + "</ol>";
  }

  function holdChips(holds, withCard) {
    var by = {}, order = [];
    holds.forEach(function (h) {
      var k = h.name + "|" + h.card;
      if (!by[k]) { by[k] = { name: h.name, card: h.card, res: [] }; order.push(k); }
      by[k].res.push(h.resource);
    });
    return order.map(function (k) {
      var g = by[k];
      return '<span class="bd-hold" title="' + esc(g.res.join(", ") + (g.card ? " " + vocab().data.heldBy + " " + g.card : "")) + '">' + esc(g.name) + (g.res.length > 1 ? " ×" + g.res.length : "") + (withCard && g.card ? " · " + esc(g.card) : "") + "</span>";
    }).join("");
  }

  function closedReasonOf(r) { return (r && r.closed && r.closed.reason) || (r && r.closedReason) || ""; }

  function stackCard(e, board, now) {
    var x = e.x, c = e.card, p = e.place, facts = cardFacts(x), byRun = BOARD.runCards(board);
    var stopped = !BOARD.isFinished(board, p) && !!(STOPPED_STATE[x.state] || STOPPED_STATE[p.state] || facts.failed);
    var needs = p.needs || stopped, running = !needs && BOARD.running(board, p, facts.running), sec = needs ? "needs" : running ? "now" : "recent";
    var stage = board.stages.filter(function (s) { return s.key === p.stage; })[0], iid = vocab().isReviewStage(p.stage) ? BOARD.mrIid(c, vocab()) : "";
    var holds = (board.capacity ? board.capacity.holds : []).filter(function (h) { return h.card && h.card === c.key; });
    var closed = x.state === "closed", why = p.reason || (!stopped ? "" : x.state === "dead" ? "Driver died" : x.state === "blocked" ? "Blocked" : facts.failed ? "Last generation failed" : "Stopped");
    if (closed) why = facts.runs.filter(function (r) { return r.state === "closed" && closedReasonOf(r); }).map(closedReasonOf).pop() || why || "Closed";
    var shp = running ? reviewAgentPhases(c) : null;
    var stageTag = '<span class="bd-tag" title="' + esc(stage.label + (iid ? " " + iid : "")) + '">' + esc(stage.label + (iid ? " " + iid : "")) + "</span>";
    var phases = running ? (shp && shp.steps.some(function (st) { return st.state === "now"; }) ? shp : stagePhases(board, p)) || genPhases(facts.runs) : genPhases(facts.runs);
    return { sec: sec, at: isFinite(p.since) ? p.since : 0, key: x.key, cardKey: c.key, cls: "s" + (board.stages.indexOf(stage) % STAGE_COLORS), edge: facts.failed ? "failed" : needs ? "needs" : running ? "running" : "",
      ref: byRun ? projectChip(c.project || "") : '<span class="stk-key" title="' + esc(c.key) + '">' + esc(c.key) + "</span>", title: c.title || c.key,
      tags: sec === "now" ? stageTag + handoffChip(p) + outcomeChip(p, c) + holdChips(holds, false) : outcomeChip(p, c) || stageTag,
      nums: sec === "now" ? [BOARD.age(p.since, now), facts.cost ? dollars(facts.cost) : ""].filter(Boolean).join(" · ") : BOARD.age(p.since, now), actions: sec === "recent" ? "" : quickActions(e, facts, sec === "needs"),
      reason: why, closed: closed, state: stateLabel(board, p), phases: phases, pips: running ? runPips(facts) : "", extra: "" };
  }

  function stackChain(e, now) {
    var x = e.x, facts = cardFacts(x), fp = e.face.place, sec = e.needs ? "needs" : e.live ? "now" : "recent";
    var run = runByKey(e.card.key), closed = !!run && run.state === "closed", why = closed ? closedReasonOf(run) : "";
    var tag = closed ? '<span class="bd-sh stk-closed-tag" title="' + esc(why || "Closed") + '">Closed</span>' : '<span class="bd-tag">' + esc(x.tag || "Chain") + "</span>";
    return { sec: sec, at: isFinite(fp.since) ? fp.since : 0, key: x.key, cardKey: "", cls: "", edge: facts.failed ? "failed" : e.needs ? "needs" : e.live ? "running" : "",
      ref: projectChip(e.card.project || ""), title: x.title,
      tags: tag,
      nums: sec === "now" ? [BOARD.age(fp.since, now), facts.cost ? dollars(facts.cost) : ""].filter(Boolean).join(" · ") : BOARD.age(fp.since, now), actions: sec === "recent" ? "" : quickActions(e, facts, sec === "needs"),
      reason: why || fp.reason || "", closed: closed, state: closed ? "Closed" : stateLabel(CHAIN_BOARD, fp), phases: genPhases(facts.runs), pips: "", extra: "" };
  }

  function dueShort(d) {
    var m = /^\d{4}-(\d{2})-(\d{2})/.exec(d || "");
    return m ? ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][+m[1] - 1] + " " + +m[2] : d || "";
  }

  function stackVuln(v, board, now) {
    var g = v.g, p = v.place, id = v.p.name + "|" + g.key, err = vulnState.error[id];
    var live = (g.runs || []).some(function (r) { return r.chain && r.chain.state === "live"; }), needs = !!(p && p.needs);
    var col = board && p ? BOARD.vulnColumn(board, p) : null, stage = col ? board.vulnStages.filter(function (s) { return s.key === col; })[0] : null;
    var n = g.count != null ? g.count : (g.children || []).length, sec = needs ? "needs" : live ? "now" : "recent";
    var repo = String(g.repo || g.name || g.key || "").split("/").pop(), title = g.name || g.title || g.key;
    var extra = sec === "recent" ? "" : sec === "needs" ? vulnActions(v.p, g, true) : '<span class="stk-qa">' + vulnRunLinks(g) + vulnActions(v.p, g) + "</span>";
    return { sec: sec, at: p && isFinite(p.since) ? p.since : 0, key: "", cardKey: "", cls: "", edge: g.urgent || needs ? "needs" : live ? "running" : "",
      ref: repo === title ? "" : '<span class="stk-key" title="' + esc(g.repo || g.name) + '">' + esc(repo) + "</span>", title: title,
      tags: '<span class="bd-tag bd-tag-vuln">' + esc(vocab().data.vulnNoun) + "</span>" + (g.severity ? '<span class="bd-sh">' + esc(g.severity) + "</span>" : "") + '<span class="bd-sh">' + esc(plural(n, "card")) + "</span>",
      nums: dueShort(g.due), numsTitle: g.due ? vocab().data.dueLabel + " " + g.due : "", actions: "", reason: "", state: stage ? stage.label : "",
      phases: live ? vulnPhases(board, col) : null, pips: "",
      extra: extra + (sec === "needs" ? vulnReviewAgent(g) : "") + (err ? '<p class="err v-err" role="alert">' + esc(err) + "</p>" : "") };
  }

  function stackOther(x, now) {
    var sec = x.group === "needs" ? "needs" : x.group === "running" ? "now" : "recent", at = sec === "now" ? x.started : x.active;
    var kind = x.tag || (x.kind === "handoff" ? "Handoff" : x.kind === "run" ? "Chain" : "");
    var runs = x.runs.map(runByKey).filter(Boolean);
    var shut = runs.filter(function (r) { return r.state === "closed"; })[0], why = shut ? closedReasonOf(shut) : "";
    return { sec: sec, at: isFinite(at) ? at : 0, key: x.key, cardKey: "", cls: "", edge: sec === "needs" ? "needs" : sec === "now" ? "running" : "",
      ref: x.ref ? '<span class="stk-key" title="' + esc(x.ref) + '">' + esc(x.ref) + "</span>" : "", title: x.title,
      tags: x.status ? '<span class="bd-sh">' + esc(x.status) + "</span>" : kind ? '<span class="bd-tag">' + esc(kind) + "</span>" : "",
      nums: isFinite(at) ? BOARD.age(at, now) : "", actions: "", reason: why, closed: !!why, state: x.status || "", phases: genPhases(runs), pips: "", extra: "" };
  }

  function stackModel() {
    var board = boardState(), now = Date.now(), out = { now: [], needs: [], recent: [] }, term = findTerm();
    var put = function (r) { out[r.sec].push(r); };
    if (board) boardEntries().forEach(function (e) { if (e.place && BOARD.visible(board, e.place, now) && entryPasses(e)) put(stackCard(e, board, now)); });
    chainEntries().filter(chainPasses).forEach(function (e) { put(stackChain(e, now)); });
    vulnEntries().filter(vulnPasses).forEach(function (v) { put(stackVuln(v, board, now)); });
    otherItems().forEach(function (x) {
      if (term || x.group === "needs" || x.group === "running" || RECENT_GROUPS[x.group]) put(stackOther(x, now));
    });
    Object.keys(out).forEach(function (k) { out[k].sort(function (a, b) { return b.at - a.at || (a.title < b.title ? -1 : a.title > b.title ? 1 : 0); }); });
    return out;
  }

  function stackRow(r, sec) {
    var hist = sec === "recent";
    return '<div class="stk-row' + (hist ? " stk-hist" : "") + (r.cls ? " " + r.cls : "") + (r.edge ? " e-" + r.edge : "") + (r.key && r.key === ui.item ? " sel" : "") + '"'
      + (r.key ? ' role="button" tabindex="0" data-item="' + esc(r.key) + '"' : "") + ">"
      + '<div class="stk-main">' + r.ref + '<span class="stk-title" title="' + esc(r.title) + '">' + esc(r.title) + "</span>"
      + '<span class="stk-tags">' + r.tags + "</span>" + (r.nums ? '<span class="stk-nums"' + (r.numsTitle ? ' title="' + esc(r.numsTitle) + '"' : "") + ">" + esc(r.nums) + "</span>" : "")
      + (r.actions ? '<span class="stk-qa' + (r.key && r.key === ui.stopAsk ? " ask" : "") + '">' + r.actions + "</span>" : "") + "</div>"
      + (r.reason && (sec === "needs" || r.closed) ? '<div class="stk-reason' + (r.closed ? " stk-closed" : "") + '" title="' + esc(r.reason) + '">' + esc(r.reason) + "</div>" : "")
      + (r.phases ? stepperHtml(r.phases, hist) : "") + (sec === "now" && r.pips ? '<div class="stk-pips">' + r.pips + "</div>" : "")
      + (r.extra ? '<div class="stk-extra">' + r.extra + "</div>" : "") + "</div>";
  }

  function stackSection(cls, name, count, rows, none, aside, more) {
    return '<section class="stk-sec ' + cls + (rows.length ? "" : " empty") + '" aria-label="' + esc(name) + '"><h2 class="stk-h">' + esc(name) + '<span class="stk-n">· ' + esc(count) + "</span>" + (aside || "") + "</h2>"
      + (rows.length ? rows.join("") : '<p class="stk-none">' + esc(none) + "</p>") + (more || "") + "</section>";
  }

  function stackHtml(loading) {
    if (loading) {
      return '<p class="sr-only" role="status">Loading the board</p>' + [["stk-now", "Now"], ["stk-needs", "Needs you"], ["stk-recent", "Recent"]].map(function (s) {
        return '<section class="stk-sec ' + s[0] + ' empty"><h2 class="stk-h">' + s[1] + '<span class="stk-n">· –</span></h2><p class="stk-none"><i class="sk-bar sk-wide"></i></p></section>';
      }).join("");
    }
    var m = stackModel(), board = boardState(), cut = ui.stackAll ? m.recent.length : Math.min(STACK_CAP, m.recent.length);
    var placed = {};
    m.now.concat(m.needs).forEach(function (r) { if (r.cardKey) placed[r.cardKey] = true; });
    var loose = findTerm() ? [] : (board && board.capacity ? board.capacity.holds : []).filter(function (h) { return !h.card || !placed[h.card]; });
    var more = m.recent.length > STACK_CAP ? '<button type="button" class="link stk-all" data-stackall="1">' + (ui.stackAll ? "Show fewer" : "Show all " + m.recent.length) + "</button>" : "";
    return errorsHtml()
      + stackSection("stk-now", "Now", m.now.length + " running", m.now.map(function (r) { return stackRow(r, "now"); }), "nothing running", loose.length ? '<span class="stk-holds">' + holdChips(loose, true) + "</span>" : "")
      + stackSection("stk-needs", "Needs you", String(m.needs.length), m.needs.map(function (r) { return stackRow(r, "needs"); }), "nothing waiting")
      + stackSection("stk-recent", "Recent", String(m.recent.length), m.recent.slice(0, cut).map(function (r) { return stackRow(r, "recent"); }), "nothing recent", "", more);
  }

  function flipSnapshot() {
    var out = {}, sc = $("#bd-scroll");
    if (!sc) return out;
    var base = sc.getBoundingClientRect();
    sc.querySelectorAll("[data-flip]").forEach(function (el) {
      var r = el.getBoundingClientRect();
      out[el.dataset.flip] = { x: r.left - base.left + sc.scrollLeft, y: r.top - base.top + sc.scrollTop, cell: el.dataset.cell, sig: el.dataset.sig };
    });
    return out;
  }

  function flipApply(before) {
    var sc = $("#bd-scroll");
    if (!sc || reduceMotion.matches || !Object.keys(before).length) return;
    var base = sc.getBoundingClientRect();
    sc.querySelectorAll("[data-flip]").forEach(function (el) {
      var p = before[el.dataset.flip];
      if (!p) return;
      var r = el.getBoundingClientRect(), dx = p.x - (r.left - base.left + sc.scrollLeft), dy = p.y - (r.top - base.top + sc.scrollTop);
      if ((Math.abs(dx) > 2 || Math.abs(dy) > 2) && el.animate) el.animate([{ transform: "translate(" + dx + "px," + dy + "px)" }, { transform: "none" }], { duration: 380, easing: "cubic-bezier(.2,.8,.2,1)" });
      if (p.sig !== el.dataset.sig) el.classList.add("bd-flash");
    });
  }

  function boardLoading() { return !workReady() || !workLoaded(); }

  function boardErrors() {
    var out = work.error ? [{ text: work.error }] : [];
    ((work.data && work.data.providers) || []).forEach(function (p) { if (p.error) out.push({ text: p.name + ": " + p.error, detail: p.detail }); });
    return out;
  }

  function errorDetailHtml(detail, id) {
    var key = "err:" + id;
    return detail ? '<details class="err-detail" data-sec="' + esc(key) + '"' + (ui.openSections[key] ? " open" : "") + '><summary>Full output</summary><pre>' + esc(detail) + "</pre></details>" : "";
  }

  function errorsHtml() {
    return boardErrors().map(function (e) { return '<div class="err q-note" role="alert">' + esc(e.text) + errorDetailHtml(e.detail, e.text) + "</div>"; }).join("");
  }

  function savedShape() {
    try { var v = JSON.parse(localStorage.getItem(SHAPE_PREFS)); return v && BOARD.parseBoard(v.board) ? v : null; } catch (e) { return null; }
  }

  function rememberShape(prov, needsRows) {
    var json = JSON.stringify({ board: { stages: prov.board.stages, vulnStages: prov.board.vulnStages, cards: prov.board.cards }, needs: needsRows });
    if (json === shapeSaved) return;
    shapeSaved = json;
    try { localStorage.setItem(SHAPE_PREFS, json); } catch (e) {}
  }

  function loadingShape(board) {
    if (board) return { board: board, labeled: true, needs: (savedShape() || {}).needs || 0 };
    var saved = savedShape();
    return saved ? { board: BOARD.parseBoard(saved.board), labeled: true, needs: saved.needs || 0 } : { board: BOARD.parseBoard(DEFAULT_SHAPE), labeled: false, needs: 1 };
  }

  function paintBoard() {
    if (ui.dragging) { ui.repaintLater = true; return; }
    var loading = boardLoading(), board = boardState(), sk = loading ? loadingShape(board) : null, frame = sk ? sk.board : board;
    var before = flipSnapshot();
    var entries = loading ? [] : boardEntries(), vulns = loading ? [] : vulnEntries(), chains = loading ? [] : chainEntries();
    var chainNeeds = function (list) { return list.filter(function (e) { return e.needs; }); };
    var chainRest = chains.filter(function (e) { return !e.needs && chainPasses(e); });
    var shown = entries.filter(function (e) { return e.place && entryPasses(e); }).concat(chainNeeds(chains).filter(chainPasses));
    var cards = function (list) { return list.map(function (e) { return { key: e.key, place: e.place, e: e }; }); };
    var lay = frame && !loading ? BOARD.layout(frame, cards(shown), Date.now()) : null;
    if (board && !loading) { var all = BOARD.layout(board, cards(entries.concat(chainNeeds(chains))), Date.now()).needs; rememberShape(boardProvider(), Object.keys(all).reduce(function (m, k) { return Math.max(m, all[k].length); }, 0)); }
    $("#wb").setAttribute("aria-busy", String(loading));
    $("#wb").classList.toggle("loading", loading);
    var stack = ui.view === "stack";
    $("#wb").classList.toggle("stk-mode", stack);
    swap($("#tb-work"), toolsHtml(frame, entries, vulns, sk, chains, loading));
    var banner = loading || !board ? "" : bannerHtml(board);
    $("#bd-banner").hidden = !banner;
    swap($("#bd-banner"), banner);
    var drop = dropBarHtml();
    $("#bd-drop").hidden = !drop;
    swap($("#bd-drop"), drop);
    placeDrop($("#bd-drop"), ui.drop);
    swap($("#stk"), stack ? stackHtml(loading) : "");
    swap($("#bd-team"), teamStripHtml());
    if (stack) {
      ["#bd-grid", "#bd-chains", "#bd-vulns", "#bd-other"].forEach(function (id) { swap($(id), ""); });
      return;
    }
    swap($("#bd-grid"), (loading ? '<p class="sr-only" role="status">Loading the board</p>' : errorsHtml()) + (frame ? gridHtml(frame, lay, sk) : ""));
    swap($("#bd-chains"), board && !loading ? chainLaneHtml(chainRest) : "");
    swap($("#bd-vulns"), board && !loading && (ui.bf.kind === "all" || ui.bf.kind === "vuln") ? vulnLaneHtml(board, vulns) : "");
    var other = loading ? "" : otherLaneHtml(board, vulns);
    swap($("#bd-other"), other || (loading || board || boardErrors().length ? "" : empty(findTerm() ? "Nothing matches " + quote(findTerm()) : "Nothing to show yet")));
    flipApply(before);
  }

  // ---- board: header, drawer, timeline ----
  function drawerBarHtml(x) {
    var c = x && x.kind === "card" ? x.card : null;
    var title = ui.newChain != null ? "New chain" : ui.handoff ? "Handoff"
      : c ? '<span class="mono dr-key">' + esc(c.key) + "</span>" + esc(c.title || "")
      : x ? esc(x.title || "") : "";
    return '<span class="dr-t">' + title + "</span>" + drawerButtonsHtml();
  }

  function drawerButtonsHtml() {
    var wide = isWide();
    return '<button type="button" class="ibtn dr-b" data-dr="wide" data-fk="dr:wide" aria-pressed="' + wide + '" title="' + (wide ? "Shrink" : "Expand to full width") + '" aria-label="' + (wide ? "Shrink" : "Expand to full width") + '">' + (wide ? ICON_MIN : ICON_MAX) + "</button>"
      + '<button type="button" class="ibtn dr-b" data-dr="close" data-fk="dr:close" title="Close (Esc)" aria-label="Close">' + ICON_X + "</button>";
  }

  // ---- board: actions ----
  function refreshWork() {
    return api("/api/work").then(function (res) { work.data = res; work.dismissed = res.dismissed || {}; work.at = Date.now(); work.error = null; });
  }

  function boardAction(d) {
    var x = workItems().filter(function (i) { return i.key === d.bk; })[0];
    if (!x) return;
    if (d.bact === "answer") {
      var asked = pickRun(x);
      if (!asked) return selectItem(x.key);
      ui.focusBox = true;
      return openRun(asked);
    }
    if (d.bact === "stop") { ui.stopAsk = x.key; return paintWork(); }
    if (d.bact === "stop-no") { ui.stopAsk = null; return paintWork(); }
    var live = x.runs.map(runByKey).filter(function (r) { return r && r.state === "live"; })[0];
    ui.stopAsk = null;
    if (!live) { toast("That run is no longer live", true); return paintWork(); }
    return api(runBase(runKey(live)) + "/stop", { method: "POST" }).then(function () { toast("Stop requested"); pollRuns(); pollWork(); },
      function (err) { toast(err.message, true); }).then(paintWork);
  }

  function runPoller(which) {
    var board = boardState(), prov = boardProvider(), a = board && board.poller && board.poller[which];
    if (!a || ui.pollerBusy) return;
    ui.pollerBusy = true; ui.pollerErr = "";
    paintWork();
    return api("/api/work/action", { method: "POST", body: { source: prov.name, action: a.action, arg: a.arg } })
      .then(refreshWork)
      .then(function () { toast(vocab().data.pollerName + " " + vocab().data.pollerWords[which === "pause" ? "paused" : "resumed"]); }, function (err) { ui.pollerErr = err.message; })
      .then(function () { ui.pollerBusy = false; paintWork(); });
  }

  function confirmDrop(yes) {
    var dr = ui.drop, prov = boardProvider();
    if (!dr || dr.busy) return;
    if (!yes) { ui.drop = null; return paintWork(); }
    dr.busy = true; dr.error = null;
    paintWork();
    return api("/api/work/action", { method: "POST", body: { source: prov.name, action: dr.plan.action, arg: dr.plan.arg } })
      .then(refreshWork)
      .then(function () { toast(dr.plan.text.replace(/\?$/, "") + ": done"); ui.drop = null; pollRuns(); }, function (err) { dr.busy = false; dr.error = err.message; })
      .then(paintWork);
  }

  // ---- board: drag and drop ----
  function dragTarget(el) {
    var t = el && el.closest ? el.closest("[data-drop-stage],[data-drop-col]") : null;
    if (!t) return null;
    return { el: t, target: t.dataset.dropStage ? { stage: t.dataset.dropStage } : { col: t.dataset.dropCol } };
  }
  function draggedEntry() { return boardEntries().filter(function (e) { return e.key === ui.dragging; })[0] || null; }
  function planFor(target) {
    var e = ui.dragEntry;
    return e && e.place ? BOARD.dropPlan(boardState(), { key: e.jira, place: e.place, rows: e.rows }, target, vocab()) : { ok: false, reason: "That card is not on the board" };
  }
  function dragHint(text, bad) {
    var h = $("#bd-hint");
    if (!h) return;
    h.hidden = !text;
    h.textContent = text || "";
    h.classList.toggle("bad", !!bad);
  }
  function clearDragMarks(all) {
    app.querySelectorAll(all ? ".bd-ok,.bd-no,.bd-hot,.bd-dragging" : ".bd-no,.bd-hot").forEach(function (el) { el.classList.remove("bd-ok", "bd-no", "bd-hot", "bd-dragging"); });
  }
  function endDrag() {
    ui.dragging = null; ui.dragEntry = null;
    clearDragMarks(true);
    dragHint("");
    var wb = $("#wb"); if (wb) wb.classList.remove("is-dragging");
    if (ui.repaintLater) { ui.repaintLater = false; paintBoard(); }
  }

  app.addEventListener("dragstart", function (e) {
    var card = e.target.closest && e.target.closest(".bd-card[draggable]");
    if (!card) return;
    ui.dragging = card.dataset.item;
    ui.dragEntry = draggedEntry();
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", card.dataset.item);
    card.classList.add("bd-dragging");
    $("#wb").classList.add("is-dragging");
    app.querySelectorAll("[data-drop-stage],[data-drop-col]").forEach(function (el) {
      var t = dragTarget(el);
      if (planFor(t.target).ok) el.classList.add("bd-ok");
    });
  });
  function edgeScroll(e) {
    var sc = $("#bd-scroll");
    if (!sc) return;
    var r = sc.getBoundingClientRect(), zone = 64;
    if (e.clientX < r.left + zone + 72) sc.scrollLeft -= 18;
    else if (e.clientX > r.right - zone) sc.scrollLeft += 18;
  }
  app.addEventListener("dragover", function (e) {
    if (!ui.dragging) return;
    edgeScroll(e);
    clearDragMarks(false);
    var t = dragTarget(e.target);
    if (!t) { e.dataTransfer.dropEffect = "none"; dragHint("Drop on a stage header or one of its columns to move or requeue", true); return; }
    var plan = planFor(t.target);
    if (plan.ok) { e.preventDefault(); e.dataTransfer.dropEffect = "move"; t.el.classList.add("bd-hot"); dragHint(plan.text); return; }
    e.dataTransfer.dropEffect = "none";
    t.el.classList.add("bd-no");
    dragHint(plan.reason, true);
  });
  app.addEventListener("drop", function (e) {
    if (!ui.dragging) return;
    var t = dragTarget(e.target);
    if (!t) return;
    e.preventDefault();
    var plan = planFor(t.target), en = ui.dragEntry;
    endDrag();
    if (!plan.ok || !en) return;
    ui.drop = { key: en.key, jira: en.jira, plan: plan, busy: false, error: null, at: { x: e.clientX, y: e.clientY } };
    paintWork();
  });
  app.addEventListener("dragend", function () { if (ui.dragging) endDrag(); });

  function toggleVulnMore(key) { vulnState.open[key] = !vulnState.open[key]; return paintWork(); }

  function drawerClick(action) {
    if (action === "close") return closeDrawer();
    ui.wide = !isWide(); savePrefs(); return paintWork();
  }

  function dismissKey(key, undo) {
    return dismiss(workItems().filter(function (x) { return x.key === key; }), undo);
  }

  function dismissGroup(group) {
    return dismiss(shownItems().filter(function (x) { return x.group === (group || "done") && x.dismissable && !isDismissed(x); }));
  }

  function openHandoff(abs) {
    ui.handoff = abs || null; ui.renaming = null;
    if (ui.handoff) loadHandoffBody(handoffByAbs(ui.handoff));
    return paintWork();
  }

  function renameHandoff(abs) {
    var h = handoffByAbs(abs);
    var title = val("#f-title").trim();
    if (!h) return;
    if (!title) return toast("A handoff needs a name", true);
    return api("/api/stash/" + encodeURIComponent(h.name) + "/title" + stashQuery(h), { method: "POST", body: { title: title } })
      .then(function () { ui.renaming = null; toast("Renamed"); return load(); }, function (err) { toast(err.message, true); });
  }

  function dropHandoff(abs) {
    var h = handoffByAbs(abs);
    if (!h) return;
    return ask({ title: "Delete this handoff?", text: "This cannot be undone. Copy it first if you might still need it.", yes: "Delete", danger: true }).then(function (ok) {
      if (!ok) return;
      return api("/api/stash/" + encodeURIComponent(h.name) + "/pop" + stashQuery(h), { method: "POST" })
        .then(function () { toast("Deleted"); ui.handoff = null; return load(); }, function (err) { toast(err.message, true); });
    });
  }

  function dismissWorkPanel() {
    if (ui.drop && !ui.drop.busy) { ui.drop = null; return paintWork(); }
    if (ui.stopAsk) { ui.stopAsk = null; return paintWork(); }
    if (chainShown()) {
      if (chain.assets.viewer) return closeAsset();
      if (chain.file) return closeFile();
      if (chain.view === "assets") return setView("history");
    }
    if ((ui.handoff || ui.newChain != null) && chain.sel) { ui.handoff = null; ui.newChain = null; ui.renaming = null; return paintWork(); }
    return ui.drawer ? closeDrawer() : undefined;
  }

  if (DOCKED.addEventListener) DOCKED.addEventListener("change", function () { if (TAB === "work") paintWork(); });

  return { focusAnswerBox: focusAnswerBox, settleItem: settleItem, copyBtn: copyBtn, holderOf: holderOf, keyLink: keyLink, openRun: openRun, paintWork: paintWork, relatedHtml: relatedHtml, runByKey: runByKey, vocab: vocab, workDeclared: workDeclared, pollWork: pollWork, work: work, boardCounts: boardCounts, boardState: boardState, attachSessions: attachSessions, attachWork: attachWork, handoffByAbs: handoffByAbs, viewSessions: viewSessions, viewWork: viewWork, workLoaded: workLoaded, workReady: workReady, WORK_POLL_MS: WORK_POLL_MS, runTeamAction: runTeamAction, boardAction: boardAction, confirmDrop: confirmDrop, runPoller: runPoller, openNewChain: openNewChain, pickStarter: pickStarter, runVulnAction: runVulnAction, selectItem: selectItem, startChain: startChain, toggleVulnMore: toggleVulnMore, drawerClick: drawerClick, dismissKey: dismissKey, dismissGroup: dismissGroup, openHandoff: openHandoff, renameHandoff: renameHandoff, dropHandoff: dropHandoff, dismissWorkPanel: dismissWorkPanel, errorDetailHtml: errorDetailHtml, workItems: workItems, plainResult: plainResult };
})();
var focusAnswerBox = Work.focusAnswerBox, settleItem = Work.settleItem, copyBtn = Work.copyBtn, holderOf = Work.holderOf, keyLink = Work.keyLink, openRun = Work.openRun, paintWork = Work.paintWork, relatedHtml = Work.relatedHtml, runByKey = Work.runByKey, vocab = Work.vocab, workDeclared = Work.workDeclared, pollWork = Work.pollWork, work = Work.work, boardCounts = Work.boardCounts, boardState = Work.boardState, attachSessions = Work.attachSessions, attachWork = Work.attachWork, handoffByAbs = Work.handoffByAbs, viewSessions = Work.viewSessions, viewWork = Work.viewWork, workLoaded = Work.workLoaded, workReady = Work.workReady, WORK_POLL_MS = Work.WORK_POLL_MS, runTeamAction = Work.runTeamAction, boardAction = Work.boardAction, confirmDrop = Work.confirmDrop, runPoller = Work.runPoller, openNewChain = Work.openNewChain, pickStarter = Work.pickStarter, runVulnAction = Work.runVulnAction, selectItem = Work.selectItem, startChain = Work.startChain, toggleVulnMore = Work.toggleVulnMore, drawerClick = Work.drawerClick, dismissKey = Work.dismissKey, dismissGroup = Work.dismissGroup, openHandoff = Work.openHandoff, renameHandoff = Work.renameHandoff, dropHandoff = Work.dropHandoff, dismissWorkPanel = Work.dismissWorkPanel, errorDetailHtml = Work.errorDetailHtml, workItems = Work.workItems, plainResult = Work.plainResult;

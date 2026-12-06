// exports: chain, chainOpen, needsYou, paintPulse, restoreChainScroll, saveChainScroll, detailTick, pollDetail, pollRuns, applySearch, closeAsset, closeFile, closeSearch, paintAssets, paintSearch, setView, chainClick, chainKey, sendAnswer, sendMessage, GEN_CHIP_TONES, genOf, runName, selectedRun, clearRunSel, modelEffort, chainRootEl, detailRow, paintAll, runNeeds, selectRun, sortRuns
var Chain = (function () {
  // ---- chain -----------------------------------------------------------------
  var OUTCOME = {
    done: "Finished: the DONE file was written",
    stopped: "Stopped",
    "timed-out": "Killed at the wall-clock cap",
    "gave-up": "Gave up after retrying",
    "check-failed": "Wrote DONE, but the completion check failed",
    "launch-error": "Could not launch",
    ended: "Ended without a hand-off",
  };
  var GEN_CHIP_TONES = { "handed-off": "mute", blocked: "warn", answered: "warn" };
  var NAME_WORDS = 4;
  var FILTERS = [["all", "All"], ["text", "Text"], ["tools", "Tools"], ["errors", "Errors"]];

  var ICON_CHEV = '<svg class="gl" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  var ICON_UNFOLD = '<svg class="gl" viewBox="0 0 24 24" aria-hidden="true"><path d="m7 15 5 5 5-5M7 9l5-5 5 5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  var ICON_SEARCH = '<svg class="gl" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="m16 16 4.5 4.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
  var ICON_FOLD = '<svg class="gl" viewBox="0 0 24 24" aria-hidden="true"><path d="m7 20 5-5 5 5M7 4l5 5 5-5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  var chain = {
    all: HASH.get("all") === "1", sel: TAB === "work" ? HASH.get("run") : null, runs: null, repo: null, detail: null, lastDetail: 0,
    gen: HASH.get("gen") === null ? null : Number(HASH.get("gen")), following: HASH.get("gen") === null,
    attemptPick: {}, file: null, view: "history", assets: newAssets(), filter: "all", query: "", searchOpen: false, answerText: "", messageText: "", messageNote: "",
    feeds: {}, mounted: null, root: null, el: null, scrolls: {}, busy: { runs: false, detail: false },
    timers: [], focusGen: null, paneScroll: {}, details: false,
  };

  function kTokens(n) { n = Number(n || 0); return n >= 1000 ? Math.round(n / 1000) + "k" : String(n); }


  // ---- skeleton ----------------------------------------------------------------
  function chainRootEl() {
    if (chain.root) return chain.root;
    var root = document.createElement("div");
    root.className = "chain";
    root.id = "chain";
    root.innerHTML = '<p class="err ch-err" id="ch-err" hidden></p>'
      + '<p class="ch-muted" id="ch-note" hidden></p>'
      + '<header class="rh" id="rh"><div class="rh-top" id="rh-top"></div>'
      + '<div class="rh-gens" id="rh-gens" hidden><div class="rh-chips" id="rh-chips"></div><div class="rh-tally" id="rh-tally"></div><div class="rh-meters" id="rh-meters"></div></div></header>'
      + '<div class="rh-details" id="rh-details" hidden></div>'
      + '<div class="ch-main" id="ch-main">'
      + '<div class="ch-tools" id="ch-tools">'
      + '<div class="as-tabs" role="group" aria-label="Run view"><button type="button" data-ch="view" data-v="history">History</button><button type="button" data-ch="view" data-v="assets" id="as-tab">Assets</button></div>'
      + '<div class="ft" id="ch-ft"><div class="ft-chips" role="group" aria-label="Filter the feed">' + FILTERS.map(function (f) {
        return '<button type="button" data-ch="filter" data-v="' + f[0] + '">' + f[1] + "</button>";
      }).join("") + "</div>"
      + '<input type="search" id="ch-q" class="ft-q" placeholder="Search" aria-label="Search this generation" autocomplete="off">'
      + '<button type="button" class="ibtn ch-sq" data-ch="search" title="Search" aria-label="Search this generation" aria-expanded="false">' + ICON_SEARCH + '</button><button type="button" class="ibtn" data-ch="expand" title="Expand all" aria-label="Expand all">' + ICON_UNFOLD + '</button><button type="button" class="ibtn" data-ch="collapse" title="Collapse all" aria-label="Collapse all">' + ICON_FOLD + '</button></div></div>'
      + '<section class="ch-gen" id="ch-gen">'
      + '<div class="ch-feedbox"><div class="ch-scroll" id="ch-scroll" tabindex="-1"></div><button type="button" class="ch-pill" id="ch-pill" data-ch="pill" hidden></button></div></section>'
      + '<section class="ch-file" id="ch-file" hidden><div class="fv-h"><button type="button" class="btn" data-ch="back">← Back</button><b id="fv-name" class="mono"></b></div>'
      + '<div class="fv-body" id="fv-body"></div></section>'
      + '<section class="ch-assets" id="ch-assets" hidden>'
      + '<div class="as-browse" id="as-browse"><div class="ft as-ft"><input type="search" id="as-q" class="ft-q" placeholder="Filter by path" aria-label="Filter assets by path" autocomplete="off"><div class="as-chips" id="as-chips"></div></div>'
      + '<div class="as-list" id="as-list"></div></div>'
      + '<div class="as-view" id="as-view" hidden><div class="as-vh" id="as-vh"></div><div class="fv-body" id="as-body"></div></div></section>'
      + '<div class="ch-bar" id="ch-bar" hidden></div></div>';
    chain.root = root;
    var q = function (id) { return root.querySelector("#" + id); };
    chain.el = {
      err: q("ch-err"), note: q("ch-note"), head: q("rh"), top: q("rh-top"), details: q("rh-details"),
      gens: q("rh-gens"), chips: q("rh-chips"), tally: q("rh-tally"), meters: q("rh-meters"), gen: q("ch-gen"), scroll: q("ch-scroll"), pill: q("ch-pill"),
      file: q("ch-file"), fname: q("fv-name"), fbody: q("fv-body"), bar: q("ch-bar"), search: q("ch-q"), tools: q("ch-tools"), sq: root.querySelector(".ch-sq"),
      ft: q("ch-ft"), tabs: root.querySelectorAll(".as-tabs button"), assets: q("ch-assets"), browse: q("as-browse"), aview: q("as-view"), aq: q("as-q"), achips: q("as-chips"),
      alist: q("as-list"), avh: q("as-vh"), abody: q("as-body"),
    };
    chain.el.scroll.addEventListener("scroll", onFeedScroll, { passive: true });
    paintFilters();
    return root;
  }

  function saveChainScroll() {
    if (!chain.root || !chain.root.isConnected) return;
    ["scroll", "fbody", "alist", "abody"].forEach(function (k) { chain.scrolls[k] = chain.el[k].scrollTop; });
  }
  function restoreChainScroll() {
    ["scroll", "fbody", "alist", "abody"].forEach(function (k) { chain.el[k].scrollTop = chain.scrolls[k] || 0; });
  }


  // ---- tabs and past runs ------------------------------------------------------
  function needsYou(state) { return state === "blocked" || state === "dead"; }
  function runNeeds(r) { return needsYou(r.state) || r.waiting === true; }
  function isTabRun(r) { return r.state === "live" || runNeeds(r); }

  function sortRuns(runs) {
    runs = runs.slice().sort(function (a, b) { return toMs(b.started) - toMs(a.started); });
    return runs.filter(runNeeds)
      .concat(runs.filter(function (r) { return r.state === "live"; }), runs.filter(function (r) { return !isTabRun(r); }));
  }

  function runName(r) {
    if (r.name) return r.name;
    var words = String(r.heading || r.goal.replace(/^Done when:\s*/i, "")).split(/\s+/);
    return words.slice(0, NAME_WORDS).join(" ") + (words.length > NAME_WORDS ? "…" : "");
  }

  function selectedRun() {
    return (chain.runs || []).filter(function (r) { return runKey(r) === chain.sel; })[0] || null;
  }

  function paintNote() {
    var note = chain.sel && !chain.detail && !chain.error ? "Loading…" : "";
    chain.el.note.hidden = !note;
    chain.el.note.textContent = note;
  }

  function paintError() {
    chain.el.err.hidden = !chain.error;
    chain.el.err.textContent = chain.error || "";
  }

  // ---- selection ---------------------------------------------------------------
  function genOf(d, n) { return d.generations.filter(function (g) { return g.n === n; })[0]; }
  function isLive(d, g) { return g.state === "running" || (d.summary.state === "live" && g.n === d.summary.latestGen); }
  function liveGen(d) { return d.generations.filter(function (g) { return isLive(d, g); })[0] || null; }

  function selectRun(key) {
    if (key === chain.sel && chain.detail) return;
    chain.sel = key;
    chain.detail = null; chain.gen = null; chain.following = true; chain.file = null; chain.answerText = ""; chain.messageText = ""; chain.messageNote = "";
    chain.attemptPick = {}; chain.assets = newAssets();
    setHash("run", key); setHash("gen", null);
    if (chain.root) paintAll();
    pollDetail();
  }

  function clearRunSel() {
    if (!chain.sel && !chain.detail) return;
    chain.sel = null; chain.detail = null; chain.gen = null; chain.following = true; chain.file = null; chain.answerText = ""; chain.messageText = ""; chain.messageNote = "";
    chain.attemptPick = {}; chain.assets = newAssets();
    setHash("run", null); setHash("gen", null);
  }

  function selectGen(n, byUser) {
    var d = chain.detail;
    chain.gen = n;
    if (byUser && d) { var live = liveGen(d); chain.following = !!live && live.n === n; }
    chain.file = null;
    setHash("gen", String(n));
    paintAll();
  }

  function resolveSelection() {
    var d = chain.detail;
    if (!d.generations.length) { chain.gen = null; return; }
    var live = liveGen(d);
    if (live && chain.gen === live.n) chain.following = true;
    if (chain.following) chain.gen = (live || d.generations[d.generations.length - 1]).n;
    else if (chain.gen === null || !genOf(d, chain.gen)) chain.gen = d.generations[d.generations.length - 1].n;
    if (String(chain.gen) !== HASH.get("gen")) setHash("gen", String(chain.gen));
  }

  // ---- run header ---------------------------------------------------------------
  function runEnd(d) {
    var ends = [];
    d.generations.forEach(function (g) { g.attempts.forEach(function (a) { if (a.endedAt) ends.push(toMs(a.endedAt)); }); });
    return ends.length ? Math.max.apply(null, ends) : null;
  }

  var BLOCKED_MARKER = /^(?:>\s*)*(?:(?:[-*+]|\d+[.)])\s+)?(?:\[[ xX]\]\s+)?(\*\*|__|\*|_)?BLOCKED(\1)?:(\1)?\s*/;

  function blockedQuestionText(next) {
    var text = next || "", m = BLOCKED_MARKER.exec(text);
    if (!m) return text;
    var rest = text.slice(m[0].length);
    if (m[1] && !m[2] && !m[3]) {
      var wrapped = rest.replace(/\s+$/, "");
      if (wrapped.slice(-m[1].length) === m[1]) rest = wrapped.slice(0, -m[1].length).replace(/\s+$/, "");
    }
    return rest;
  }

  function newestQuestion(d) {
    var withTorch = d.generations.filter(function (g) { return g.torch; });
    var last = withTorch[withTorch.length - 1];
    return last && last.torch.next ? blockedQuestionText(last.torch.next) : "";
  }

  function parkedLine(p, tag) {
    return '<span class="bar-line">' + esc(String(p.text).replace(/^[\s*]*Next[^:]*:\**\s*/, "")) + (p.gen ? ' <span class="ch-muted">gen ' + p.gen + "</span>" : "") + (tag ? ' <span class="ch-muted">' + tag + "</span>" : "") + "</span>";
  }

  function parkedHtml(s) {
    var items = s.parked || [];
    var waiting = items.filter(function (p) { return !p.cutByCap; });
    var cut = items.filter(function (p) { return p.cutByCap; });
    var out = "";
    if (waiting.length) out += '<p class="bar-q"><b>Waiting on you</b>' + waiting.map(function (p) { return parkedLine(p); }).join("") + "</p>";
    if (cut.length) out += '<p class="bar-q">' + cut.map(function (p) { return parkedLine(p, "cut by max_chain"); }).join("") + "</p>";
    return out;
  }

  function autotorchPaneRow(d) {
    var rows = herdSessionRows();
    for (var i = d.generations.length - 1; i >= 0; i--) {
      var sid = d.generations[i].sessionId;
      var row = sid && rows.filter(function (r) { return r.sessionId === sid && HERD.isPid(r.pid); })[0];
      if (row) return row;
    }
    return null;
  }

  function autotorchActionHtml(d) {
    var s = d.summary, row = autotorchPaneRow(d);
    var jump = row ? '<button type="button" class="btn" data-hdact="jump" data-hdjump="pid:' + row.pid + '" data-hdpid="' + row.pid + '" data-fk="hdj:pid:' + row.pid + '">Jump to pane</button>' : "";
    var live = s.state === "live";
    var note = live ? '<span class="bar-note">Auto-torch run in its own terminal pane · generation ' + s.latestGen + (s.maxChain ? "/" + s.maxChain : "") + "</span>" : "";
    var end = live ? '<button type="button" class="btn danger" data-ch="stop">Stop</button>' : '<button type="button" class="btn" data-ch="clear">Clear</button>';
    return parkedHtml(s) + '<div class="bar-form">' + note + jump + end + "</div>";
  }

  function closedHtml(s) {
    var reason = s.closed ? s.closed.reason : s.closedReason;
    return '<p class="bar-q bar-q-closed"><b>Closed' + (s.closed && s.closed.by === "generation" ? " by the chain" : "") + "</b>" + esc(reason || "No reason recorded") + "</p>";
  }

  function actionHtml(d) {
    if (d.summary.kind === "autotorch") return autotorchActionHtml(d);
    var state = d.summary.state;
    if (state === "live") {
      var running = liveGen(d);
      var prompt = running ? "Message gen " + running.n : "Message the running generation";
      return '<form class="bar-form" data-message-form="1"><textarea id="ch-message" rows="1" aria-label="' + esc(prompt) + '" placeholder="' + esc(prompt) + '"></textarea>'
        + '<button type="submit" class="btn primary">Send</button><button type="button" class="btn danger" data-ch="stop">Stop</button></form>'
        + (chain.messageNote ? '<p class="bar-note" role="status">' + esc(chain.messageNote) + "</p>" : "");
    }
    var clear = '<button type="button" class="btn" data-ch="clear">Clear</button>';
    if (state === "dead") return '<div class="bar-form"><button type="button" class="btn primary" data-ch="resume">Resume driver</button>' + clear + "</div>";
    if (state === "closed") return closedHtml(d.summary) + '<div class="bar-form">' + clear + "</div>";
    if (state === "stopped" || state === "done") return clear;
    if (state !== "blocked") return "";
    return '<p class="bar-q"><b>Blocked</b>' + esc(newestQuestion(d)) + "</p>"
      + '<form class="bar-form" data-answer-form="1"><textarea id="ch-answer" rows="3" maxlength="2000" aria-label="Your answer" placeholder="Your answer"></textarea>'
      + '<button type="submit" class="btn primary">Send</button>' + clear + "</form>";
  }

  function shortModel(m) { return m ? String(m).replace(/^claude-/, "").replace(/-(\d+)-(\d+)$/, " $1.$2") : ""; }
  function modelEffort(model, effort) { return [shortModel(model), effort].filter(Boolean).join(" · "); }

  function runRunsAs(d, s) {
    var gens = d ? d.generations.filter(function (g) { return g.attempts.length; }) : [];
    var g = gens[gens.length - 1], a = g && g.attempts[g.attempts.length - 1];
    if (a && (a.model || a.launch)) return modelEffort(a.model || a.launch.model, a.launch ? a.launch.effort : s.effort);
    return modelEffort(s.model, s.effort);
  }

  function subagentsHtml(attempt) {
    var subs = attempt.subagents || [];
    if (!subs.length) return "";
    return '<span class="gn-fact gn-subs"><span class="gn-label">Subagents</span>' + subs.map(function (x) {
      return '<span class="gn-sub"><b>' + esc(x.type) + (x.count > 1 ? " ×" + x.count : "") + "</b> " + esc(modelEffort(x.model, x.effort) || "model unknown") + "</span>";
    }).join("") + "</span>";
  }

  function paintHead(holder) {
    var d = chain.detail, el = chain.el;
    var s = d ? d.summary : selectedRun();
    if (!s) {
      swap(el.top, '<span class="hd-dot t-mute" aria-hidden="true"></span><div class="rh-title"></div><div class="rh-act"></div>');
      return;
    }
    var live = s.state === "live";
    var end = live ? Date.now() : d && runEnd(d);
    var meta = [live ? "live" : s.state.replace(/-/g, " "), end ? dur(end - toMs(s.started)) : "", dollars(s.cost), runRunsAs(d, s)].filter(Boolean).join(" · ");
    var key = holder && holder.card ? keyLink(holder.card, vocab().data.issueNoun) : "";
    swap(el.top, '<span class="hd-dot t-' + dotTone(s.state) + (live ? " live" : "") + '" aria-hidden="true"></span>'
      + '<div class="rh-title"><div class="rh-line"><h1 class="rh-name">' + esc(runName(s)) + "</h1>" + (key ? '<span class="rh-key">' + key + "</span>" : "") + "</div>"
      + '<span class="rh-meta" title="Cost is a list-price estimate from the model usage, not a bill">' + esc(meta) + "</span></div>"
      + '<div class="rh-act"><button type="button" class="btn rh-more" data-ch="details" data-fk="rh-more" aria-expanded="' + chain.details + '" aria-controls="rh-details">Details' + ICON_CHEV + "</button></div>");
  }

  function detailRow(label, body) { return "<dt>" + esc(label) + "</dt><dd>" + body + "</dd>"; }

  function genFactsHtml(d) {
    var g = genOf(d, chain.gen);
    if (!g) return "";
    var label = "Generation " + g.n;
    if (g.n === 0) return detailRow(label, '<span class="ch-muted">The torch this run started from</span>');
    var live = isLive(d, g);
    var pick = chain.attemptPick[g.n] || g.attempts.length;
    var attempt = g.attempts[pick - 1] || {};
    var turns = g.attempts.reduce(function (sum, a) { return sum + (a.turns || 0); }, 0);
    var several = realGens(d).length > 1;
    return '<dt>' + esc(label) + '</dt><dd class="rd-facts">'
      + ((attempt.model || attempt.launch) ? '<span class="gn-fact"><span class="gn-label">Model</span><b>' + esc(modelEffort(attempt.model || attempt.launch.model, attempt.launch ? attempt.launch.effort : d.summary.effort)) + "</b></span>" : "")
      + '<span class="gn-fact"><b>' + esc(plural(turns, "turn")) + "</b></span>"
      + (several && !live && g.attempts.some(function (a) { return a.cost != null; }) ? '<span class="gn-fact"><b>' + esc(dollars(g.cost)) + "</b></span>" : "")
      + (attempt.sessionId ? '<span class="gn-sid"><code title="' + esc(attempt.sessionId) + '">' + esc(attempt.sessionId.slice(0, 8)) + '</code><button type="button" class="ibtn" data-copy="' + esc(attempt.sessionId)
        + '" data-what="session id" aria-label="Copy session id">' + ICON_COPY + "</button></span>" : "")
      + subagentsHtml(attempt) + "</dd>";
  }

  function paintDetails(holder) {
    var el = chain.el.details, d = chain.detail;
    el.hidden = !chain.details;
    if (!chain.details) return;
    var s = d ? d.summary : selectedRun();
    swap(el, '<dl class="rd">'
      + (s ? detailRow("Goal", "<p>" + esc(s.goal) + "</p>" + (s.check ? '<p class="ch-muted">check <code>' + esc(s.check) + "</code></p>" : "")) : "")
      + relatedHtml(null, true, holder)
      + (d ? genFactsHtml(d) : "") + "</dl>");
  }

  function paintBar() {
    var d = chain.detail, el = chain.el.bar;
    var html = d ? actionHtml(d) : "";
    el.hidden = !html;
    el.classList.toggle("blocked", !!d && d.summary.state === "blocked");
    if (swap(el, html)) {
      var box = el.querySelector("#ch-answer");
      if (box) box.value = chain.answerText;
      var message = el.querySelector("#ch-message");
      if (message) message.value = chain.messageText;
    }
  }

  // ---- generations panel -------------------------------------------------------------
  function genTitle(d, g) {
    var live = isLive(d, g);
    if (g.n === 0) return "Generation 0 · opener torch";
    return ["Generation " + g.n, live ? "running" : g.state.replace(/-/g, " "), dur(g.durationMs), live ? "cost after it ends" : dollars(g.cost),
      g.contextTokens ? "context " + kTokens(g.contextTokens) + (g.torch ? " at hand-off" : "") : null].filter(Boolean).join(" · ");
  }

  function genState(d, g) { return isLive(d, g) ? "running" : g.state; }
  function genTone(d, g) { return GEN_CHIP_TONES[genState(d, g)] || tone(genState(d, g))[0]; }

  function genChip(d, g, picked) {
    var state = g.n === 0 ? "opener" : genState(d, g).replace(/-/g, " ");
    return '<button type="button" aria-pressed="' + picked + '" tabindex="' + (picked ? 0 : -1) + '" class="gn'
      + '" data-ch="gen" data-v="' + g.n + '" data-fk="gen:' + g.n + '" aria-label="Generation ' + g.n + ", " + esc(state) + '" title="' + esc(genTitle(d, g)) + '">'
      + (picked ? "Gen " : '<i class="st-dot t-' + genTone(d, g) + '" aria-hidden="true"></i>') + g.n + "</button>";
  }

  function genPick(d, g) {
    var pick = chain.attemptPick[g.n] || g.attempts.length;
    var toneName = g.n === 0 ? "mute" : genTone(d, g);
    return '<span class="gn-pick t-' + toneName + '">' + genChip(d, g, true)
      + '<span class="gn-state">' + esc(g.n === 0 ? "opener" : genState(d, g).replace(/-/g, " ")) + "</span>"
      + (g.attempts.length > 1 ? '<span class="gn-sep" aria-hidden="true"></span><span class="gn-att" role="group" aria-label="Attempt"><span class="gn-label">Attempt</span><span class="gn-att-set">' + g.attempts.map(function (a, i) {
        return '<button type="button" data-ch="attempt" data-v="' + (i + 1) + '" data-fk="att:' + (i + 1) + '" aria-pressed="' + (i + 1 === pick) + '">' + (i + 1) + "</button>";
      }).join("") + "</span></span>" : "")
      + "</span>";
  }

  function realGens(d) { return d.generations.filter(function (g) { return g.n > 0; }); }
  function hasPicks(d) { var real = realGens(d); return real.length > 1 || real.some(function (g) { return g.attempts.length > 1; }); }

  function paintTally(d) {
    var live = liveGen(d);
    var needed = d.generations.filter(function (g) { return g.state === "blocked" || g.state === "answered"; }).length;
    var retries = d.generations.reduce(function (sum, g) { return sum + Math.max(0, g.attempts.length - 1); }, 0);
    swap(chain.el.tally, (live && !chain.following ? '<button type="button" class="btn" data-ch="follow">Follow live</button>' : "")
      + (needed || retries ? '<span class="gn-tally">' + [needed ? '<b class="t-warn">' + needed + "</b> needed you" : "", retries ? "<b>" + retries + "</b> " + (retries === 1 ? "retry" : "retries") : ""].filter(Boolean).join(" · ") + "</span>" : ""));
  }

  function paintChips(d) {
    var el = chain.el.chips;
    swap(el, '<div class="gn-chips" role="group" aria-label="Generations">' + d.generations.map(function (g) {
      return g.n === chain.gen ? genPick(d, g) : genChip(d, g, false);
    }).join("") + "</div>");
    if (chain.focusGen !== null) {
      var target = el.querySelector('.gn[data-v="' + chain.focusGen + '"]');
      if (target) target.focus();
      chain.focusGen = null;
    }
  }

  function genMeter(label, part, whole, text, cls) {
    return '<span class="gn-fact"><span class="gn-label">' + label + "</span>"
      + (whole ? '<span class="gn-bar' + (cls ? " " + cls : "") + '" title="' + label + " " + esc(text) + '" aria-hidden="true"><i style="width:' + percent(part, whole).toFixed(1) + '%"></i></span>' : "")
      + "<b>" + esc(text) + "</b></span>";
  }

  function paintMeters(d) {
    var el = chain.el.meters;
    var g = genOf(d, chain.gen);
    if (!g || g.n === 0) { swap(el, ""); return; }
    var live = isLive(d, g), cut = d.summary.cut;
    var elapsed = live && d.live && d.live.n === g.n ? d.live.elapsedMs : g.durationMs;
    var cap = live && d.live ? d.live.wallClockMs : null;
    var several = realGens(d).length > 1;
    swap(el, (g.contextTokens ? genMeter("Context", g.contextTokens, cut, kTokens(g.contextTokens) + (cut ? " / " + kTokens(cut) : "")) : "")
      + (several || cap ? genMeter("Time", elapsed, cap, dur(elapsed) + (cap ? " / " + dur(cap) + " cap" : ""), "time") : ""));
  }

  function paintGenerations() {
    var d = chain.detail, el = chain.el;
    if (!d) { el.gens.hidden = true; return; }
    var picks = hasPicks(d);
    el.chips.hidden = !picks; el.tally.hidden = !picks;
    paintTally(d); paintChips(d); paintMeters(d);
    el.gens.hidden = !picks && !el.meters.innerHTML;
  }

  // ---- feed models --------------------------------------------------------------------
  function feedModel(sel, n) {
    var key = sel + "#" + n;
    if (chain.feeds[key]) return chain.feeds[key];
    var el = document.createElement("div");
    el.className = "fd";
    el.setAttribute("data-f", chain.filter);
    el.innerHTML = '<div class="fd-top"></div><p class="fd-empty">Loading…</p><div class="fd-bottom"></div>';
    var m = {
      key: key, n: n, base: runBase(sel), el: el, top: el.children[0], empty: el.children[1], bottom: el.children[2],
      secs: [], tools: {}, stamps: [], msgs: {}, torchTool: null, book: null, buckets: { before: [], launches: [] }, next: 0, size: 0, loaded: false, loading: false, pendingFinal: false, count: 0,
      unseen: 0, scrollTop: 0, stick: false, sigs: { top: null, bottom: null, driver: null, book: null },
      openTasks: [], lastTs: null, pulse: element('<div class="fd-pulse" hidden><span class="fd-st" aria-hidden="true"></span><span class="fd-pulset"><span class="fd-pull"></span><span class="fd-puld"></span><span class="fd-pulm"></span></span></div>'),
    };
    el.appendChild(m.pulse);
    chain.feeds[key] = m;
    return m;
  }

  function nearBottom(sc) { return sc.scrollHeight - sc.scrollTop - sc.clientHeight < 48; }

  function paintPill() {
    var m = chain.mounted, pill = chain.el.pill;
    pill.hidden = !m || m.unseen <= 0;
    if (m) pill.textContent = "↓ " + m.unseen + " new";
  }

  function onFeedScroll() {
    var m = chain.mounted;
    if (m && m.unseen && nearBottom(chain.el.scroll)) { m.unseen = 0; paintPill(); }
  }

  function mountFeed() {
    var d = chain.detail;
    if (!d || chain.gen === null) return;
    var m = feedModel(chain.sel, chain.gen);
    if (chain.mounted === m) return;
    if (chain.mounted) { chain.mounted.scrollTop = chain.el.scroll.scrollTop; chain.mounted.stick = nearBottom(chain.el.scroll); }
    chain.mounted = m;
    chain.el.scroll.textContent = "";
    chain.el.scroll.appendChild(m.el);
    m.el.setAttribute("data-f", chain.filter);
    applySearch(m);
    chain.el.scroll.scrollTop = m.stick ? chain.el.scroll.scrollHeight : m.scrollTop;
    paintPill();
  }

  function syncFeed() {
    var d = chain.detail;
    if (!d || chain.gen === null) return;
    mountFeed();
    var m = chain.mounted, g = genOf(d, m.n);
    if (!g) return;
    syncTop(m, d, g);
    syncDriver(m, g);
    paintBottom(m, d, g);
    paintPulse(m);
    var live = isLive(d, g);
    if (m.loading) return;
    if (m.loaded && !live && !m.pendingFinal) return;
    m.pendingFinal = live;
    fetchFeed(m);
  }

  function fetchFeed(m) {
    m.loading = true;
    api(m.base + "/gen/" + m.n + "/feed?from=" + m.next).then(function (res) {
      if (res.size < m.next) {
        delete chain.feeds[m.key];
        if (chain.mounted === m) { chain.mounted = null; syncFeed(); }
        return;
      }
      var first = !m.loaded;
      m.next = res.next; m.size = res.size; m.loaded = true;
      if (res.items.length) ingest(m, res.items, first);
      m.loading = false;
      m.empty.hidden = m.count > 0 || m.n === 0;
      m.empty.textContent = "Nothing recorded for this generation yet.";
      settleTools(m);
      paintBottom(m);
      paintPulse(m);
      if (res.items.length && res.next < res.size) fetchFeed(m);
    }, function (e) {
      m.loading = false;
      if (!m.loaded) { m.empty.hidden = false; m.empty.textContent = "Could not load the feed: " + e.message; }
    });
  }

  function sinceText(ms) { return ms < 60000 ? Math.floor(ms / 1000) + "s" : dur(ms); }

  function firstLine(text) { return String(text).split(/\r?\n/)[0].trim(); }

  function pulseText(m, d, g) {
    var now = Date.now();
    var lastEvent = m.lastTs === null ? "" : " · last event " + sinceText(now - m.lastTs) + " ago";
    if (d.live && d.live.n === g.n && d.live.alive === false) return { busy: false, lead: "Generation process is not running", detail: "", meta: lastEvent };
    if (m.openTasks.length) {
      var latest = m.openTasks[m.openTasks.length - 1];
      return { busy: true, lead: "Waiting on " + plural(m.openTasks.length, "background agent") + ": ", detail: String(latest.description),
        meta: (latest.at === null ? "" : " · running " + sinceText(now - latest.at)) + lastEvent };
    }
    var running = null;
    Object.keys(m.tools).forEach(function (id) {
      var t = m.tools[id];
      if (t.el.getAttribute("data-s") === "run") running = t;
    });
    if (running) {
      var at = Date.parse(running.item.ts);
      return { busy: true, lead: "Running ", detail: String(running.item.name), meta: (isFinite(at) ? " · " + sinceText(now - at) : "") + lastEvent };
    }
    return { busy: true, lead: "Working", detail: "", meta: lastEvent };
  }

  function paintPulse(m) {
    var d = chain.detail, g = d && genOf(d, m.n);
    var show = !!g && m.loaded && isLive(d, g);
    var sc = chain.el.scroll, stick = chain.mounted === m && nearBottom(sc), height = sc.scrollHeight;
    m.pulse.hidden = !show;
    if (show) {
      var state = pulseText(m, d, g), parts = m.pulse.lastChild.children;
      m.pulse.setAttribute("data-s", state.busy ? "busy" : "idle");
      m.pulse.title = state.lead + state.detail + state.meta;
      parts[0].textContent = state.lead;
      parts[1].textContent = firstLine(state.detail);
      parts[2].textContent = state.meta;
    }
    if (stick && sc.scrollHeight !== height) sc.scrollTop = sc.scrollHeight;
  }

  function settleTools(m) {
    var d = chain.detail, g = d && genOf(d, m.n);
    if (!g || isLive(d, g)) return;
    Object.keys(m.tools).forEach(function (id) {
      var t = m.tools[id];
      if (t.el.getAttribute("data-s") === "run") { t.lost = true; paintTool(t); if (t.built) fillResult(t); }
    });
  }

  // ---- feed items -----------------------------------------------------------------------
  function element(html) {
    var box = document.createElement("div");
    box.innerHTML = html;
    return box.firstElementChild;
  }

  function sectionOf(m, k) {
    while (m.secs.length < Math.max(1, k)) {
      var n = m.secs.length + 1;
      var el = element('<section class="fd-att" data-k="attempt"><div class="fd-div"><span class="fd-divl">Attempt ' + n + '</span><span class="fd-divm"></span><span class="fd-drv"></span></div>'
        + '<div class="fd-items"></div><div class="fd-tail"></div></section>');
      var sec = { el: el, n: n, meta: el.querySelector(".fd-divm"), drv: el.querySelector(".fd-drv"), items: el.querySelector(".fd-items"), tail: el.querySelector(".fd-tail"), sig: null };
      m.secs.push(sec);
      m.el.insertBefore(el, m.bottom);
    }
    return m.secs[Math.max(1, k) - 1];
  }

  function driverLineHtml(l) { return '<div class="fd-drvl"><time>' + esc(clock(l.ts)) + "</time>" + esc(l.display) + "</div>"; }

  function driverPlan(m) {
    var plan = m.secs.map(function () { return { head: null, tail: [] }; });
    var orphans = m.buckets.before.slice();
    m.buckets.launches.forEach(function (b) {
      if (b.first < 0 || b.first >= m.secs.length) { orphans = orphans.concat([b.head], b.tail); return; }
      plan[b.first].head = b.head;
      var at = Math.min(b.last, m.secs.length - 1);
      plan[at].tail = plan[at].tail.concat(b.tail);
    });
    return { plan: plan, orphans: orphans };
  }

  function paintDrivers(m) {
    var p = driverPlan(m);
    m.secs.forEach(function (sec, i) {
      var sig = JSON.stringify(p.plan[i]);
      if (sig === sec.sig) return;
      sec.sig = sig;
      sec.drv.textContent = p.plan[i].head ? p.plan[i].head.display : "";
      sec.tail.innerHTML = p.plan[i].tail.map(driverLineHtml).join("");
    });
    return p.orphans;
  }

  function syncDriver(m, g) {
    var starts = (g.attempts || []).map(function (a) { return a.startedAt ? Date.parse(a.startedAt) : null; });
    var sig = JSON.stringify([g.driverLines || [], starts]);
    if (sig === m.sigs.driver) return;
    m.sigs.driver = sig;
    var buckets = { before: [], launches: [] };
    (g.driverLines || []).forEach(function (l) {
      if (l.kind === "launch") buckets.launches.push({ head: l, tail: [], at: Date.parse(l.ts), first: -1, last: -1 });
      else (buckets.launches.length ? buckets.launches[buckets.launches.length - 1].tail : buckets.before).push(l);
    });
    var owner = -1;
    starts.forEach(function (t, i) {
      if (t !== null) {
        owner = -1;
        buckets.launches.forEach(function (b, k) { if (b.at <= t) owner = k; });
      }
      if (owner < 0) return;
      var b = buckets.launches[owner];
      if (b.first < 0) b.first = i;
      b.last = i;
    });
    m.buckets = buckets;
  }

  function syncTop(m, d, g) {
    var from = g.from, src = from === null ? null : genOf(d, from);
    var sig = JSON.stringify([from, src && src.torch && src.torch.body]);
    if (sig === m.sigs.top) return;
    m.sigs.top = sig;
    m.top.innerHTML = from === null ? "" : '<details class="fi fd-book" data-k="bookend"><summary>Started from gen-' + from + " torch</summary>"
      + '<div class="md">' + (src && src.torch ? md(src.torch.body) : '<p class="ch-muted">No torch file found.</p>') + "</div></details>";
  }

  function torchBookHtml(g) {
    var t = g.torch, question = t.blocked && !t.answered;
    return '<details class="fi fd-book' + (question ? " is-q" : "") + '" data-k="bookend"><summary>'
      + (question ? "<b>Blocked</b>" + esc(blockedQuestionText(t.next)) : "Wrote gen-" + g.n + " torch" + (t.blocked ? " (blocked, answered)" : "")) + "</summary>"
      + '<div class="md">' + md(t.body) + "</div></details>";
  }

  function placeTorchBook(m, g) {
    var anchor = g.torch && m.torchTool && m.torchTool.top;
    if (!anchor) {
      if (m.book && m.book.parentNode) m.book.parentNode.removeChild(m.book);
      m.book = null; m.sigs.book = null;
      return false;
    }
    var sig = JSON.stringify(g.torch);
    if (!m.book || sig !== m.sigs.book) {
      var open = !!m.book && m.book.open;
      m.book = element(torchBookHtml(g));
      m.book.open = open;
      m.sigs.book = sig;
    }
    if (m.book.previousSibling !== anchor) anchor.parentNode.insertBefore(m.book, anchor.nextSibling);
    return true;
  }

  function messageHtml(msg) {
    var delivered = msg.state === "delivered";
    return '<div class="fi fd-msg" data-k="message" data-s="' + esc(msg.state) + '"><div class="fd-msgh"><b>Message sent</b>'
      + '<span class="fd-msgst">' + (delivered ? "Delivered" + (msg.deliveredAt ? " " + esc(clock(msg.deliveredAt)) : "") : "Queued") + "</span>"
      + "<time>" + esc(clock(msg.ts)) + '</time></div><div class="fd-msgb">' + esc(msg.text) + "</div></div>";
  }

  function syncMessageRow(m, msg) {
    var sig = JSON.stringify([msg.state, msg.deliveredAt, msg.text]);
    var slot = m.msgs[msg.id] || (m.msgs[msg.id] = { el: null, sig: null });
    if (sig === slot.sig) return slot.el;
    var el = element(messageHtml(msg));
    el._q = "message sent " + msg.state + " " + msg.text.toLowerCase();
    el.classList.toggle("nomatch", !!chain.query && el._q.indexOf(chain.query) < 0);
    if (slot.el && m.el.contains(slot.el)) slot.el.parentNode.replaceChild(el, slot.el);
    slot.el = el; slot.sig = sig;
    return el;
  }

  function lastStampAtOrBefore(m, ts) {
    var at = Date.parse(ts);
    for (var i = m.stamps.length - 1; i >= 0; i--) if (m.stamps[i].t <= at) return i;
    return -1;
  }

  function sitsBetween(m, el, after, before) {
    return m.el.contains(el)
      && (!after || !!(after.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING))
      && (!before || !!(before.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_PRECEDING));
  }

  function placeMessages(m, g) {
    if (!m.loaded) return;
    var sc = chain.el.scroll, stick = chain.mounted === m && nearBottom(sc), moved = false;
    (g.messages || []).forEach(function (msg) {
      var el = syncMessageRow(m, msg), at = lastStampAtOrBefore(m, msg.ts);
      var after = at >= 0 ? m.stamps[at].el : null, next = m.stamps[at + 1], before = next ? next.el : null;
      if (!after && !before) {
        if (m.el.contains(el)) return;
        sectionOf(m, m.secs.length).items.appendChild(el);
      } else {
        if (sitsBetween(m, el, after, before)) return;
        var home = (after || before).parentNode;
        home.insertBefore(el, before && before.parentNode === home ? before : null);
      }
      moved = true;
    });
    if (moved && stick) sc.scrollTop = sc.scrollHeight;
  }

  function paintBottom(m, d, g) {
    d = d || chain.detail;
    g = g || (d && genOf(d, m.n));
    if (!g) return;
    var live = isLive(d, g), t = g.torch;
    var inline = placeTorchBook(m, g);
    placeMessages(m, g);
    var orphans = paintDrivers(m);
    var sig = JSON.stringify([live, g.state, t, orphans, inline]);
    if (sig === m.sigs.bottom) return;
    m.sigs.bottom = sig;
    var html = "";
    if (t) {
      if (!inline) html = torchBookHtml(g);
    } else if (!live && g.n > 0) {
      html = '<div class="fi fd-outcome t-' + tone(g.state)[0] + '" data-k="bookend">' + glyph(g.state) + esc(OUTCOME[g.state] || g.state) + "</div>";
    }
    html += orphans.map(driverLineHtml).join("");
    m.bottom.innerHTML = html;
  }

  function haystack(m, row, text) {
    row._q = (row._q || "") + " " + String(text || "").toLowerCase();
    if (chain.query && row.parentNode && row.parentNode.classList.contains("fd-items")) row.classList.toggle("nomatch", row._q.indexOf(chain.query) < 0);
  }

  function place(m, it, row, text) {
    var parent = it.parent && m.tools[it.parent];
    var top = row;
    if (parent) {
      parent.kids.appendChild(row);
      parent.count++;
      parent.steps.hidden = false;
      parent.steps.textContent = parent.count + (parent.count === 1 ? " step" : " steps");
      if (it.kind === "tool") { parent.latest = it.name + " " + it.summary; paintSub(parent); }
      top = parent.top;
    } else {
      sectionOf(m, m.secs.length).items.appendChild(row);
      var stamp = it.ts ? Date.parse(it.ts) : NaN;
      if (isFinite(stamp)) m.stamps.push({ t: stamp, el: row });
    }
    haystack(m, top, text);
    return top;
  }

  function trackActivity(m, it) {
    var at = Date.parse(it.ts);
    if (isFinite(at) && (m.lastTs === null || at > m.lastTs)) m.lastTs = at;
    if (it.kind === "attempt") m.openTasks = [];
    if (it.kind !== "task" || it.taskId === null) return;
    m.openTasks = m.openTasks.filter(function (t) { return t.id !== it.taskId; });
    if (it.status === "started") m.openTasks.push({ id: it.taskId, description: it.description, at: m.lastTs });
  }

  function taskOwner(m, it) { return it.kind === "task" && it.toolUseId ? m.tools[it.toolUseId] : null; }

  function addItem(m, it) {
    var row;
    trackActivity(m, it);
    if (it.kind === "attempt") {
      var sec = sectionOf(m, it.attempt);
      sec.meta.textContent = [it.model, it.ts ? clock(it.ts) : ""].filter(Boolean).join(" · ");
    } else if (it.kind === "text") {
      if (/^Goal set: /.test(it.text)) return;
      row = element('<div class="fi fd-text md" data-k="text">' + md(it.text) + "</div>");
      place(m, it, row, it.text);
    } else if (it.kind === "thinking") {
      row = element('<details class="fi fd-think" data-k="think"><summary>Thinking</summary><div class="md">' + md(it.text) + "</div></details>");
      place(m, it, row, it.text);
    } else if (it.kind === "tool") {
      addTool(m, it);
    } else if (it.kind === "result") {
      finishTool(m, it);
    } else if (it.kind === "task") {
      var owner = taskOwner(m, it);
      if (owner) { applyTask(m, owner, it); return; }
      row = element('<div class="fi fd-task" data-k="task" data-s="' + esc(it.status) + '"><span class="fd-taskst">' + esc(it.status) + "</span>" + esc(it.description) + "</div>");
      place(m, it, row, it.description);
    } else if (it.kind === "rate") {
      row = element('<div class="fi fd-rate err" data-k="rate" role="status">Rate limited: ' + esc(it.status)
        + (it.resetsAt ? " · resets " + esc(clock(it.resetsAt * 1000)) : "") + "</div>");
      place(m, it, row, "rate limit " + it.status);
    } else if (it.kind === "end") {
      row = element('<div class="fi fd-end' + (it.isError ? " err" : "") + '" data-k="end"><b>Attempt ended</b>'
        + (it.cost != null ? "<span>" + dollars(it.cost) + "</span>" : "") + (it.turns != null ? "<span>" + plural(it.turns, "turn") + "</span>" : "")
        + (it.durationMs != null ? "<span>" + dur(it.durationMs) + "</span>" : "")
        + (it.isError ? '<span class="fd-flag">error' + (it.subtype ? " · " + esc(it.subtype) : "") + "</span>" : "") + "</div>");
      place(m, it, row, "attempt ended " + (it.subtype || ""));
    }
  }

  function isTorchWrite(m, it) {
    var path = it.input && (it.input.file_path || it.input.path);
    return /^(Write|Edit|MultiEdit)$/.test(it.name) && typeof path === "string" && path.split("/").pop() === RUNS.generationFile(m.n, "torch");
  }

  function addTool(m, it) {
    var row = element('<div class="fi fd-tool" data-k="tool" data-s="run" data-id="' + esc(it.id) + '">'
      + '<div class="fd-th"><button type="button" class="fd-tm" data-ch="tool" aria-expanded="false"><span class="fd-chev" aria-hidden="true"></span>'
      + '<span class="fd-name">' + esc(it.name) + '</span><span class="fd-sum">' + esc(it.summary) + "</span></button>"
      + '<button type="button" class="fd-steps" data-ch="steps" hidden></button><span class="fd-taskst" hidden></span><span class="fd-st" role="img" aria-label="running"></span></div>'
      + '<div class="fd-sub" hidden></div><div class="fd-tb" hidden></div><div class="fd-kids" hidden></div></div>');
    var t = {
      item: it, m: m, el: row, built: false, result: null, full: null, count: 0, top: row, taskStatus: null, lost: false, latest: "", summary: "",
      body: row.querySelector(".fd-tb"), kids: row.querySelector(".fd-kids"), steps: row.querySelector(".fd-steps"), toggle: row.querySelector(".fd-tm"), state: row.querySelector(".fd-st"),
      word: row.querySelector(".fd-taskst"), sub: row.querySelector(".fd-sub"),
    };
    m.tools[it.id] = t;
    if (isTorchWrite(m, it)) m.torchTool = t;
    t.top = place(m, it, row, it.name + " " + it.summary + " " + JSON.stringify(it.input || {}));
    if (it.parent && m.tools[it.parent]) t.top = m.tools[it.parent].top;
    row._tool = t;
  }

  function isAgentTool(t) { return t.item.name === "Agent" || t.item.name === "Task"; }

  function toolOutcome(t) {
    var status = t.taskStatus;
    var open = status === "started";
    var word = status !== null && !open && status !== "completed" && status !== "" ? status : "";
    if ((t.result && t.result.isError) || status === "failed") return { s: "err", word: word };
    if (open || (!t.result && status === null)) return { s: t.lost ? "lost" : "run", word: "" };
    return { s: "ok", word: word };
  }

  function paintSub(t) {
    var text = isAgentTool(t) ? (t.summary || (toolOutcome(t).s === "run" ? t.latest : "")) : "";
    t.sub.textContent = text;
    t.sub.hidden = !text;
  }

  var STATE_LABELS = { run: "running", ok: "ok", err: "error", lost: "no result" };

  function paintTool(t) {
    var o = toolOutcome(t);
    t.el.setAttribute("data-s", o.s);
    t.el.classList.toggle("err", o.s === "err");
    t.state.setAttribute("aria-label", o.word || STATE_LABELS[o.s]);
    t.word.textContent = o.word;
    t.word.hidden = !o.word;
    paintSub(t);
  }

  function applyTask(m, t, it) {
    if (it.status === "started" && t.taskStatus) return;
    t.taskStatus = it.status;
    if (it.status !== "started" && isAgentTool(t)) {
      t.summary = firstLine(it.description);
      haystack(m, t.top, t.summary);
    }
    paintTool(t);
  }

  function finishTool(m, it) {
    var t = m.tools[it.toolUseId];
    if (!t) return;
    t.result = it;
    paintTool(t);
    haystack(m, t.top, it.preview);
    if (t.built) fillResult(t);
    if (t.built && !t.body.hidden) loadImages(m, t);
  }

  function ingest(m, items, first) {
    var sc = chain.el.scroll, mounted = chain.mounted === m;
    var stick = mounted ? nearBottom(sc) : m.stick;
    var d = chain.detail, g = d && genOf(d, m.n);
    var live = !!g && isLive(d, g);
    items.forEach(function (it) { addItem(m, it); });
    var visible = items.filter(function (it) { return it.kind !== "result" && !taskOwner(m, it); }).length;
    m.count += visible;
    if (first) { m.stick = live; stick = live; }
    if (mounted) {
      if (stick) sc.scrollTop = sc.scrollHeight;
      else if (!first) { m.unseen += visible; paintPill(); }
    } else if (!stick) {
      m.unseen += visible;
    }
  }

  // ---- tool rows ------------------------------------------------------------------------
  function codeBlock(label, text, cls) {
    return '<div class="fd-lab">' + esc(label) + '</div><pre class="fd-code' + (cls ? " " + cls : "") + '">' + esc(text) + "</pre>";
  }

  function inputHtml(it) {
    var inp = it.input || {};
    if (it.name === "Bash" && typeof inp.command === "string") {
      return codeBlock("Command", inp.command) + (inp.description ? '<p class="fd-note">' + esc(inp.description) + "</p>" : "");
    }
    if (it.name === "Edit" && typeof inp.old_string === "string") {
      return '<p class="fd-note mono">' + esc(inp.file_path || "") + (inp.replace_all ? " (all matches)" : "") + "</p>"
        + codeBlock("Old", inp.old_string, "fd-old") + codeBlock("New", inp.new_string || "", "fd-new");
    }
    if (it.name === "Write" && typeof inp.content === "string") {
      return '<p class="fd-note mono">' + esc(inp.file_path || "") + "</p>" + codeBlock("Content", inp.content);
    }
    return codeBlock("Input", JSON.stringify(inp, null, 2));
  }

  function fillResult(t) {
    var box = t.body.querySelector(".fd-res");
    var s = t.el.getAttribute("data-s");
    if (!t.result) {
      box.innerHTML = '<p class="fd-note">' + (s === "lost" ? "No result was recorded." : "Waiting for the result…") + "</p>";
      return;
    }
    var text = t.full !== null ? t.full : t.result.preview;
    box.innerHTML = codeBlock(t.result.isError ? "Error" : "Result", text || "(empty)", t.result.isError ? "fd-bad" : "")
      + (t.result.truncated && t.full === null ? '<button type="button" class="link" data-ch="full">Show full output</button>' : "")
      + (t.result.images ? '<div class="fd-imgs">' + (t.images ? t.images.map(imageHtml).join("") : '<p class="fd-note">Loading ' + plural(t.result.images, "image") + "…</p>") + "</div>" : "");
  }

  function imageSrc(block) {
    var src = block && block.source;
    if (!src) return "";
    if (src.type === "base64" && /^image\/[\w.+-]+$/.test(src.media_type) && typeof src.data === "string") return "data:" + src.media_type + ";base64," + src.data;
    return src.type === "url" && /^https?:\/\//i.test(src.url) ? src.url : "";
  }

  function imageHtml(block) {
    var src = imageSrc(block);
    return src ? '<img class="fd-img" data-ch="zoom" src="' + esc(src) + '" alt="Tool result image">' : "";
  }

  function toolResultBlocks(event, id) {
    var blocks = event && event.message && Array.isArray(event.message.content) ? event.message.content : [];
    var block = blocks.filter(function (b) { return b && b.type === "tool_result" && b.tool_use_id === id; })[0];
    return block && Array.isArray(block.content) ? block.content : [];
  }

  function loadImages(m, t) {
    if (t.images || t.imagesLoading || !t.result || !t.result.images) return;
    t.imagesLoading = true;
    api(m.base + "/gen/" + m.n + "/line?at=" + t.result.at).then(function (res) {
      t.images = toolResultBlocks(res.event, t.item.id).filter(function (b) { return b && b.type === "image"; });
      t.imagesLoading = false;
      if (t.built) fillResult(t);
    }, function (e) {
      t.imagesLoading = false;
      t.el.querySelector(".fd-imgs").innerHTML = '<p class="fd-note">Could not load the images.</p>';
      toast(e.message, true);
    });
  }

  function setToolOpen(t, open) {
    if (open && !t.built) {
      t.built = true;
      t.body.innerHTML = inputHtml(t.item) + '<div class="fd-res"></div>';
      fillResult(t);
    }
    if (open && t.result && t.result.images) loadImages(t.m, t);
    t.body.hidden = !open;
    t.toggle.setAttribute("aria-expanded", String(open));
    t.el.classList.toggle("open", open);
  }

  function fullResultText(event, id) {
    var blocks = event && event.message && Array.isArray(event.message.content) ? event.message.content : [];
    var block = blocks.filter(function (b) { return b && b.type === "tool_result" && b.tool_use_id === id; })[0];
    if (!block) return "";
    var text = typeof block.content === "string" ? block.content : (block.content || []).map(function (b) {
      return b.type === "text" ? b.text : b.type === "image" ? "[image]" : "";
    }).join("\n");
    return text.length > 400000 ? text.slice(0, 400000) + "\n… [" + (text.length - 400000) + " more chars not shown]" : text;
  }

  function showFull(m, t, btn) {
    btn.disabled = true; btn.textContent = "Loading…";
    api(m.base + "/gen/" + m.n + "/line?at=" + t.result.at).then(function (res) {
      t.full = fullResultText(res.event, t.item.id);
      fillResult(t);
    }, function (e) { btn.disabled = false; btn.textContent = "Show full output"; toast(e.message, true); });
  }

  // ---- toolbar -----------------------------------------------------------------------------
  function paintFilters() {
    chain.root.querySelectorAll('[data-ch="filter"]').forEach(function (b) { b.setAttribute("aria-pressed", String(b.dataset.v === chain.filter)); });
    if (chain.mounted) chain.mounted.el.setAttribute("data-f", chain.filter);
  }

  function searchShown() { return chain.searchOpen || !!chain.query; }

  function paintSearch() {
    var open = searchShown();
    chain.el.tools.classList.toggle("q-open", open);
    chain.el.sq.setAttribute("aria-expanded", String(open));
  }

  function closeSearch() {
    chain.searchOpen = false;
    chain.el.search.value = "";
    chain.query = "";
    if (chain.mounted) applySearch(chain.mounted);
    paintSearch();
  }

  function toggleSearch() {
    if (chain.query || !chain.searchOpen) {
      chain.searchOpen = true;
      paintSearch();
      chain.el.search.focus();
      return;
    }
    closeSearch();
  }

  function applySearch(m) {
    m.el.querySelectorAll(".fd-items > .fi").forEach(function (row) {
      row.classList.toggle("nomatch", !!chain.query && row.dataset.k !== "bookend" && (row._q || "").indexOf(chain.query) < 0);
    });
  }

  function expandAll(open) {
    var m = chain.mounted;
    if (!m) return;
    Object.keys(m.tools).forEach(function (id) {
      var t = m.tools[id];
      setToolOpen(t, open);
      t.kids.hidden = !open || !t.count;
    });
    m.el.querySelectorAll(".fd-think").forEach(function (x) { x.open = open; });
  }

  // ---- files ----------------------------------------------------------------------------------
  function showPanes() {
    var el = chain.el, assets = chain.view === "assets";
    el.file.hidden = assets || !chain.file;
    el.gen.hidden = assets || !!chain.file;
    el.ft.hidden = assets || !!chain.file;
    el.assets.hidden = !assets;
    el.browse.hidden = !!chain.assets.viewer;
    el.aview.hidden = !chain.assets.viewer;
  }

  var PANE_SCROLLS = ["fbody", "alist", "abody"];

  function holdScrolls() {
    var el = chain.el, m = chain.mounted;
    if (m && el.scroll.offsetParent) { m.scrollTop = el.scroll.scrollTop; m.stick = nearBottom(el.scroll); }
    PANE_SCROLLS.forEach(function (k) { if (el[k].offsetParent) chain.paneScroll[k] = el[k].scrollTop; });
  }

  function releaseScrolls() {
    var el = chain.el, m = chain.mounted;
    if (m && el.scroll.offsetParent) el.scroll.scrollTop = m.stick ? el.scroll.scrollHeight : m.scrollTop;
    PANE_SCROLLS.forEach(function (k) { if (el[k].offsetParent) el[k].scrollTop = chain.paneScroll[k] || 0; });
  }

  function paintFile() {
    var f = chain.file;
    if (!f) return;
    chain.el.fname.textContent = f.path;
    chain.el.fbody.innerHTML = f.error ? '<p class="err">' + esc(f.error) + "</p>" : f.text === null ? '<p class="ch-muted">Loading…</p>'
      : (f.truncated ? '<p class="ch-muted">Showing the end of a large file.</p>' : "")
        + (/\.md$/.test(f.path) ? '<div class="md">' + md(f.text) + "</div>" : '<pre class="fd-code">' + esc(f.text) + "</pre>");
  }

  function openFile(path) {
    var sel = chain.sel;
    holdScrolls();
    chain.file = { path: path, text: null };
    chain.view = "history";
    paintViewTabs(); showPanes(); paintFile();
    chain.el.fbody.scrollTop = 0;
    api(runBase(sel) + "/file?path=" + encodeURIComponent(path)).then(function (res) {
      if (chain.file && chain.file.path === path && sel === chain.sel) { chain.file.text = res.text; chain.file.truncated = res.truncated; paintFile(); }
    }, function (e) {
      if (chain.file && chain.file.path === path) { chain.file.error = e.message; paintFile(); }
    });
  }

  function closeFile() {
    chain.file = null;
    showPanes();
    if (chain.mounted) chain.el.scroll.scrollTop = chain.mounted.stick ? chain.el.scroll.scrollHeight : chain.mounted.scrollTop;
  }

  // ---- assets ---------------------------------------------------------------------------------
  var ASSET_POLL_MS = 10000;
  var ASSET_ACTIONS = [["all", "All"], ["read", "Read"], ["write", "Written"], ["edit", "Edited"]];
  var ASSET_KINDS = [["all", "All"], ["image", "Images"], ["code", "Code"], ["doc", "Docs"], ["data", "Data"], ["other", "Other"]];
  var ASSET_BADGES = [["read", "read"], ["edit", "edited"], ["write", "written"]];

  function newAssets() { return { list: null, error: null, at: 0, busy: false, live: false, query: "", action: "all", kind: "all", viewer: null }; }

  function fileSize(n) {
    if (!isFinite(n)) return "";
    return n < 1024 ? n + " B" : n < 1048576 ? (n / 1024).toFixed(1) + " KB" : (n / 1048576).toFixed(1) + " MB";
  }

  function splitPath(path) {
    var cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
    return { dir: cut > 0 ? path.slice(0, cut + 1) : "", name: path.slice(cut + 1) || path };
  }

  function assetMatches(x, f) {
    var query = f.query.trim().toLowerCase();
    if (query && x.path.toLowerCase().indexOf(query) < 0) return false;
    if (f.action !== "all" && !(x.actions && x.actions[f.action] > 0)) return false;
    return f.kind === "all" || x.kind === f.kind;
  }

  function assetChipsHtml(a) {
    if (!a.list) return "";
    function group(name, label, options) {
      return '<div class="ft-chips" role="group" aria-label="' + label + '">' + options.map(function (o) {
        var f = { query: a.query, action: a.action, kind: a.kind };
        f[name] = o[0];
        var n = a.list.filter(function (x) { return assetMatches(x, f); }).length;
        return '<button type="button" data-ch="afilter" data-g="' + name + '" data-v="' + o[0] + '" data-fk="af:' + name + ":" + o[0] + '" aria-pressed="' + (a[name] === o[0]) + '">'
          + o[1] + ' <span class="as-n">' + n + "</span></button>";
      }).join("") + "</div>";
    }
    return group("action", "Filter by action", ASSET_ACTIONS) + group("kind", "Filter by kind", ASSET_KINDS);
  }

  function assetRowHtml(x) {
    var p = splitPath(x.path), acts = x.actions || {}, gens = x.gens || [];
    var badges = ASSET_BADGES.filter(function (b) { return acts[b[0]] > 0; }).map(function (b) {
      return '<span class="as-b as-b-' + b[0] + '">' + b[1] + " " + acts[b[0]] + "</span>";
    }).join("");
    return '<button type="button" class="as-row" data-ch="asset" data-v="' + esc(x.path) + '" data-fk="as:' + esc(encodeURIComponent(x.path)) + '" title="' + esc(x.path) + '">'
      + '<span class="as-name">' + esc(p.name) + "</span>"
      + '<span class="as-badges">' + badges + (x.exists === false ? '<span class="pill warn">missing</span>' : "") + "</span>"
      + '<span class="as-dir"><bdi>' + esc(p.dir) + "</bdi></span>"
      + '<span class="as-meta">' + (gens.length ? "gen " + esc(gens.join(", ")) + " · " : "") + esc(ago(x.lastTs)) + "</span></button>";
  }

  function assetListHtml(a) {
    if (!a.list) return a.error ? '<p class="err as-empty">Could not load assets: ' + esc(a.error) + "</p>" : '<p class="ch-muted as-empty">Loading assets…</p>';
    if (!a.list.length) return '<p class="ch-muted as-empty">This run has not touched any files.</p>';
    var rows = a.list.filter(function (x) { return assetMatches(x, a); });
    if (!rows.length) return '<p class="ch-muted as-empty">No assets match these filters.</p>';
    return rows.map(assetRowHtml).join("");
  }

  function paintViewTabs() {
    var a = chain.assets;
    chain.el.tabs.forEach(function (b) {
      b.setAttribute("aria-pressed", String(b.dataset.v === chain.view));
      if (b.dataset.v !== "assets") return;
      var text = "Assets" + (a.list ? " (" + a.list.length + ")" : "");
      if (b.textContent !== text) b.textContent = text;
    });
  }

  function paintAssets() {
    var a = chain.assets, el = chain.el;
    paintViewTabs();
    if (chain.view !== "assets" || a.viewer) return;
    if (document.activeElement !== el.aq && el.aq.value !== a.query) el.aq.value = a.query;
    swap(el.achips, assetChipsHtml(a));
    var top = el.alist.scrollTop;
    if (swap(el.alist, assetListHtml(a))) el.alist.scrollTop = top;
  }

  function fetchAssets() {
    var a = chain.assets, sel = chain.sel;
    a.busy = true;
    a.live = chain.detail.summary.state === "live";
    api(runBase(sel) + "/assets").then(function (res) {
      a.list = res.assets || []; a.error = null;
    }, function (e) { a.error = e.message; })
      .then(function () {
        a.busy = false; a.at = Date.now();
        if (chain.assets === a) paintAssets();
      });
  }

  function ensureAssets() {
    var a = chain.assets, d = chain.detail;
    if (chain.view !== "assets" || !d || !chain.sel || a.busy || document.hidden || !chainOpen()) return;
    var live = d.summary.state === "live";
    if (!a.at || (a.live && !live)) return fetchAssets();
    if (!a.viewer && (live || a.error) && Date.now() - a.at >= ASSET_POLL_MS) fetchAssets();
  }

  function setView(view) {
    if (view === chain.view) return;
    holdScrolls();
    chain.view = view;
    showPanes(); paintAssets(); ensureAssets();
    releaseScrolls();
  }

  function setAssetFilter(group, value) {
    chain.assets[group] = value;
    paintAssets();
  }

  function viewerBodyHtml(v) {
    var d = v.data;
    if (v.error) return '<p class="err">' + esc(v.error) + "</p>";
    if (!d) return '<p class="ch-muted">Loading…</p>';
    if (!d.exists) return '<p class="ch-muted">File no longer exists on disk</p>';
    if (typeof d.base64 === "string" && /^image\/[\w.+-]+$/.test(d.mediaType || "")) {
      return '<img class="fd-img as-img" data-ch="zoom" src="data:' + esc(d.mediaType) + ";base64," + esc(d.base64) + '" alt="' + esc(splitPath(v.path).name) + '">';
    }
    if (typeof d.text === "string") {
      return (d.truncated ? '<p class="ch-muted as-trunc">Truncated: only part of this file is shown.</p>' : "") + '<pre class="fd-code">' + esc(d.text) + "</pre>";
    }
    return '<p class="ch-muted">No preview for this file type.</p>';
  }

  function viewerHeadHtml(v) {
    var info = v.data || chain.assets.list && chain.assets.list.filter(function (x) { return x.path === v.path; })[0] || {};
    var size = info.exists === false ? "" : fileSize(info.size);
    return '<div class="fv-h"><button type="button" class="btn" data-ch="aback" data-fk="as-back">← Back</button><b class="mono as-vname">' + esc(splitPath(v.path).name) + "</b>"
      + copyBtn(v.path, "path", ICON_COPY) + "</div>"
      + '<p class="as-vmeta mono">' + esc(v.path) + (size ? " · " + esc(size) : "") + "</p>"
      + '<p class="as-vnote">Showing the current file on disk, which may differ from what the agent saw.</p>';
  }

  function paintViewer() {
    var v = chain.assets.viewer;
    if (!v) return;
    swap(chain.el.avh, viewerHeadHtml(v));
    swap(chain.el.abody, viewerBodyHtml(v));
  }

  function openAsset(path) {
    var a = chain.assets, sel = chain.sel;
    holdScrolls();
    a.viewer = { path: path, data: null, error: null };
    showPanes(); paintViewer();
    chain.el.abody.scrollTop = 0;
    function settle(field, value) {
      if (chain.assets !== a || !a.viewer || a.viewer.path !== path) return;
      a.viewer[field] = value;
      paintViewer();
    }
    api(runBase(sel) + "/asset?path=" + encodeURIComponent(path)).then(function (res) { settle("data", res); }, function (e) { settle("error", e.message); });
  }

  function closeAsset() {
    chain.assets.viewer = null;
    showPanes(); paintAssets(); ensureAssets();
    releaseScrolls();
  }

  // ---- paint + poll ----------------------------------------------------------------------------
  function chainOpen() { return TAB === "work" && !!chain.sel; }

  function paintAll() {
    if (!chain.root || !chain.root.isConnected || !chainOpen()) return;
    var holder = holderOf(null);
    paintError(); paintNote(); paintHead(holder); paintDetails(holder); paintGenerations(); paintBar(); showPanes();
    if (chain.file) paintFile();
    paintAssets(); ensureAssets();
    if (!chain.detail && chain.mounted) { chain.mounted = null; chain.el.scroll.textContent = ""; paintPill(); }
    syncFeed();
    paintFilters();
    if (chain.el.search.value !== chain.query) chain.el.search.value = chain.query;
    paintSearch();
    if (ui.focusBox && chain.detail) focusAnswerBox();
  }

  function pollRuns() {
    if (chain.busy.runs) return;
    chain.busy.runs = true;
    api("/api/chain/runs?all=1").then(function (res) {
      chain.runs = sortRuns(TEAM ? res.runs.map(teamRun) : res.runs);
      chain.repo = res.repo;
      chain.today = res.today || null;
      chain.error = null;
      if (TEAM && work.raw) work.data = teamWork(work.raw, chain.runs);
      if (chain.sel && !runByKey(chain.sel)) clearRunSel();
      settleItem();
    }, function (e) { chain.error = "Could not load chain runs: " + e.message; })
      .then(function () { chain.busy.runs = false; paintWork(); });
  }

  function pollDetail() {
    if (!chainOpen() || chain.busy.detail) return;
    chain.busy.detail = true;
    var key = chain.sel;
    api(runBase(key)).then(function (d) {
      if (key !== chain.sel) return;
      chain.detail = TEAM ? teamDetail(d) : d; chain.error = null; chain.lastDetail = Date.now();
      if (TEAM) { teamPickGen(); askTick(); } else resolveSelection();
    }, function (e) { if (key === chain.sel) chain.error = "Could not load the run: " + e.message; })
      .then(function () {
        chain.busy.detail = false;
        if (key !== chain.sel) pollDetail();
        if (TEAM) paintWork(); else paintAll();
      });
  }

  function detailTick() {
    if (document.hidden || !chainOpen()) return;
    if (TEAM) askTick();
    var live = chain.detail && chain.detail.summary.state === "live";
    if (live || Date.now() - chain.lastDetail >= 5000) pollDetail();
  }

  function stopRun() {
    return ask({ title: "Stop this run?", text: "The running generation is signalled and the run ends.", yes: "Stop", danger: true }).then(function (ok) {
      if (!ok) return;
      return api(runBase(chain.sel) + "/stop", { method: "POST" }).then(function () { toast("Stop requested"); pollDetail(); pollRuns(); }, function (e) { toast(e.message, true); });
    });
  }

  function resumeDriver() {
    return api(runBase(chain.sel) + "/resume", { method: "POST" }).then(function (res) { toast("Driver restarted (pid " + res.pid + ")"); pollDetail(); pollRuns(); },
      function (e) { toast(e.message, true); });
  }

  function clearRun() {
    return api(runBase(chain.sel) + "/clear", { method: "POST" }).then(function () { toast("Run cleared"); pollRuns(); load(); }, function (e) { toast(e.message, true); });
  }

  function sendAnswer() {
    var text = chain.answerText.trim(), hash = chain.detail && chain.detail.questionHash;
    if (!text) return toast("Type an answer first", true);
    return api(runBase(chain.sel) + "/answer", { method: "POST", body: { text: text, questionHash: hash || "" } }).then(function () {
      chain.answerText = ""; toast("Answer sent"); pollDetail(); pollRuns();
    }, function (e) {
      toast(e.message, true);
      if (e.status === 409) { pollDetail(); pollRuns(); pollWork(); }
    });
  }

  var messageNoteTimer;
  function sendMessage() {
    var text = chain.messageText.trim();
    if (!text) return toast("Type a message first", true);
    return api(runBase(chain.sel) + "/message", { method: "POST", body: { text: text } }).then(function (res) {
      chain.messageText = ""; chain.messageNote = "Sent to generation " + res.generation;
      paintBar();
      clearTimeout(messageNoteTimer);
      messageNoteTimer = setTimeout(function () { chain.messageNote = ""; paintBar(); }, 4000);
    }, function (e) { toast(e.message, true); });
  }

  function chainClick(t) {
    var d = t.dataset, m = chain.mounted;
    if (TEAM) return d.ch === "run" ? openRun(d.v) : d.ch === "gen" ? teamGen(Number(d.v)) : d.ch === "askNew" ? askNewThread() : d.ch === "tools" ? teamToggleTools(Number(d.v)) : d.ch === "now" ? teamToggleNow() : null;
    if (d.ch === "run") return openRun(d.v);
    if (d.ch === "details") { holdScrolls(); chain.details = !chain.details; paintAll(); return releaseScrolls(); }
    if (d.ch === "gen") return selectGen(Number(d.v), true);
    if (d.ch === "follow") { chain.following = true; resolveSelection(); return paintAll(); }
    if (d.ch === "file") return openFile(d.v);
    if (d.ch === "back") return closeFile();
    if (d.ch === "view") return setView(d.v);
    if (d.ch === "afilter") return setAssetFilter(d.g, d.v);
    if (d.ch === "asset") return openAsset(d.v);
    if (d.ch === "aback") return closeAsset();
    if (d.ch === "stop") return stopRun();
    if (d.ch === "resume") return resumeDriver();
    if (d.ch === "clear") return clearRun();
    if (d.ch === "filter") { chain.filter = d.v; return paintFilters(); }
    if (d.ch === "search") return toggleSearch();
    if (d.ch === "expand" || d.ch === "collapse") return expandAll(d.ch === "expand");
    if (d.ch === "pill") { if (m) { m.unseen = 0; chain.el.scroll.scrollTop = chain.el.scroll.scrollHeight; paintPill(); } return; }
    if (d.ch === "attempt") {
      chain.attemptPick[chain.gen] = Number(d.v);
      paintChips(chain.detail);
      if (chain.details) paintDetails(holderOf(null));
      var sec = m && m.secs[Number(d.v) - 1];
      if (sec) chain.el.scroll.scrollTop = sec.el.offsetTop - chain.el.scroll.offsetTop - 8;
      return;
    }
    var row = t.closest(".fd-tool");
    var tool = row && row._tool;
    if (d.ch === "tool" && tool) return setToolOpen(tool, tool.body.hidden);
    if (d.ch === "zoom") return t.classList.toggle("zoom");
    if (d.ch === "steps" && tool) { tool.kids.hidden = !tool.kids.hidden; return; }
    if (d.ch === "full" && tool && m) return showFull(m, tool, t);
  }

  function chainKey(e) {
    var seg = e.target.classList && e.target.classList.contains("gn");
    if (!seg || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return false;
    var gens = chain.detail ? chain.detail.generations : [];
    var at = gens.map(function (g) { return g.n; }).indexOf(chain.gen);
    var next = gens[at + (e.key === "ArrowRight" ? 1 : -1)];
    if (!next) return true;
    e.preventDefault();
    chain.focusGen = next.n;
    selectGen(next.n, true);
    return true;
  }

  return { chain: chain, chainOpen: chainOpen, needsYou: needsYou, paintPulse: paintPulse, restoreChainScroll: restoreChainScroll, saveChainScroll: saveChainScroll, detailTick: detailTick, pollDetail: pollDetail, pollRuns: pollRuns, applySearch: applySearch, closeAsset: closeAsset, closeFile: closeFile, closeSearch: closeSearch, paintAssets: paintAssets, paintSearch: paintSearch, setView: setView, chainClick: chainClick, chainKey: chainKey, sendAnswer: sendAnswer, sendMessage: sendMessage, GEN_CHIP_TONES: GEN_CHIP_TONES, genOf: genOf, runName: runName, selectedRun: selectedRun, clearRunSel: clearRunSel, modelEffort: modelEffort, chainRootEl: chainRootEl, detailRow: detailRow, paintAll: paintAll, runNeeds: runNeeds, selectRun: selectRun, sortRuns: sortRuns };
})();
var chain = Chain.chain, chainOpen = Chain.chainOpen, needsYou = Chain.needsYou, paintPulse = Chain.paintPulse, restoreChainScroll = Chain.restoreChainScroll, saveChainScroll = Chain.saveChainScroll, detailTick = Chain.detailTick, pollDetail = Chain.pollDetail, pollRuns = Chain.pollRuns, applySearch = Chain.applySearch, closeAsset = Chain.closeAsset, closeFile = Chain.closeFile, closeSearch = Chain.closeSearch, paintAssets = Chain.paintAssets, paintSearch = Chain.paintSearch, setView = Chain.setView, chainClick = Chain.chainClick, chainKey = Chain.chainKey, sendAnswer = Chain.sendAnswer, sendMessage = Chain.sendMessage, GEN_CHIP_TONES = Chain.GEN_CHIP_TONES, genOf = Chain.genOf, runName = Chain.runName, selectedRun = Chain.selectedRun, clearRunSel = Chain.clearRunSel, modelEffort = Chain.modelEffort, chainRootEl = Chain.chainRootEl, detailRow = Chain.detailRow, paintAll = Chain.paintAll, runNeeds = Chain.runNeeds, selectRun = Chain.selectRun, sortRuns = Chain.sortRuns;

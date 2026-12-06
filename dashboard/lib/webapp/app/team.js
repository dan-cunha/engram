// exports: editAskDraft, fitNow, sendAsk, askNewThread, askTick, teamDetail, teamGen, teamPickGen, teamRun, teamToggleNow, teamToggleTools, teamWork, paintTeamRun
var Team = (function () {
  // ---- team: the read-only projections reshaped for the admin views ------------------------
  var askS = null, toolsShown = {}, nowOpenRun = null;

  function teamRun(s) {
    return { slug: s.slug, run: s.run, name: s.name, heading: s.heading, goal: "", state: s.state === "running" ? "live" : s.state || "stopped",
      started: s.startedAt, active: s.lastActiveAt, generations: s.generations, latestGen: s.generations, result: s.result, closedReason: s.closedReason || null, cost: 0, gens: [] };
  }

  var TEAM_TONE = { running: "live", blocked: "warn", dead: "bad" };
  function teamLink(r, runs) {
    var hit = runs.filter(function (x) { return x.slug === r.slug && x.run === r.run; })[0];
    return { kind: r.kind, label: r.label, status: r.outcome || r.state, tone: TEAM_TONE[r.state] || "plain", updated: r.lastActiveAt, card_moved: r.state === "superseded",
      chain: hit ? { key: runKey(hit), state: hit.state } : null };
  }

  function teamWork(res, runs) {
    runs = runs || [];
    var failed = res.sourcesFailed || 0;
    return { dismissed: {}, actions: Array.isArray(res.actions) ? res.actions : [], providers: [{ name: "team", checked: res.checkedAt, error: failed ? plural(failed, "work source") + " could not be read" : null, items: (res.cards || []).map(function (c) {
      return { key: c.key, title: c.title, url: c.url, status: c.status, skipped: c.skipped, people: c.people,
        runs: (c.runs || []).map(function (r) { return teamLink(r, runs); }),
        children: (c.mrs || []).map(function (m) { return { key: m.key, title: m.title, url: m.url, status: m.status, people: m.people, runs: (m.runs || []).map(function (r) { return teamLink(r, runs); }) }; }) };
    }) }] };
  }

  function teamDetail(d) {
    return { summary: d.summary ? teamRun(d.summary) : null, blocked: d.blocked, questionHash: d.questionHash || null, generations: d.generations || [], notes: d.notes || [], ask: d.ask || null };
  }

  function askState() {
    if (!askS || askS.run !== chain.sel) askS = { run: chain.sel, thread: null, data: null, text: "", err: "", busy: false, sending: false, fresh: false, refocus: false, failedAt: 0, sentAt: 0 };
    return askS;
  }

  function editAskDraft(text) { askState().text = text; }

  function askMeta() {
    var a = askState(), d = chain.detail, hint = d && d.ask && !a.fresh ? d.ask : null, t = a.fresh ? null : a.data;
    var used = t ? t.turnsUsed : hint ? hint.turnsUsed : 0, max = t ? t.maxTurns : hint ? hint.maxTurns : 0;
    return { a: a, turns: t ? t.turns || [] : [], used: used, max: max, capped: !!max && used >= max, live: !!(t ? t.live : hint && hint.live) || a.sending, loading: !!hint && !t && !a.err };
  }

  function pollAsk() {
    var a = askState();
    if (a.busy || a.fresh || !a.thread) return;
    a.busy = true;
    api("/api/ask/" + encodeURIComponent(a.thread)).then(function (t) {
      if (a !== askS || a.fresh || t.thread !== a.thread) return;
      a.data = t; a.err = ""; a.failedAt = 0;
    }, function (e) { if (a === askS) { a.err = "Could not load the conversation: " + e.message; a.failedAt = Date.now(); } })
      .then(function () { a.busy = false; if (a === askS) paintWork(); });
  }

  function askTick() {
    var d = chain.detail;
    if (!CFG.ask || !d) return;
    var a = askState();
    if (!a.fresh && d.ask && a.thread !== d.ask.thread) { a.thread = d.ask.thread; a.data = null; }
    if (!a.fresh && !d.ask && !a.sending && a.thread && a.data && Date.now() - a.sentAt > 5000) { a.thread = null; a.data = null; }
    if (!a.thread || a.fresh || a.busy || Date.now() - a.failedAt < 10000) return;
    if (!a.data || a.data.live || (d.ask && (d.ask.live || d.ask.turnsUsed > a.data.turnsUsed))) pollAsk();
  }

  function sendAsk() {
    var a = askState(), m = askMeta(), text = a.text.trim(), p = chain.sel.split("/");
    if (a.sending || m.live || m.capped) return;
    if (!text) { a.err = "Type a question first."; return paintWork(); }
    a.sending = true; a.err = ""; a.sentAt = Date.now();
    paintWork();
    return api("/api/ask", { method: "POST", body: { slug: p[0], run: p[1], text: text, thread: a.fresh ? undefined : a.thread || undefined } }).then(function (res) {
      if (a !== askS) return;
      var prior = !a.fresh && a.data && a.data.thread === res.thread ? a.data.turns || [] : [];
      a.thread = res.thread; a.fresh = false; a.text = ""; a.refocus = true;
      a.data = { thread: res.thread, run: chain.sel, turns: prior.concat([{ role: "teammate", text: text, at: new Date().toISOString() }]), live: true, turnsUsed: res.turnsUsed, maxTurns: res.maxTurns };
      a.sending = false;
      paintWork(); pollAsk(); pollDetail();
    }, function (e) {
      if (a !== askS) return;
      a.sending = false; a.err = e.message;
      paintWork();
      if (e.status === 409) pollDetail();
    });
  }

  function askNewThread() {
    var a = askState();
    a.fresh = true; a.err = ""; a.refocus = true;
    paintWork();
  }

  function askTurnHtml(t) {
    var mine = t.role === "teammate", bad = !mine && t.error;
    return '<div class="ask-turn ' + (mine ? "me" : "bot") + (bad ? " bad" : "") + '"><div class="ask-who">' + (mine ? "Teammate" : bad ? "Concierge could not answer" : "Concierge") + (t.at ? " <time>" + esc(clock(t.at)) + "</time>" : "") + "</div>"
      + (mine || bad ? '<div class="ask-text">' + esc(t.text) + "</div>" : '<div class="ask-text md">' + md(t.text) + "</div>") + "</div>";
  }

  var ASK_FRAME = "The concierge reads this run and answers questions about it. It cannot change anything; to act, use Answer or the Work board.";

  function askPanelHtml() {
    if (!CFG.ask) return "";
    var m = askMeta(), a = m.a;
    var off = m.live || m.capped, count = m.max ? '<span class="ask-count" title="Turns used on this thread">' + esc(m.used + " of " + m.max) + "</span>" : "";
    var log = m.turns.map(askTurnHtml).join("") + (m.live ? '<div class="ask-turn bot ask-wait" role="status">Thinking…</div>' : m.loading ? '<p class="ch-muted ask-note">Loading…</p>' : "");
    return '<section class="tm-composer" aria-label="Concierge"><div class="tm-cc-head"><span class="tm-cc-label">Concierge</span>' + count
      + (m.capped ? '<span class="tm-cc-full">Thread full</span><button type="button" class="link" data-ch="askNew">Start a new thread</button>' : "") + "</div>"
      + (log ? '<div class="ask-log" id="ask-log" role="log" aria-live="polite" aria-busy="' + m.live + '" tabindex="0">' + log + "</div>" : "")
      + (a.err ? '<p class="err ask-err" role="alert">' + esc(a.err) + "</p>" : "")
      + '<form class="bar-form" data-ask-form="1"><textarea id="ask-text" rows="2" maxlength="2000" aria-label="Your question" aria-describedby="ask-help" title="' + esc(ASK_FRAME) + '" placeholder="Ask the concierge about this run"' + (off ? " disabled" : "") + '></textarea>'
      + '<button type="submit" class="btn" id="ask-send"' + (off || a.sending ? " disabled" : "") + ">Send</button></form>"
      + '<p class="ask-frame" id="ask-help" title="' + esc(ASK_FRAME) + '">Read-only. To act, use Answer or the Work board.</p></section>';
  }

  function teamPickGen() {
    var d = chain.detail, gens = d.generations;
    if (!gens.length) { chain.gen = null; return; }
    if (chain.following || chain.gen === null || !genOf(d, chain.gen)) { chain.gen = gens[gens.length - 1].n; chain.following = true; }
    if (String(chain.gen) !== HASH.get("gen")) setHash("gen", String(chain.gen));
  }

  function teamGen(n) {
    var gens = chain.detail ? chain.detail.generations : [];
    chain.gen = n;
    chain.following = !!gens.length && gens[gens.length - 1].n === n;
    setHash("gen", String(n));
    paintWork();
  }

  function teamGenState(d, g) {
    var last = d.generations[d.generations.length - 1] === g, state = d.summary && d.summary.state;
    return g.n === 0 ? "opener" : last && state === "live" ? "running" : last && state === "blocked" ? "blocked" : "done";
  }

  function teamGenChip(d, g) {
    var picked = g.n === chain.gen, state = teamGenState(d, g);
    var chip = '<button type="button" aria-pressed="' + picked + '" class="gn" data-ch="gen" data-v="' + g.n + '" data-fk="gen:' + g.n + '" aria-label="Generation ' + g.n + ", " + esc(state) + '">'
      + (picked ? "Gen " : '<i class="st-dot t-' + (GEN_CHIP_TONES[state] || tone(state)[0]) + '" aria-hidden="true"></i>') + g.n + "</button>";
    return picked ? '<span class="gn-pick t-' + (GEN_CHIP_TONES[state] || tone(state)[0]) + '">' + chip + '<span class="gn-state">' + esc(state) + "</span></span>" : chip;
  }

  function teamStepsHtml(g) {
    var rows = [], tools = 0, shown = !!toolsShown[chain.sel + "/" + g.n];
    g.steps.forEach(function (st) {
      var last = rows[rows.length - 1];
      if (st.kind === "tool") tools++;
      if (st.kind === "tool" && !st.label && last && last.kind === "tool" && !last.label && last.tool === st.tool) last.times++;
      else rows.push(st.kind === "tool" ? { kind: "tool", tool: st.tool, label: st.label, times: 1 } : st);
    });
    return (tools ? '<button type="button" class="link tm-tools-toggle" data-ch="tools" data-v="' + g.n + '" data-fk="tools:' + g.n + '" aria-expanded="' + shown + '">' + (shown ? "Hide" : "Show") + " tool steps (" + tools + ")</button>" : "")
      + rows.map(function (st) {
        return st.kind === "text" ? '<div class="fi fd-text md" data-k="text">' + md(st.text) + "</div>"
          : shown ? '<div class="tm-tool"><b>' + esc(st.tool) + "</b>" + (st.label ? " " + esc(st.label) : "") + (st.times > 1 ? " ×" + st.times : "") + "</div>" : "";
      }).join("") + (g.truncated ? '<p class="ch-muted">Transcript cut short for size.</p>' : "");
  }

  function teamToggleTools(n) {
    var k = chain.sel + "/" + n;
    toolsShown[k] = !toolsShown[k];
    paintWork();
  }

  function teamToggleNow() {
    nowOpenRun = nowOpenRun === chain.sel ? null : chain.sel;
    paintWork();
  }

  function fitNow() {
    var p = document.getElementById("rh-now"), b = document.getElementById("rh-now-btn");
    if (p && b) b.hidden = !p.classList.contains("open") && p.scrollWidth <= p.clientWidth + 1;
  }

  function teamNow(s, d) {
    var line = function (t) { return plainResult(t).replace(/\s+/g, " ").trim(); };
    if (d && d.blocked) return line(d.blocked);
    if (s.state === "live") {
      var g = d && d.generations[d.generations.length - 1], steps = g ? g.steps : [], i, text = "";
      for (i = steps.length - 1; i >= 0 && !text; i--) if (steps[i].kind === "text") text = line(steps[i].text);
      if (text) return text;
      for (i = steps.length - 1; i >= 0; i--) if (steps[i].kind === "tool") return "Running " + steps[i].tool + "…";
      return "";
    }
    if (s.state === "closed" && s.closedReason) return line(s.closedReason);
    return s.result ? line(s.result) : "";
  }

  function teamNotesHtml(notes) {
    return notes.map(function (o) { return '<div class="tm-out"><time>' + esc(clock(o.ts)) + "</time> " + esc(o.text) + "</div>"; }).join("");
  }

  function teamLeadingNotes(d) {
    var starts = d.generations.map(function (g) { return toMs(g.startedAt); }).filter(isFinite);
    var first = starts.length ? Math.min.apply(null, starts) : -Infinity;
    return d.notes.filter(function (o) { return toMs(o.ts) < first; });
  }

  function teamGenHtml(d) {
    var g = genOf(d, chain.gen);
    if (!g) return !d.generations.length && d.notes.length ? teamNotesHtml(d.notes) : '<p class="ch-muted">Nothing recorded for this run yet.</p>';
    var leading = teamLeadingNotes(d);
    return (g.n === d.generations[0].n ? teamNotesHtml(leading) : "")
      + (g.torch ? '<details class="tm-torch"><summary>' + (g.n === 0 ? "Torch it started from" : "Torch it handed off") + '</summary><pre class="fd-code">' + esc(g.torch.body) + "</pre></details>" : "")
      + (g.outcome || []).map(function (o) { return '<div class="tm-out"><time>' + esc(clock(o.ts)) + "</time> " + esc(o.text) + "</div>"; }).join("")
      + '<div class="fd" data-f="all">' + teamStepsHtml(g) + "</div>"
      + (g.n === d.generations[d.generations.length - 1].n ? teamNotesHtml(d.notes.filter(function (o) { return leading.indexOf(o) < 0; })) : "");
  }

  function teamRunHtml() {
    var d = chain.detail, s = d ? d.summary : selectedRun();
    var err = chain.error ? '<p class="err ch-err">' + esc(chain.error) + "</p>" : "";
    if (!s) return '<div class="chain">' + err + (chain.error ? "" : '<p class="ch-muted tm-note">Loading…</p>') + "</div>";
    var live = s.state === "live", end = live ? Date.now() : toMs(s.active);
    var meta = [live ? "live" : s.state.replace(/-/g, " "), isFinite(end) && isFinite(toMs(s.started)) ? dur(end - toMs(s.started)) : "", plural(s.generations || 0, "generation")].filter(Boolean).join(" · ");
    var holder = holderOf(null), key = holder && holder.card ? keyLink(holder.card, vocab().data.issueNoun) : "", now = teamNow(s, d), nowOpen = !!now && nowOpenRun === chain.sel;
    return '<div class="chain">' + err
      + '<header class="rh"><div class="rh-top"><span class="hd-dot t-' + dotTone(s.state) + (live ? " live" : "") + '" aria-hidden="true"></span>'
      + '<div class="rh-title"><div class="rh-line"><h1 class="rh-name">' + esc(runName(s)) + "</h1>" + (key ? '<span class="rh-key">' + key + "</span>" : "") + "</div>"
      + '<span class="rh-meta">' + esc(meta) + '</span><div class="rh-nowrow"><p class="rh-now' + (nowOpen ? " open" : "") + '" id="rh-now" aria-live="polite">' + esc(now) + '</p><button type="button" class="link rh-now-btn" id="rh-now-btn" data-ch="now" data-fk="now-more" aria-controls="rh-now" aria-expanded="' + nowOpen + '"' + (nowOpen ? "" : " hidden") + ">" + (nowOpen ? "Less" : "More") + "</button></div></div></div>"
      + (d && d.generations.length > 1 ? '<div class="rh-gens"><div class="rh-chips"><div class="gn-chips" role="group" aria-label="Generations">' + d.generations.map(function (g) { return teamGenChip(d, g); }).join("") + "</div></div></div>" : "")
      + "</header>"
      + (d && d.blocked ? '<div class="tm-q" role="group" aria-label="Waiting on you"><p class="bar-q"><b>This run is waiting on you</b>' + esc(d.blocked) + "</p>"
        + '<form class="bar-form" data-answer-form="1"><textarea id="ch-answer" rows="3" maxlength="2000" aria-label="Your answer" placeholder="Your answer"></textarea><button type="submit" class="btn primary">Answer</button></form></div>' : "")
      + '<div class="tm-body" id="tm-body">' + (d ? teamGenHtml(d) : '<p class="ch-muted tm-note">Loading…</p>') + "</div>"
      + askPanelHtml() + "</div>";
  }

  function paintTeamRun(slot) {
    var body = slot.querySelector("#tm-body"), at = body ? body.scrollTop : 0, gen = chain.gen;
    var log = slot.querySelector("#ask-log"), logAt = log ? log.scrollTop : 0, a = CFG.ask ? askState() : null, logKey = a ? a.run + "|" + a.thread : "";
    var pinned = !log || slot._askKey !== logKey || log.scrollHeight - log.scrollTop - log.clientHeight < 24;
    var ta = slot.querySelector("#ask-text"), caret = ta && document.activeElement === ta ? [ta.selectionStart, ta.selectionEnd] : null;
    if (swap(slot, teamRunHtml())) {
      var box = slot.querySelector("#ch-answer");
      if (box) box.value = chain.answerText;
      body = slot.querySelector("#tm-body");
      if (body && slot._gen === gen) body.scrollTop = at;
      log = slot.querySelector("#ask-log");
      if (log) log.scrollTop = pinned ? log.scrollHeight : logAt;
      ta = slot.querySelector("#ask-text");
      if (ta && a) {
        ta.value = a.text;
        if (caret && document.activeElement === ta) ta.setSelectionRange(caret[0], caret[1]);
      }
    }
    ta = slot.querySelector("#ask-text");
    if (ta && a && a.refocus && !ta.disabled && (!document.activeElement || document.activeElement === document.body)) { a.refocus = false; ta.focus(); }
    slot._gen = gen; slot._askKey = logKey;
    fitNow();
  }

  return { editAskDraft: editAskDraft, fitNow: fitNow, sendAsk: sendAsk, askNewThread: askNewThread, askTick: askTick, teamDetail: teamDetail, teamGen: teamGen, teamPickGen: teamPickGen, teamRun: teamRun, teamToggleNow: teamToggleNow, teamToggleTools: teamToggleTools, teamWork: teamWork, paintTeamRun: paintTeamRun };
})();
var editAskDraft = Team.editAskDraft, fitNow = Team.fitNow, sendAsk = Team.sendAsk, askNewThread = Team.askNewThread, askTick = Team.askTick, teamDetail = Team.teamDetail, teamGen = Team.teamGen, teamPickGen = Team.teamPickGen, teamRun = Team.teamRun, teamToggleNow = Team.teamToggleNow, teamToggleTools = Team.teamToggleTools, teamWork = Team.teamWork, paintTeamRun = Team.paintTeamRun;

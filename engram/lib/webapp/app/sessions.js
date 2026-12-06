// exports: herdSessionRows, herdFeedsWork, pollHerdSessions, pollHerd, paintHerd, flushHerdPaint, editHerdDraft, sendHerdReply, toggleHerdGhost, toggleHerdComplete, herdClick, startHerdPolling, herdPointerDown, herdPointerUp, herdPointerMove, herdMouseLeave, releaseHerd, herdCompositionStart, herdCompositionEnd
var Sessions = (function () {
  // ---- live sessions (Herd) ------------------------------------------------------------------
  var herd = {
    sessions: null, error: null, failedSince: 0, pending: [], pendingError: null, firstSeen: HERD.emptyFirstSeen(), receivedAt: 0,
    completeOpen: false, rows: {}, busy: {}, bodies: {}, retryAt: {}, again: {},
    requests: new Map(), drafts: new Map(), jumps: new Map(), peeks: new Map(), ghostsOpen: new Set(), peekMissing: new Set(), widthObserver: null, watched: null,
    pointerDown: false, overCard: false, mouse: null, composing: false, paintPending: false,
  };
  var HERD_SESSIONS_POLL_MS = 2000, HERD_PENDING_POLL_MS = 1000, HERD_BACKOFF_MS = 15000, HERD_STALE_MS = 10000;
  var HERD_JUMP_MESSAGE_MS = 4000, HERD_PEEK_PIN_PX = 8;
  var HERD_STATUS = { "needs-you": "Needs you", running: "Running", idle: "Idle", complete: "Complete" };

  function isObject(v) { return v !== null && typeof v === "object" && !Array.isArray(v); }
  function herdStatus(group) { return Object.prototype.hasOwnProperty.call(HERD_STATUS, group) ? HERD_STATUS[group] : String(group); }

  // Runs one Herd read. apply(res) returns an error string for an unavailable or malformed answer, and may throw.
  function pollHerdEndpoint(name, path, apply, onFail, force, onUnchanged) {
    if (herd.busy[name]) { if (force) herd.again[name] = true; return; }
    if (!force && Date.now() < (herd.retryAt[name] || 0)) return;
    herd.busy[name] = true;
    api(path).then(function (res) {
      var body = JSON.stringify(res);
      if (body === herd.bodies[name]) { herd.retryAt[name] = 0; if (onUnchanged) onUnchanged(); return false; }
      var error = isObject(res) ? apply(res) : "unexpected response";
      if (error) throw new Error(error);
      herd.bodies[name] = body;
      herd.retryAt[name] = 0;
      return true;
    }).catch(function (e) {
      herd.bodies[name] = null;
      herd.retryAt[name] = Date.now() + HERD_BACKOFF_MS;
      onFail(e && e.message ? e.message : "request failed");
      return true;
    }).then(function (changed) {
      herd.busy[name] = false;
      if (changed) paintHerd();
      var again = herd.again[name];
      herd.again[name] = false;
      if (again && herdPollable()) pollHerdEndpoint(name, path, apply, onFail, true, onUnchanged);
    }, function () { herd.busy[name] = false; herd.again[name] = false; });
  }

  function pruneHerdRowState(rows, layout) {
    var pids = new Set(), ghostPids = new Set(), jumpKeys = new Set();
    rows.forEach(function (row) {
      if (HERD.isPid(row.pid)) pids.add(row.pid);
      if (HERD.isPid(row.pid) && HERD.isGhost(row, layout)) ghostPids.add(row.pid);
      var target = HERD.jumpTarget(row);
      if (target) jumpKeys.add(herdJumpKey(target));
    });
    herd.drafts.forEach(function (_, pid) { if (!pids.has(pid)) herd.drafts.delete(pid); });
    herd.ghostsOpen.forEach(function (pid) { if (!ghostPids.has(pid)) herd.ghostsOpen.delete(pid); });
    herd.jumps.forEach(function (_, key) { if (!jumpKeys.has(key)) herd.jumps.delete(key); });
    var peekPruning = HERD.nextPeekPruning(herd.peeks.keys(), rows, herd.peekMissing);
    herd.peekMissing = peekPruning.missing;
    peekPruning.prune.forEach(function (pid) { herd.peeks.delete(pid); });
  }

  function settleHerdSessions() {
    if (!herd.sessions) return;
    var rows = herd.sessions.sessions;
    pruneHerdRowState(rows, HERD.buildPanelLayout(rows, herd.pending, herd.completeOpen, herd.firstSeen));
    syncHerdPeeks();
  }

  function pollHerdSessions(force) {
    pollHerdEndpoint("sessions", "/api/herd/sessions", function (res) {
      if (res.available === false) return res.error || "no reason given";
      if (!Array.isArray(res.sessions)) return "unexpected response";
      herd.receivedAt = Date.now();
      herd.error = null; herd.failedSince = 0;
      herd.sessions = { light: res.light, count: Number(res.count) || 0, sessions: res.sessions.filter(isObject) };
      herd.firstSeen = HERD.trackFirstSeen(herd.firstSeen, herd.sessions.sessions);
      settleHerdSessions();
      return null;
    }, function (message) {
      if (!herd.failedSince) herd.failedSince = Date.now();
      herd.error = message;
    }, force, settleHerdSessions);
  }

  function pollHerdPending(force) {
    pollHerdEndpoint("pending", "/api/herd/pending", function (res) {
      if (res.available === false) return res.error || "no reason given";
      if (!Array.isArray(res.requests)) return "unexpected response";
      herd.pending = res.requests.filter(isObject);
      herd.pendingError = null;
      settleHerdSessions();
      var live = new Set(herd.pending.map(function (r) { return r.requestId; }));
      herd.requests.forEach(function (_, id) { if (!live.has(id)) herd.requests.delete(id); });
      return null;
    }, function (message) {
      herd.pending = [];
      herd.pendingError = message;
      settleHerdSessions();
    }, force);
  }

  function herdPollable() { return !TEAM && !document.hidden && TAB === "sessions"; }
  function herdFeedsWork() { return !TEAM && !document.hidden && TAB === "work"; }
  function pollHerd() { if (herdPollable()) { pollHerdSessions(true); pollHerdPending(true); } }

  function herdSessionsStale() { return !!herd.error && (!herd.sessions || Date.now() - herd.failedSince > HERD_STALE_MS); }

  function herdHead() {
    var shown = herd.sessions && !herdSessionsStale() ? herd.sessions : null;
    var count = shown ? shown.count : 0, light = HERD.lightTone(shown && shown.light, count);
    return '<div class="hd-head"><span class="hd-light l-' + light + '" aria-hidden="true"></span><h2>Live sessions</h2>'
      + (light !== "none" ? '<span class="hd-count">' + num(count) + "</span>" : "") + "</div>";
  }

  function herdBranchChip(row) {
    var branch = HERD.rowBranch(row);
    return branch ? '<span class="hd-branch" title="' + esc(branch) + '">' + esc(branch) + "</span>" : "";
  }

  function herdRequestState(request) {
    var state = herd.requests.get(request.requestId);
    if (!state) {
      var form = request.toolName === HERD.ASK_USER_QUESTION_TOOL ? HERD.createQuestionForm(HERD.parseToolInput(request.toolInputJSON)) : null;
      state = { form: form, failure: null, submitting: false };
      herd.requests.set(request.requestId, state);
    }
    return state;
  }

  function herdQuestionHtml(request, state, question, qi) {
    var attrs = ' data-hdreq="' + esc(request.requestId) + '"';
    var options = question.options.map(function (o, oi) {
      var on = HERD.isOptionSelected(state.form, question, o.label);
      return '<button type="button" class="hd-opt" role="' + (question.multiSelect ? "checkbox" : "radio") + '" aria-checked="' + on + '" data-hdact="pick"' + attrs
        + ' data-hdq="' + qi + '" data-hdo="' + oi + '" data-fk="' + esc("hdo:" + request.requestId + ":" + qi + ":" + oi) + '"' + (state.submitting ? " disabled" : "") + ">"
        + '<span class="hd-mark ' + (question.multiSelect ? "box" : "dot") + (on ? " on" : "") + '" aria-hidden="true"></span>'
        + '<span class="hd-opt-text"><span class="hd-opt-label">' + esc(o.label) + "</span>"
        + (o.description ? '<span class="hd-opt-desc">' + esc(o.description) + "</span>" : "") + "</span></button>";
    }).join("");
    return '<div class="hd-q" role="' + (question.multiSelect ? "group" : "radiogroup") + '" aria-label="' + esc(question.text) + '"><div class="hd-q-text">' + esc(question.text) + "</div>"
      + (question.multiSelect ? '<div class="hd-q-hint">Select all that apply</div>' : "") + options + "</div>";
  }

  function herdActionButton(request, state, act, label, cls, disabled) {
    return '<button type="button" class="btn hd-act ' + cls + '" data-hdact="' + act + '" data-hdreq="' + esc(request.requestId) + '" data-fk="' + esc("hda:" + request.requestId + ":" + act) + '"'
      + (state.submitting || disabled ? " disabled" : "") + ">" + label + "</button>";
  }

  function herdRequestHtml(request) {
    var state = herdRequestState(request), input = HERD.parseToolInput(request.toolInputJSON), subagent = HERD.subagentLabel(request), body;
    if (request.toolName === HERD.ASK_USER_QUESTION_TOOL) {
      body = state.form
        ? state.form.questions.map(function (q, qi) { return herdQuestionHtml(request, state, q, qi); }).join("")
          + '<div class="hd-acts">' + herdActionButton(request, state, "submit", "Submit answers", "", !HERD.canSubmitQuestionForm(state.form)) + "</div>"
        : '<div class="hd-q-hint">Answer this question in the terminal</div>';
    } else {
      var summary = HERD.summarizeToolInput(input);
      body = (summary ? '<pre class="hd-input">' + esc(summary) + "</pre>" : "")
        + '<div class="hd-acts">' + herdActionButton(request, state, "approve", "Approve", "primary", false) + herdActionButton(request, state, "deny", "Deny", "", false) + "</div>";
    }
    return '<div class="hd-req"><div class="hd-req-h"><span class="hd-tool">' + esc(request.toolName) + "</span>"
      + (subagent ? '<span class="hd-subagent">' + esc(subagent) + "</span>" : "") + "</div>" + body
      + (state.failure ? '<div class="hd-err err" role="alert">' + esc(state.failure) + "</div>" : "") + "</div>";
  }

  function herdDraft(pid) { return herd.drafts.get(pid) || HERD.EMPTY_REPLY_DRAFT; }

  function herdReplyHtml(row) {
    var pid = esc(row.pid), can = HERD.canReceiveMessages(row), draft = herdDraft(row.pid), status = draft.status;
    return '<div class="hd-reply"><div class="hd-reply-row"><input type="text" class="hd-reply-in" data-hdreply="' + pid + '" data-fk="hdreply:' + pid + '" autocomplete="off" aria-label="Reply to this session"'
      + ' placeholder="' + (can ? "Reply to this session" : "No messaging socket") + '" value="' + esc(draft.text) + '"' + (can ? "" : " disabled") + ">"
      + '<button type="button" class="btn hd-act" data-hdact="send" data-hdpid="' + pid + '" data-fk="hdsend:' + pid + '"' + (HERD.canSendReply(draft, can) ? "" : " disabled") + ">Send</button></div>"
      + (status.kind === "sending" ? '<div class="hd-status muted">Sending…</div>' : status.kind === "sent" ? '<div class="hd-status hd-sent">Sent</div>'
        : status.kind === "failed" ? '<div class="hd-err err" role="alert">' + esc(status.message) + "</div>" : "") + "</div>";
  }

  function newPeekState(sessionId) {
    return { sessionId: sessionId, messages: null, error: null, fetched: null, inFlight: false, failures: 0, retryAt: 0, holdPx: 0, feedWidth: null };
  }

  function herdPeekable(row) { return HERD.isPid(row.pid) && !!HERD.peekTarget(row); }

  function herdPeekToggleHtml(row, open) {
    var pid = esc(row.pid);
    return '<button type="button" class="btn hd-act hd-peek-toggle" data-hdact="peek" data-hdpid="' + pid + '" data-fk="hdp:' + pid + '" aria-expanded="' + open + '">Peek</button>';
  }

  function herdPeekMessageHtml(message, sender, key) {
    var who = sender ? '<span class="hd-pm-who">' + esc(sender) + "</span>" : "";
    var body = message.role === "tool" ? '<span class="hd-pm-tool" title="' + esc(message.text) + '">' + esc(message.text) + "</span>"
      : '<span class="hd-pm-text ' + (message.role === "user" ? "hd-pm-user" : "hd-pm-claude") + '">' + esc(message.text) + "</span>";
    return '<div class="hd-pm' + (sender ? " hd-pm-first" : "") + '" data-pk="' + esc(key) + '">' + who + body + "</div>";
  }

  function herdPeekFeedHtml(pid, state) {
    var messages = state.messages || [], senders = HERD.peekSenderLabels(messages), keys = HERD.peekMessageKeys(messages);
    var inner = (state.messages === null && state.error === null ? '<span class="hd-pm-note">Loading…</span>' : "")
      + (state.messages !== null && !messages.length && state.error === null ? '<span class="hd-pm-note">No messages yet</span>' : "")
      + messages.map(function (m, i) { return herdPeekMessageHtml(m, senders[i], keys[i]); }).join("")
      + (state.error !== null ? '<span class="hd-pm-error">' + esc(state.error) + "</span>" : "");
    return '<div class="hd-peek" data-hdfeed="' + esc(pid) + '" role="log" aria-label="Recent messages">' + inner + "</div>";
  }

  function herdPeekHtml(row) {
    var state = herd.peeks.get(row.pid);
    if (!state || !herdPeekable(row)) return "";
    return herdPeekFeedHtml(row.pid, state.sessionId === row.sessionId ? state : newPeekState(row.sessionId));
  }

  function syncHerdPeek(pid, state) {
    var row = herdRowByPid(pid), target = row && HERD.peekTarget(row);
    if (!target) return;
    if (state.sessionId !== target.sessionId) { state = newPeekState(target.sessionId); herd.peeks.set(pid, state); }
    if (state.inFlight || Date.now() < state.retryAt) return;
    var activity = HERD.peekActivity(row, herd.receivedAt);
    if (HERD.shouldRefetchPeek(state.fetched, activity)) fetchHerdPeek(pid, state, activity);
  }

  function syncHerdPeeks() {
    if (!herdPollable() || !herd.sessions || herdSessionsStale()) return;
    herd.peeks.forEach(function (state, pid) { syncHerdPeek(pid, state); });
  }

  function fetchHerdPeek(pid, state, activity) {
    state.inFlight = true;
    api("/api/herd/peek/" + encodeURIComponent(state.sessionId)).then(HERD.parsePeekResult,
      function (e) { return { messages: [], error: e && e.message ? e.message : "request failed" }; }).then(function (result) {
      state.inFlight = false;
      if (herd.peeks.get(pid) !== state) return;
      if (result.error !== null) {
        state.error = result.error;
        state.failures++;
        state.retryAt = Date.now() + HERD.peekRetryDelayMs(state.failures);
      } else {
        state.messages = result.messages; state.error = null; state.failures = 0; state.retryAt = 0; state.fetched = activity;
      }
      paintHerd();
    });
  }

  function toggleHerdPeek(pid) {
    if (herd.peeks.has(pid)) herd.peeks.delete(pid);
    else {
      var row = herdRowByPid(pid);
      if (!row || !herdPeekable(row)) return;
      herd.peeks.set(pid, newPeekState(row.sessionId));
      syncHerdPeeks();
    }
    paintHerd(true);
  }

  function herdFeeds() { return Array.prototype.slice.call(document.querySelectorAll("#herd [data-hdfeed]")); }
  function feedPid(feed) { return Number(feed.getAttribute("data-hdfeed")); }

  function readPeekAnchor(feed) {
    var feedTop = feed.getBoundingClientRect().top, rows = feed.querySelectorAll("[data-pk]");
    for (var i = 0; i < rows.length; i++) {
      var rect = rows[i].getBoundingClientRect();
      if (rect.bottom > feedTop) return { key: rows[i].getAttribute("data-pk"), offset: rect.top - feedTop };
    }
    return null;
  }

  function captureHerdPeekViews() {
    var views = new Map();
    herdFeeds().forEach(function (feed) {
      var pinned = feed.scrollHeight - feed.scrollTop - feed.clientHeight <= HERD_PEEK_PIN_PX;
      views.set(feedPid(feed), { pinned: pinned, scrollTop: feed.scrollTop, anchor: pinned ? null : readPeekAnchor(feed) });
    });
    return views;
  }

  function restoreHerdPeekViews(views) {
    herdFeeds().forEach(function (feed) {
      var view = views.get(feedPid(feed));
      if (!view || view.pinned) { feed.scrollTop = feed.scrollHeight; return; }
      var row = view.anchor && Array.prototype.filter.call(feed.querySelectorAll("[data-pk]"), function (r) { return r.getAttribute("data-pk") === view.anchor.key; })[0];
      if (row) feed.scrollTop += row.getBoundingClientRect().top - feed.getBoundingClientRect().top - view.anchor.offset;
      else feed.scrollTop = view.scrollTop;
    });
  }

  function settleHerdPeekHeights() {
    herdFeeds().forEach(function (feed) {
      var state = herd.peeks.get(feedPid(feed));
      if (!state) return;
      var width = feed.getBoundingClientRect().width, reflowed = state.feedWidth !== null && width !== state.feedWidth;
      state.feedWidth = width;
      if (reflowed) feed.style.minHeight = "0px";
      state.holdPx = HERD.nextPeekHoldPx(state.holdPx, feed.scrollHeight, reflowed);
      feed.style.minHeight = state.holdPx + "px";
    });
  }

  function reflowHerdPeeks() {
    if (!herd.peeks.size) return;
    var views = captureHerdPeekViews();
    settleHerdPeekHeights();
    restoreHerdPeekViews(views);
  }

  function watchHerdWidth(el) {
    if (herd.watched === el || typeof ResizeObserver === "undefined") return;
    if (herd.widthObserver) herd.widthObserver.disconnect();
    herd.watched = el;
    herd.widthObserver = new ResizeObserver(reflowHerdPeeks);
    herd.widthObserver.observe(el);
  }

  function herdJumpKey(target) { return target.kind === "run" ? "run:" + target.run : "pid:" + target.pid; }

  function herdJumpHtml(row) {
    var target = HERD.jumpTarget(row);
    if (!target) return { button: "", message: "" };
    var key = herdJumpKey(target), state = herd.jumps.get(key) || {};
    return {
      button: '<button type="button" class="btn hd-act hd-jump" data-hdact="jump" data-hdjump="' + esc(key) + '"' + (target.pid !== null ? ' data-hdpid="' + esc(target.pid) + '"' : "") + ' data-fk="' + esc("hdj:" + key) + '"' + (state.busy ? " disabled" : "") + ">Jump</button>",
      message: state.message ? '<div class="hd-err err" role="alert">' + esc(state.message) + "</div>" : "",
    };
  }

  function herdGroupHeader(item) {
    var inner = '<span class="hd-gdot g-' + esc(item.group) + '"></span><span class="hd-gtitle">' + esc(HERD.groupTitle(item.group)) + '</span><span class="hd-gcount">' + num(item.count) + "</span>";
    if (item.group !== "complete") return '<div class="hd-gh">' + inner + "</div>";
    return '<button type="button" class="hd-gh hd-toggle" data-hdcomplete="1" data-fk="hdcomplete" aria-expanded="' + herd.completeOpen + '">' + inner
      + '<span class="hd-caret" aria-hidden="true">' + (herd.completeOpen ? "▾" : "▸") + "</span></button>";
  }

  function herdGhostHtml(row, title, jump, ageKey) {
    var repo = HERD.rowSubtitle(row.cwd, null), pid = esc(row.pid), open = herd.ghostsOpen.has(row.pid), status = esc(herdStatus(row.group));
    var line = '<span class="hd-dot" role="img" aria-label="' + status + '" title="' + status + '"></span>'
      + '<span class="hd-ghost-text"><span class="hd-ghost-name" title="' + esc(title) + '">' + esc(title) + "</span>"
      + (repo ? '<span class="hd-ghost-sep" aria-hidden="true">·</span><span class="hd-ghost-repo">' + esc(repo) + "</span>" : "")
      + '<span class="hd-ghost-sep" aria-hidden="true">·</span><span class="hd-ghost-age" data-age="' + esc(ageKey) + '"></span></span>';
    return '<div class="hd-row is-ghost g-' + esc(row.group) + (open ? " is-open" : "") + '">'
      + '<button type="button" class="hd-ghost-line" data-hdghost="' + pid + '" data-fk="hdg:' + pid + '" aria-expanded="' + open + '">' + line + "</button>"
      + (open ? '<div class="hd-ghost-body">' + herdReplyHtml(row) + jump.button + jump.message + "</div>" : "") + "</div>";
  }

  function herdItemHtml(item, layout, ageKey) {
    var row;
    if (item.kind === "header") return herdGroupHeader(item);
    if (item.kind === "repo") return '<div class="hd-repo" title="' + esc(item.repoRoot || "") + '">' + esc(item.label) + "</div>";
    if (item.kind === "unmatched-requests") return '<div class="hd-gh"><span class="hd-gtitle">Permission requests without a session</span></div>';
    if (item.kind === "unmatched-request") return '<div class="hd-row g-needs-you">' + herdRequestHtml(item.request) + "</div>";
    if (item.kind === "empty") return '<div class="hd-empty">' + esc(HERD.groupEmptyText(item.group)) + "</div>";
    if (item.kind === "complete") {
      row = item.run;
      return '<div class="hd-done"><span class="hd-check" aria-hidden="true">✓</span><div class="hd-done-main"><div class="hd-done-title" title="' + esc(HERD.rowTitle(row)) + '">' + esc(HERD.rowTitle(row)) + "</div>"
        + '<div class="hd-r2"><span class="hd-sub">' + esc(HERD.rowSubtitle(row.cwd, row.kind)) + "</span>" + herdBranchChip(row) + "</div></div>"
        + '<span class="hd-age" data-age="' + esc(ageKey) + '"></span></div>';
    }
    row = item.session;
    var subtitle = HERD.liveRowSubtitle(row), title = HERD.rowTitle(row), status = herdStatus(row.group), jump = herdJumpHtml(row);
    if (HERD.isGhost(row, layout)) return herdGhostHtml(row, title, jump, ageKey);
    var peekable = herdPeekable(row);
    return '<div class="hd-row g-' + esc(row.group) + '"><div class="hd-r1"><span class="hd-dot" role="img" aria-label="' + esc(status) + '" title="' + esc(status) + '"></span>'
      + '<span class="hd-title" title="' + esc(title) + '">' + esc(title) + '</span><span class="hd-age" data-age="' + esc(ageKey) + '"></span>' + (peekable || jump.button ? '<span class="hd-btns">' + (peekable ? herdPeekToggleHtml(row, herd.peeks.has(row.pid)) : "") + jump.button + "</span>" : "") + "</div>"
      + '<div class="hd-r2">' + (subtitle ? '<span class="hd-sub" title="' + esc(subtitle) + '">' + esc(subtitle) + "</span>" : "") + herdBranchChip(row) + "</div>"
      + jump.message
      + herdPeekHtml(row)
      + HERD.requestsForSession(layout, row).map(herdRequestHtml).join("")
      + (HERD.groupAllowsReply(row.group) && HERD.isPid(row.pid) ? herdReplyHtml(row) : "") + "</div>";
  }

  function herdBodyHtml() {
    var layout = HERD.buildPanelLayout(herd.sessions.sessions, herd.pending, herd.completeOpen, herd.firstSeen);
    var items = HERD.panelItems(layout), footer = HERD.completeFooterItems(layout);
    var rows = {}, rendered = 0;
    var render = function (item) {
      var ageKey = HERD.panelItemKey(item) + "#" + rendered++;
      rows[ageKey] = item.kind === "session" ? item.session : item.kind === "complete" ? item.run : null;
      return herdItemHtml(item, layout, ageKey);
    };
    var html = items.map(render).join("") + (footer.length ? '<div class="hd-foot">' + footer.map(render).join("") + "</div>" : "");
    herd.rows = rows;
    return html;
  }

  function herdHtml() {
    var note = herd.pendingError ? '<p class="hd-note muted">Prompts unavailable: ' + esc(herd.pendingError) + "</p>" : "";
    if (!herd.sessions || herdSessionsStale()) {
      herd.rows = {};
      return herdHead() + '<p class="hd-note muted">' + (herd.error ? "Herd unavailable: " + esc(herd.error) : "Loading…") + "</p>";
    }
    var stale = herd.error ? '<p class="hd-note muted">Herd unavailable: ' + esc(herd.error) + " (showing the last good list)</p>" : "";
    return herdHead() + stale + note + '<div class="hd-body">' + herdBodyHtml() + "</div>";
  }

  function fillHerdAges() {
    var el = $("#herd");
    if (!el) return;
    var now = Date.now();
    el.querySelectorAll("[data-age]").forEach(function (span) {
      var row = herd.rows[span.getAttribute("data-age")];
      var text = row ? HERD.formatRowAge(row, herd.receivedAt, now) || "" : "";
      if (span.textContent !== text) span.textContent = text;
    });
  }

  function tickHerd() {
    if (herd.error && herd.sessions && herdSessionsStale()) paintHerd(); else fillHerdAges();
    syncHerdPeeks();
  }

  function herdSelectionInFeed() {
    var sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return false;
    return [sel.anchorNode, sel.focusNode].some(function (node) {
      var el = node && (node.nodeType === 1 ? node : node.parentElement);
      return !!(el && el.closest && el.closest("#herd .hd-peek"));
    });
  }

  function herdPaintDeferred() { return herd.pointerDown || herd.overCard || herd.composing || herdSelectionInFeed(); }

  // Polls repaint #herd only when nothing is being pointed at or composed: a repaint under the cursor can move a different
  // request's buttons beneath it, and replacing a focused input mid-composition destroys the IME text. Actions the user just
  // took pass immediate = true.
  function paintHerd(immediate) {
    var el = $("#herd");
    if (!el || TAB !== "sessions") return;
    if (!immediate && herdPaintDeferred()) { herd.paintPending = true; return; }
    herd.paintPending = false;
    var views = herd.peeks.size ? captureHerdPeekViews() : null;
    var changed = swap(el, herdHtml());
    if (views) {
      settleHerdPeekHeights();
      if (changed) restoreHerdPeekViews(views);
      watchHerdWidth(el);
    }
    fillHerdAges();
    if (herd.mouse) herd.overCard = overHerdCard(document.elementFromPoint(herd.mouse.x, herd.mouse.y));
  }

  function flushHerdPaint() { if (herd.paintPending && !herdPaintDeferred()) paintHerd(); }

  function answerHerdRequest(id, answer) {
    var state = herd.requests.get(id);
    if (!state || state.submitting) return;
    state.submitting = true; state.failure = null;
    paintHerd(true);
    api("/api/herd/answer", { method: "POST", body: { requestId: id, answer: answer } }).then(function () {
      pollHerd();
    }, function (e) {
      if (herd.requests.get(id) === state) state.failure = "Could not write the answer: " + (e && e.message ? e.message : "request failed");
      state.submitting = false;
      paintHerd(true);
    });
  }

  function pickHerdOption(d) {
    var state = herd.requests.get(d.hdreq);
    if (!state || !state.form || state.submitting) return;
    var question = state.form.questions[Number(d.hdq)], option = question && question.options[Number(d.hdo)];
    if (!option) return;
    state.form = HERD.toggleOption(state.form, question, option.label);
    paintHerd(true);
  }

  function submitHerdAnswers(id) {
    var state = herd.requests.get(id), payload = state && state.form && HERD.answersPayload(state.form);
    if (payload) answerHerdRequest(id, payload);
  }

  function herdRowByPid(pid) {
    return ((herd.sessions && herd.sessions.sessions) || []).filter(function (r) { return HERD.isPid(r.pid) && r.pid === pid; })[0] || null;
  }

  function editHerdDraft(input) {
    var pid = Number(input.getAttribute("data-hdreply")), before = herdDraft(pid), draft = HERD.editReply(before, input.value);
    herd.drafts.set(pid, draft);
    var send = input.parentNode.querySelector("[data-hdact=send]");
    if (send) send.disabled = !HERD.canSendReply(draft, true);
    if (draft.status.kind !== before.status.kind) paintHerd();
  }

  function sendHerdReply(pid) {
    var row = herdRowByPid(pid), begun = row && HERD.beginReplySend(herdDraft(pid), HERD.canReceiveMessages(row));
    if (!begun) return;
    herd.drafts.set(pid, begun.draft);
    paintHerd(true);
    var input = document.querySelector('#herd [data-hdreply="' + pid + '"]');
    if (input) input.focus();
    api("/api/herd/send", { method: "POST", body: { pid: pid, text: begun.text } }).then(function () { return null; },
      function (e) { return e && e.message ? e.message : "request failed"; }).then(function (failure) {
      if (herdRowByPid(pid)) herd.drafts.set(pid, HERD.finishReplySend(herdDraft(pid), begun.text, failure));
      paintHerd(true);
      if (!failure) pollHerd();
    });
  }

  function herdJumpFailed(key, message) {
    var state = { busy: false, message: message };
    herd.jumps.set(key, state);
    paintHerd(true);
    setTimeout(function () { if (herd.jumps.get(key) === state) { herd.jumps.delete(key); paintHerd(); } }, HERD_JUMP_MESSAGE_MS);
  }

  function openHerdRun(run) {
    var items = workItems();
    var holder = items.filter(function (x) { return x.kind === "card" && x.runs.indexOf(run) >= 0; })[0];
    var item = holder || items.filter(function (x) { return x.key === "run:" + run; })[0];
    if (!item) return false;
    openRun(run);
    return true;
  }

  function jumpHerd(key, pid) {
    var state = herd.jumps.get(key);
    if (state && state.busy) return;
    if (key.indexOf("run:") === 0 && openHerdRun(key.slice(4))) {
      herd.jumps.delete(key);
      paintHerd(true);
      return;
    }
    if (!HERD.isPid(pid)) return herdJumpFailed(key, "That run is not on the board");
    herd.jumps.set(key, { busy: true });
    paintHerd(true);
    api("/api/herd/jump", { method: "POST", body: { pid: pid } }).then(function () {
      herd.jumps.delete(key);
      paintHerd(true);
      pollHerd();
    }, function (e) { herdJumpFailed(key, e && e.message ? e.message : "request failed"); });
  }

  function toggleHerdGhost(pid) {
    if (!HERD.isPid(pid)) return;
    var opening = !herd.ghostsOpen.has(pid);
    if (opening) herd.ghostsOpen.add(pid); else herd.ghostsOpen.delete(pid);
    paintHerd(true);
    if (!opening) return;
    var input = document.querySelector('#herd [data-hdreply="' + pid + '"]');
    if (input) input.focus();
  }

  function herdClick(d) {
    if (d.hdact === "pick") return pickHerdOption(d);
    if (d.hdact === "approve") return answerHerdRequest(d.hdreq, HERD.ALLOW_ANSWER);
    if (d.hdact === "deny") return answerHerdRequest(d.hdreq, HERD.denyAnswer(null));
    if (d.hdact === "submit") return submitHerdAnswers(d.hdreq);
    if (d.hdact === "send") return sendHerdReply(Number(d.hdpid));
    if (d.hdact === "peek") return toggleHerdPeek(Number(d.hdpid));
    if (d.hdact === "jump") return jumpHerd(d.hdjump, d.hdpid === undefined ? null : Number(d.hdpid));
  }

  function herdSessionRows() { return (herd.sessions && herd.sessions.sessions) || []; }

  function toggleHerdComplete() { herd.completeOpen = !herd.completeOpen; return paintHerd(true); }

  function startHerdPolling() {
    setInterval(function () { if (herdPollable() || herdFeedsWork()) pollHerdSessions(); }, HERD_SESSIONS_POLL_MS);
    setInterval(function () { if (herdPollable()) pollHerdPending(); }, HERD_PENDING_POLL_MS);
    setInterval(function () { if (herdPollable()) tickHerd(); }, 1000);
  }

  function inHerd(node) { return !!(node && node.closest && node.closest("#herd")); }
  function overHerdCard(node) { return !!(node && node.closest && node.closest("#herd .hd-req")); }
  function releaseHerd() { herd.pointerDown = false; herd.overCard = false; herd.mouse = null; herd.composing = false; flushHerdPaint(); }
  function herdPointerDown(target) { if (inHerd(target)) herd.pointerDown = true; }
  function herdPointerUp() { herd.pointerDown = false; flushHerdPaint(); }
  function herdPointerMove(e) {
    if (e.pointerType !== "mouse") return;
    herd.mouse = { x: e.clientX, y: e.clientY };
    herd.overCard = overHerdCard(e.target);
    flushHerdPaint();
  }
  function herdMouseLeave() { herd.mouse = null; herd.overCard = false; flushHerdPaint(); }
  function herdCompositionStart() { herd.composing = true; }
  function herdCompositionEnd() { herd.composing = false; flushHerdPaint(); }

  return { herdSessionRows: herdSessionRows, herdFeedsWork: herdFeedsWork, pollHerdSessions: pollHerdSessions, pollHerd: pollHerd, paintHerd: paintHerd, flushHerdPaint: flushHerdPaint, editHerdDraft: editHerdDraft, sendHerdReply: sendHerdReply, toggleHerdGhost: toggleHerdGhost, toggleHerdComplete: toggleHerdComplete, herdClick: herdClick, startHerdPolling: startHerdPolling, herdPointerDown: herdPointerDown, herdPointerUp: herdPointerUp, herdPointerMove: herdPointerMove, herdMouseLeave: herdMouseLeave, releaseHerd: releaseHerd, herdCompositionStart: herdCompositionStart, herdCompositionEnd: herdCompositionEnd };
})();
var herdSessionRows = Sessions.herdSessionRows, herdFeedsWork = Sessions.herdFeedsWork, pollHerdSessions = Sessions.pollHerdSessions, pollHerd = Sessions.pollHerd, paintHerd = Sessions.paintHerd, flushHerdPaint = Sessions.flushHerdPaint, editHerdDraft = Sessions.editHerdDraft, sendHerdReply = Sessions.sendHerdReply, toggleHerdGhost = Sessions.toggleHerdGhost, toggleHerdComplete = Sessions.toggleHerdComplete, herdClick = Sessions.herdClick, startHerdPolling = Sessions.startHerdPolling, herdPointerDown = Sessions.herdPointerDown, herdPointerUp = Sessions.herdPointerUp, herdPointerMove = Sessions.herdPointerMove, herdMouseLeave = Sessions.herdMouseLeave, releaseHerd = Sessions.releaseHerd, herdCompositionStart = Sessions.herdCompositionStart, herdCompositionEnd = Sessions.herdCompositionEnd;

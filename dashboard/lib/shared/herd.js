(function (root) {
  var EXPANDED_COMPLETE_LIMIT = 5;
  var TOOL_INPUT_SUMMARY_MAX_LENGTH = 300;
  var NO_REPO_LABEL = "No repo";
  var ASK_USER_QUESTION_TOOL = "AskUserQuestion";
  var ALLOW_ANSWER = Object.freeze({ kind: "allow" });
  var GROUP_ORDER = ["sessions", "complete"];
  var GROUP_TITLES = { sessions: "Sessions", complete: "Complete" };
  var GROUP_EMPTY_TEXTS = { sessions: "No sessions", complete: "No runs finished in the last 12 hours" };
  var SUMMARY_KEYS = ["command", "file_path", "url"];
  var PEEK_MESSAGE_LIMIT = 6;
  var PEEK_MAX_HEIGHT_PX = 320;
  var PEEK_DERIVED_ACTIVITY_TOLERANCE_MS = 1500;
  var PEEK_RETRY_DELAYS_MS = [5000, 15000, 30000];
  var PEEK_ROLES = { user: true, assistant: true, tool: true };
  var MALFORMED_PEEK = "Malformed peek response";
  var LIGHT_TONES = { orange: true, yellow: true, green: true };

  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function orElse(v, fallback) { return v == null ? fallback : v; }
  function setOwn(o, k, v) { Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true }); }
  function isRecord(v) { return v !== null && typeof v === "object" && !Array.isArray(v); }
  function compareStrings(a, b) { return a < b ? -1 : a > b ? 1 : 0; }
  function compareNumbers(a, b) { return a === b ? 0 : a < b ? -1 : 1; }
  function pad2(n) { return n < 10 ? "0" + n : String(n); }

  function groupTitle(group) { return GROUP_TITLES[group]; }
  function groupEmptyText(group) { return GROUP_EMPTY_TEXTS[group]; }
  function groupAllowsReply(group) { return group !== "complete"; }

  function lightTone(light, count) {
    return count > 0 && typeof light === "string" && has(LIGHT_TONES, light) ? light : "none";
  }

  function endedAtMillis(row) {
    if (row.endedAt == null) return null;
    var ms = Date.parse(row.endedAt);
    return isNaN(ms) ? null : ms;
  }

  function compareRequests(a, b) {
    return a.createdAt - b.createdAt || compareStrings(a.requestId, b.requestId);
  }

  function compareCompleteByRecentEnd(a, b) {
    var aEnded = endedAtMillis(a), bEnded = endedAtMillis(b);
    if (aEnded === null) aEnded = -Infinity;
    if (bEnded === null) bEnded = -Infinity;
    if (aEnded !== bEnded) return aEnded > bEnded ? -1 : 1;
    return compareStrings(orElse(a.sessionId, ""), orElse(b.sessionId, ""));
  }

  function emptyFirstSeen() { return { order: {}, next: 0, missing: {} }; }

  function startedAtOf(row) {
    return typeof row.startedAtMs === "number" && isFinite(row.startedAtMs) ? row.startedAtMs : null;
  }

  function isTrackedByFirstSeen(row) {
    return row.group !== "complete" && row.pid != null && startedAtOf(row) === null;
  }

  function sameMembers(a, b) {
    var ak = Object.keys(a);
    return ak.length === Object.keys(b).length && ak.every(function (k) { return has(b, k); });
  }

  function trackFirstSeen(previous, rows) {
    var tracked = rows.filter(isTrackedByFirstSeen);
    var livePids = {};
    tracked.forEach(function (row) { livePids[row.pid] = true; });
    var newPids = Object.keys(livePids).map(Number).filter(function (pid) { return !has(previous.order, pid); }).sort(function (a, b) { return a - b; });
    var stale = Object.keys(previous.order).filter(function (pid) { return !has(livePids, pid); });
    var prune = stale.filter(function (pid) { return has(previous.missing, pid); });
    var missing = {};
    stale.forEach(function (pid) { if (!has(previous.missing, pid)) missing[pid] = true; });
    if (!newPids.length && !prune.length && sameMembers(missing, previous.missing)) return previous;
    var order = {};
    Object.keys(previous.order).forEach(function (pid) { order[pid] = previous.order[pid]; });
    prune.forEach(function (pid) { delete order[pid]; });
    var next = previous.next;
    newPids.forEach(function (pid) { order[pid] = next++; });
    return { order: order, next: next, missing: missing };
  }

  function compareStableKey(a, b) {
    return compareNumbers(a.pid != null ? a.pid : Infinity, b.pid != null ? b.pid : Infinity) ||
      compareStrings(orElse(a.sessionId, ""), orElse(b.sessionId, "")) ||
      compareStrings(orElse(a.chainRun, ""), orElse(b.chainRun, ""));
  }

  function compareSessionRows(order) {
    function rank(row) { return row.pid != null && has(order, row.pid) ? order[row.pid] : Infinity; }
    return function (a, b) {
      var aStarted = startedAtOf(a), bStarted = startedAtOf(b);
      if (aStarted !== null && bStarted !== null) return compareNumbers(aStarted, bStarted) || compareStableKey(a, b);
      if (aStarted !== null || bStarted !== null) return aStarted !== null ? -1 : 1;
      return compareNumbers(rank(a), rank(b)) || compareStableKey(a, b);
    };
  }

  function sectionOf(row) {
    return row.group === "complete" ? row.group : "sessions";
  }

  function isGhost(row, layout) {
    return row.ghost === true && requestsForSession(layout, row).length === 0;
  }

  function buildPanelLayout(rows, requests, isCompleteExpanded, firstSeen) {
    var compareRows = compareSessionRows((firstSeen || emptyFirstSeen()).order);
    var live = rows.filter(function (row) { return row.group !== "complete"; });
    var known = new Set();
    live.forEach(function (row) { if (row.sessionId != null) known.add(row.sessionId); });
    var ordered = requests.slice().sort(compareRequests);
    var unmatchedRequests = ordered.filter(function (r) { return !known.has(r.sessionId); });
    var requestsBySessionId = new Map();
    ordered.forEach(function (r) {
      if (!known.has(r.sessionId)) return;
      if (!requestsBySessionId.has(r.sessionId)) requestsBySessionId.set(r.sessionId, []);
      requestsBySessionId.get(r.sessionId).push(r);
    });
    var finished = rows
      .filter(function (row) { return row.group === "complete" && !(row.sessionId != null && known.has(row.sessionId)); })
      .sort(compareCompleteByRecentEnd);
    var sections = [];
    GROUP_ORDER.forEach(function (group) {
      var sessions = live.filter(function (row) { return sectionOf(row) === group; }).sort(compareRows);
      var runs = group === "complete" ? finished : [];
      sections.push({ group: group, sessions: sessions, runs: runs, count: sessions.length + runs.length });
    });
    var layout = { unmatchedRequests: unmatchedRequests, sections: sections, isCompleteExpanded: isCompleteExpanded === true, requestsBySessionId: requestsBySessionId };
    sections.forEach(function (section) {
      var ghost = function (row) { return isGhost(row, layout); };
      var needing = section.sessions.filter(function (row) { return row.group === "needs-you"; });
      var others = section.sessions.filter(function (row) { return row.group !== "needs-you"; });
      var ordered = needing.concat(others);
      section.sessions = ordered.filter(function (row) { return !ghost(row); }).concat(ordered.filter(ghost));
    });
    return layout;
  }

  function requestsForSession(layout, row) {
    return (row.sessionId != null ? layout.requestsBySessionId.get(row.sessionId) : undefined) || [];
  }

  function normalizeRepoRoot(repoRoot) {
    return (repoRoot ? repoRoot.replace(/\/+$/, "") : "") || null;
  }

  function rowBranch(row) { return row.branch || null; }

  function folderName(cwd) {
    if (cwd == null || cwd === "") return null;
    var trimmed = cwd.replace(/\/+$/, "");
    var name = trimmed.slice(trimmed.lastIndexOf("/") + 1);
    return name === "" ? cwd : name;
  }

  function parentAndName(repoRoot) {
    return repoRoot.split("/").filter(Boolean).slice(-2).join("/");
  }

  function disambiguateLabels(clusters) {
    var counts = new Map();
    clusters.forEach(function (c) { counts.set(c.label, (counts.get(c.label) || 0) + 1); });
    clusters.forEach(function (c) {
      if (c.repoRoot !== null && counts.get(c.label) > 1) c.label = parentAndName(c.repoRoot);
    });
    return clusters;
  }

  function clusterByRepo(rows) {
    var clusters = [], byRoot = new Map();
    rows.forEach(function (row) {
      var repoRoot = normalizeRepoRoot(row.repoRoot);
      var cluster = byRoot.get(repoRoot);
      if (!cluster) {
        cluster = { repoRoot: repoRoot, label: orElse(folderName(repoRoot), NO_REPO_LABEL), rows: [] };
        clusters.push(cluster);
        byRoot.set(repoRoot, cluster);
      }
      cluster.rows.push(row);
    });
    return disambiguateLabels(clusters);
  }

  function sectionClusters(section) {
    return clusterByRepo(section.group === "complete" ? section.runs.slice(0, EXPANDED_COMPLETE_LIMIT) : section.sessions);
  }

  function sectionHeader(section) { return { kind: "header", group: section.group, count: section.count }; }

  function sectionItems(section, headerLast) {
    var clusters = sectionClusters(section);
    var showRepoHeaders = !(clusters.length === 1 && clusters[0].repoRoot === null);
    var ordered = headerLast ? clusters.slice().reverse() : clusters;
    var body = [];
    ordered.forEach(function (cluster) {
      var rows = cluster.rows.map(function (row) { return section.group === "complete" ? { kind: "complete", run: row } : { kind: "session", session: row }; });
      if (showRepoHeaders) body.push({ kind: "repo", group: section.group, repoRoot: cluster.repoRoot, label: cluster.label });
      if (headerLast) rows.reverse();
      body = body.concat(rows);
    });
    var content = body.length ? body : [{ kind: "empty", group: section.group }];
    var header = sectionHeader(section);
    return headerLast ? content.concat([header]) : [header].concat(content);
  }

  function panelItems(layout) {
    var items = [];
    layout.sections.forEach(function (s) {
      if (s.group === "complete") return;
      var section = sectionItems(s, false);
      items = items.concat(section.slice(0, 1), unmatchedRequestItems(layout), section.slice(1));
    });
    return items;
  }

  function unmatchedRequestItems(layout) {
    if (!layout.unmatchedRequests.length) return [];
    return [{ kind: "unmatched-requests" }].concat(layout.unmatchedRequests.map(function (request) { return { kind: "unmatched-request", request: request }; }));
  }

  function completeFooterItems(layout) {
    var section = layout.sections.filter(function (s) { return s.group === "complete"; })[0];
    if (!section) return [];
    return layout.isCompleteExpanded ? sectionItems(section, true) : [sectionHeader(section)];
  }

  function firstDefined(list) {
    for (var i = 0; i < list.length; i++) if (list[i] != null) return list[i];
    return undefined;
  }

  function panelItemKey(item) {
    switch (item.kind) {
      case "header": return "header:" + item.group;
      case "session": return "session:" + firstDefined([item.session.pid, item.session.sessionId, item.session.chainRun, item.session.label]);
      case "complete": return "complete:" + item.run.sessionId;
      case "repo": return "repo:" + item.group + ":" + orElse(item.repoRoot, "");
      case "empty": return "empty:" + item.group;
      case "unmatched-requests": return "unmatched-requests";
      case "unmatched-request": return "unmatched-request:" + item.request.requestId;
    }
  }

  function usableLabel(label) { return label == null || label === "" || label === "-" ? null : label; }

  function rowTitle(row) { return orElse(usableLabel(row.label), orElse(folderName(row.cwd), "pid " + row.pid)); }

  function rowSubtitle(cwd, kind) {
    return [folderName(cwd), kind].filter(function (p) { return p != null; }).join(" · ");
  }

  function liveRowSubtitle(row) {
    var place = rowSubtitle(row.cwd, row.kind);
    return row.waitingFor != null && row.waitingFor !== "" ? row.waitingFor + " · " + place : place;
  }

  function formatDuration(seconds) {
    var total = Math.floor(Math.max(0, seconds));
    var hours = Math.floor(total / 3600), minutes = Math.floor((total % 3600) / 60), remainder = total % 60;
    if (hours > 0) return hours + "h " + pad2(minutes) + "m";
    if (minutes > 0) return minutes + "m " + pad2(remainder) + "s";
    return remainder + "s";
  }

  function rowAgeSeconds(row, receivedAtMillis, nowMillis) {
    var endedAt = endedAtMillis(row);
    if (endedAt !== null) return (nowMillis - endedAt) / 1000;
    if (row.ageSeconds != null) return row.ageSeconds + (nowMillis - receivedAtMillis) / 1000;
    return null;
  }

  function formatRowAge(row, receivedAtMillis, nowMillis) {
    var seconds = rowAgeSeconds(row, receivedAtMillis, nowMillis);
    if (seconds === null) return null;
    return formatDuration(seconds) + (row.group === "complete" ? " ago" : "");
  }

  function parseToolInput(toolInputJSON) {
    try {
      var parsed = JSON.parse(toolInputJSON);
      return isRecord(parsed) ? parsed : {};
    } catch (e) {
      return {};
    }
  }

  function sortedKeysReplacer(_key, value) {
    if (!isRecord(value)) return value;
    var out = {};
    Object.keys(value).sort(compareStrings).forEach(function (k) { setOwn(out, k, value[k]); });
    return out;
  }

  function truncatedSummary(text) {
    var chars = text.match(/[\uD800-\uDBFF][\uDC00-\uDFFF]|[\s\S]/g) || [];
    return chars.length <= TOOL_INPUT_SUMMARY_MAX_LENGTH ? text : chars.slice(0, TOOL_INPUT_SUMMARY_MAX_LENGTH).join("") + "…";
  }

  function summarizeToolInput(input) {
    for (var i = 0; i < SUMMARY_KEYS.length; i++) {
      var value = input[SUMMARY_KEYS[i]];
      if (typeof value === "string" && value !== "") return truncatedSummary(value);
    }
    if (!Object.keys(input).length) return "";
    return truncatedSummary(JSON.stringify(input, sortedKeysReplacer));
  }

  function createQuestionForm(toolInput) {
    var raw = toolInput.questions;
    if (!Array.isArray(raw) || !raw.length) return null;
    var questions = [];
    for (var i = 0; i < raw.length; i++) {
      var entry = raw[i];
      if (!isRecord(entry) || typeof entry.question !== "string" || !Array.isArray(entry.options) || !entry.options.every(isRecord)) return null;
      var options = entry.options
        .filter(function (o) { return typeof o.label === "string"; })
        .map(function (o) { return { label: o.label, description: typeof o.description === "string" ? o.description : undefined }; });
      if (!options.length) return null;
      questions.push({
        text: entry.question,
        header: typeof entry.header === "string" ? entry.header : undefined,
        options: options,
        multiSelect: typeof entry.multiSelect === "boolean" ? entry.multiSelect : false,
      });
    }
    return { questions: questions, picks: Object.create(null) };
  }

  function picksOf(form, question) {
    return has(form.picks, question.text) ? form.picks[question.text] : [];
  }

  function isOptionSelected(form, question, label) {
    return picksOf(form, question).indexOf(label) !== -1;
  }

  function toggleOption(form, question, label) {
    var current = picksOf(form, question);
    var next;
    if (!question.multiSelect) next = [label];
    else if (current.indexOf(label) !== -1) next = current.filter(function (p) { return p !== label; });
    else next = current.concat([label]);
    var picks = Object.create(null);
    Object.keys(form.picks).forEach(function (k) { picks[k] = form.picks[k]; });
    picks[question.text] = next;
    return { questions: form.questions, picks: picks };
  }

  function joinMultiSelect(labels) {
    return labels.map(function (label) { return label.indexOf(", ") !== -1 || label.indexOf('"') !== -1 ? JSON.stringify(label) : label; }).join(", ");
  }

  function questionAnswers(form) {
    var answers = {};
    for (var i = 0; i < form.questions.length; i++) {
      var question = form.questions[i];
      var picked = picksOf(form, question);
      var chosen = question.options.map(function (o) { return o.label; }).filter(function (l) { return picked.indexOf(l) !== -1; });
      if (!chosen.length) return null;
      setOwn(answers, question.text, question.multiSelect ? joinMultiSelect(chosen) : chosen[0]);
    }
    return answers;
  }

  function denyAnswer(message) {
    return message == null ? { kind: "deny" } : { kind: "deny", message: message };
  }

  function subagentLabel(request) {
    if (request.agentId == null || request.agentId === "") return null;
    var subject = request.agentType != null && request.agentType !== "" ? "Subagent: " + request.agentType : "Subagent";
    return subject + " — terminal shows this only after you answer here";
  }

  var EMPTY_REPLY_DRAFT = Object.freeze({ text: "", status: Object.freeze({ kind: "idle" }) });

  function isPid(v) { return Number.isInteger(v) && v > 0; }

  function canReceiveMessages(row) { return isPid(row.pid) && row.canReceiveMessages === true; }

  function canSendReply(draft, canReceive) {
    return canReceive && draft.status.kind !== "sending" && draft.text.trim() !== "";
  }

  function editReply(draft, text) {
    var resettable = draft.status.kind === "sent" || draft.status.kind === "failed";
    return { text: text, status: resettable ? EMPTY_REPLY_DRAFT.status : draft.status };
  }

  function beginReplySend(draft, canReceive) {
    if (!canSendReply(draft, canReceive)) return null;
    return { draft: { text: draft.text, status: { kind: "sending" } }, text: draft.text };
  }

  function finishReplySend(draft, sentText, failure) {
    if (failure != null) return { text: draft.text, status: { kind: "failed", message: failure } };
    return { text: draft.text === sentText ? "" : draft.text, status: { kind: "sent" } };
  }

  function jumpTarget(row) {
    var pid = isPid(row.pid) ? row.pid : null;
    if (row.chainRun != null && row.chainRun !== "") return { kind: "run", run: row.chainRun, pid: pid };
    return pid !== null ? { kind: "pid", pid: pid } : null;
  }

  function canSubmitQuestionForm(form) { return questionAnswers(form) !== null; }

  function answersPayload(form) {
    var answers = questionAnswers(form);
    return answers === null ? null : { kind: "answers", answers: answers };
  }

  function peekTarget(row) {
    if (row.pid == null || row.sessionId == null || String(row.sessionId).trim() === "") return null;
    return { pid: row.pid, sessionId: row.sessionId };
  }

  function peekActivity(row, receivedAtMillis) {
    if (row.lastActivityMs != null) return { group: row.group, lastActivityMs: row.lastActivityMs, derived: false };
    return {
      group: row.group,
      lastActivityMs: row.ageSeconds == null ? null : receivedAtMillis - Math.floor(row.ageSeconds) * 1000,
      derived: true,
    };
  }

  function shouldRefetchPeek(fetched, current) {
    if (fetched == null || fetched.group !== current.group) return true;
    if (current.lastActivityMs == null) return false;
    if (fetched.lastActivityMs == null) return true;
    if (!fetched.derived && !current.derived) return current.lastActivityMs !== fetched.lastActivityMs;
    return current.lastActivityMs - fetched.lastActivityMs > PEEK_DERIVED_ACTIVITY_TOLERANCE_MS;
  }

  function peekRetryDelayMs(consecutiveFailures) {
    var index = Math.min(Math.max(consecutiveFailures, 1), PEEK_RETRY_DELAYS_MS.length) - 1;
    return PEEK_RETRY_DELAYS_MS[index];
  }

  function nextPeekHoldPx(previousPx, contentPx, reflowed) {
    var capped = Math.min(contentPx, PEEK_MAX_HEIGHT_PX);
    return reflowed ? capped : Math.max(previousPx, capped);
  }

  function stalePeekPids(knownPids, sessions) {
    var livePids = new Set(sessions.map(function (session) { return session.pid; }));
    return Array.from(knownPids).filter(function (pid) { return !livePids.has(pid); });
  }

  function nextPeekPruning(knownPids, sessions, previouslyMissing) {
    var stale = stalePeekPids(knownPids, sessions);
    return {
      prune: stale.filter(function (pid) { return previouslyMissing.has(pid); }),
      missing: new Set(stale.filter(function (pid) { return !previouslyMissing.has(pid); })),
    };
  }

  function peekMessageKeys(messages) {
    var seen = {};
    return messages.map(function (message) {
      var base = message.at != null ? message.at + "|" + message.role : message.role + "|" + message.text;
      var occurrence = has(seen, base) ? seen[base] : 0;
      setOwn(seen, base, occurrence + 1);
      return base + "|" + occurrence;
    });
  }

  function peekSenderLabels(messages) {
    var previous = null;
    return messages.map(function (message) {
      var sender = message.role === "user" ? "You" : "Claude";
      var label = sender === previous ? null : sender;
      previous = sender;
      return label;
    });
  }

  function isPeekMessage(v) {
    return isRecord(v) && typeof v.text === "string" && typeof v.role === "string" && has(PEEK_ROLES, v.role);
  }

  function parsePeekResult(payload) {
    if (!isRecord(payload) || !Array.isArray(payload.messages)) return { messages: [], error: MALFORMED_PEEK };
    return { messages: payload.messages.filter(isPeekMessage), error: null };
  }

  root.EngramHerd = {
    lightTone: lightTone, groupTitle: groupTitle, groupEmptyText: groupEmptyText, groupAllowsReply: groupAllowsReply,
    emptyFirstSeen: emptyFirstSeen, trackFirstSeen: trackFirstSeen,
    buildPanelLayout: buildPanelLayout, panelItems: panelItems, completeFooterItems: completeFooterItems, panelItemKey: panelItemKey,
    requestsForSession: requestsForSession,
    clusterByRepo: clusterByRepo, normalizeRepoRoot: normalizeRepoRoot, rowBranch: rowBranch, folderName: folderName,
    isGhost: isGhost, rowTitle: rowTitle, rowSubtitle: rowSubtitle, liveRowSubtitle: liveRowSubtitle,
    formatDuration: formatDuration, endedAtMillis: endedAtMillis, rowAgeSeconds: rowAgeSeconds, formatRowAge: formatRowAge,
    parseToolInput: parseToolInput, summarizeToolInput: summarizeToolInput,
    createQuestionForm: createQuestionForm, isOptionSelected: isOptionSelected, toggleOption: toggleOption, joinMultiSelect: joinMultiSelect,
    questionAnswers: questionAnswers, canSubmitQuestionForm: canSubmitQuestionForm, answersPayload: answersPayload,
    denyAnswer: denyAnswer, subagentLabel: subagentLabel,
    EMPTY_REPLY_DRAFT: EMPTY_REPLY_DRAFT, isPid: isPid, canReceiveMessages: canReceiveMessages, canSendReply: canSendReply, editReply: editReply,
    beginReplySend: beginReplySend, finishReplySend: finishReplySend, jumpTarget: jumpTarget,
    peekTarget: peekTarget, peekActivity: peekActivity, shouldRefetchPeek: shouldRefetchPeek, peekRetryDelayMs: peekRetryDelayMs,
    nextPeekHoldPx: nextPeekHoldPx, PEEK_MAX_HEIGHT_PX: PEEK_MAX_HEIGHT_PX, stalePeekPids: stalePeekPids, nextPeekPruning: nextPeekPruning,
    peekMessageKeys: peekMessageKeys, peekSenderLabels: peekSenderLabels, parsePeekResult: parsePeekResult,
    PEEK_MESSAGE_LIMIT: PEEK_MESSAGE_LIMIT, PEEK_DERIVED_ACTIVITY_TOLERANCE_MS: PEEK_DERIVED_ACTIVITY_TOLERANCE_MS,
    EXPANDED_COMPLETE_LIMIT: EXPANDED_COMPLETE_LIMIT, TOOL_INPUT_SUMMARY_MAX_LENGTH: TOOL_INPUT_SUMMARY_MAX_LENGTH, NO_REPO_LABEL: NO_REPO_LABEL,
    ASK_USER_QUESTION_TOOL: ASK_USER_QUESTION_TOOL, ALLOW_ANSWER: ALLOW_ANSWER,
  };
})(typeof globalThis !== "undefined" ? globalThis : this);

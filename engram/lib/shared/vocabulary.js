(function (root) {
  var LIMITS = { patternLength: 200, inputLength: 2000 };

  function findingsColumnsFor(review) {
    var reviews = review + "s";
    function column(label, tip, group, from, keys) { return { label: label, tip: tip, group: group, from: from, keys: keys }; }
    return [
      column(reviews, reviews + " with a review run", "Volume", "row", ["reviewed"]),
      column("Reviews", "Review runs", "Volume", "row", ["reviews"]),
      column("Rounds", "Mean review runs per " + review, "Volume", "row", ["meanRounds"]),
      column("Findings", "Finding threads posted", "Volume", "row", ["findings"]),
      column("/" + review, "Findings posted \u00f7 " + reviews + " reviewed", "Volume", "row", ["perMr"]),
      column("\u274c Blocking", "Findings posted as \u274c: a defect, an acceptance-criterion contradiction, or a cross-repo contract mismatch", "Severity", "severity", ["\u274c"]),
      column("\u26a0\ufe0f Warning", "Findings posted as \u26a0\ufe0f: correct but degraded, a test gap, or a gap this " + review + " cannot close", "Severity", "severity", ["\u26a0\ufe0f"]),
      column("\ud83d\udca1 Suggestion", "Findings posted as \ud83d\udca1: a suggestion with no behavior change", "Severity", "severity", ["\ud83d\udca1"]),
      column("Fixed", "Last disposition: fixed-verified", "Outcome", "outcome", ["fixed-verified"]),
      column("Tracked", "Last disposition: tracked", "Outcome", "outcome", ["tracked"]),
      column("Declined", "Last disposition: declined", "Outcome", "outcome", ["declined"]),
      column("Withdrawn", "Last disposition: withdrawn", "Outcome", "outcome", ["withdrawn"]),
      column("Down", "Last disposition: downgraded", "Outcome", "outcome", ["downgraded"]),
      column("Rejected", "Last disposition: rejected or reason needed", "Outcome", "outcome", ["rejected", "reason needed"]),
      column("Bare", "Resolved with no disposition", "Outcome", "outcome", ["resolved-no-disposition"]),
      column("Open", "Unresolved, no disposition", "Outcome", "outcome", ["open"]),
      column("Human", "Replies without the \u2749\u273d\u2749 marker", "Outcome", "row", ["humanReplies"]),
      column("Slash", "Human replies that start with /", "Outcome", "row", ["slashCommands"]),
    ];
  }

  function findingsExplainerFor(review, issue) {
    return "Findings and outcomes count by the day the finding was posted; " + review + "s and reviews by the day of each review run. Open a day to see its " + issue + " cards, and a card to see its " + review + "s and findings. Outcome is each thread's last disposition.";
  }

  var DEFAULT = {
    settledStatuses: ["ready for release", "released", "done", "closed", "resolved", "vulnerability resolved", "won't do", "won't fix", "wont do", "wont fix", "cancelled", "canceled", "abandoned"],
    verdictCardWords: ["qa"],
    verdictRunStatus: "qa-review",
    queuedRunStatus: "queued",
    noReviewRunStatus: "no-mr",
    stoppedRunStatuses: ["blocked", "closed", "dead", "failed", "stopped"],
    finishedRunStatuses: ["done", "pass", "fail", "qa-review", "superseded", "merged"],
    failedGenerationStates: ["check-failed", "timed-out", "gave-up", "launch-error"],
    runKinds: { review: "Review", "re-review": "Review", rereview: "Review", qa: "QA", "qa-chain": "QA", rework: "Rework", respond: "Respond", work: "Work" },
    reviewRunWords: ["review", "re-review", "rereview"],
    queuedKinds: { qa: "QA", rework: "Rework", respond: "Respond" },
    queuedKindFallback: "Review",
    issueNoun: "Tracker",
    reviewNoun: "MR",
    reviewsHeading: "Merge requests",
    cardHeading: "Card",
    searchPlaceholder: "Find cards, MRs, runs",
    reviewClosedWords: ["merged", "closed"],
    reviewKeySeparator: "!",
    reviewUrlPattern: "https?:\\/\\/\\S+?\\/([^\\/\\s]+)\\/-\\/merge_requests\\/(\\d+)\\S*",
    issueKeyPattern: "^[A-Z][A-Z0-9]*-\\d+$",
    handoffReviewPattern: "^chain [\\w-]+: MR !\\d+ in |\\breview\\b",
    reviewStage: "review",
    reviewAgentName: "Reviewer",
    reviewAgentOwner: "reviewer",
    reviewAgentPhases: { review: "Review", qa: "QA" },
    handoffOwner: "local",
    handoffStage: "qa",
    handoffTitle: "Reviewer deferred QA to a local run",
    vulnNoun: "Vuln",
    dueLabel: "due",
    pollerName: "Poller",
    pollerWords: { slots: "Slots", live: "live", paused: "paused", resumed: "resumed", pause: "Pause", resume: "Resume", polled: "polled", next: "next" },
    heldBy: "held by",
    resourceWaitPattern: "^waits for (.+) \\(held by (.+)\\)$",
    teamTitle: "Team",
    teamRunKinds: { qa: "qa" },
    findingsHeading: "Review findings",
    reviewHost: "the review host",
    findingsExplainer: findingsExplainerFor("MR", "Tracker"),
    findingsColumns: findingsColumnsFor("MR"),
  };

  function text(v) { return typeof v === "string" && v.trim() !== "" ? v : null; }
  function plain(v) { return v && typeof v === "object" && !Array.isArray(v) ? v : null; }
  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }

  function tidyText(v) { return text(v); }
  function tidyList(v) { return Array.isArray(v) && v.every(text) ? v.slice() : null; }
  function tidyMap(v) {
    var o = plain(v);
    var keys = o ? Object.keys(o) : [];
    return o && keys.every(function (k) { return text(k) && text(o[k]); }) ? keys.reduce(function (m, k) { m[k] = o[k]; return m; }, {}) : null;
  }
  function tidyPattern(minGroups, flags) {
    return function (v) {
      if (!text(v) || v.length > LIMITS.patternLength) return null;
      try {
        new RegExp(v, flags);
        return new RegExp(v + "|").exec("").length - 1 >= minGroups ? v : null;
      } catch (e) { return null; }
    };
  }

  function tidyPhases(v) {
    var map = tidyMap(v);
    return map && Object.keys(map).length && Object.keys(map).every(function (k) { return !/^\d+$/.test(k); }) ? map : null;
  }

  function tidyKinds(v) {
    var map = tidyMap(v);
    return map && Object.keys(map).length ? map : null;
  }

  function tidyWords(v) {
    var o = plain(v), out = {};
    if (!o) return null;
    Object.keys(DEFAULT.pollerWords).forEach(function (k) {
      if (!has(o, k)) return;
      if (!text(o[k])) out = null;
      else if (out) out[k] = o[k];
    });
    return out && Object.keys(out).length ? out : null;
  }

  var COLUMN_SOURCES = ["row", "severity", "outcome"];
  function tidyColumns(v) {
    if (!Array.isArray(v) || !v.length) return null;
    var out = v.map(function (c) {
      var o = plain(c);
      if (!o || !text(o.label) || !text(o.tip) || !text(o.group) || COLUMN_SOURCES.indexOf(o.from) < 0 || !tidyList(o.keys) || !o.keys.length) return null;
      return { label: o.label, tip: o.tip, group: o.group, from: o.from, keys: o.keys.slice() };
    });
    return out.every(Boolean) ? out : null;
  }

  var TIDY = {
    settledStatuses: tidyList, verdictCardWords: tidyList, verdictRunStatus: tidyText, queuedRunStatus: tidyText, noReviewRunStatus: tidyText,
    stoppedRunStatuses: tidyList, finishedRunStatuses: tidyList, failedGenerationStates: tidyList,
    runKinds: tidyMap, reviewRunWords: tidyList, queuedKinds: tidyMap, queuedKindFallback: tidyText,
    issueNoun: tidyText, reviewNoun: tidyText, reviewsHeading: tidyText, cardHeading: tidyText, searchPlaceholder: tidyText,
    reviewClosedWords: tidyList, reviewKeySeparator: tidyText, reviewUrlPattern: tidyPattern(2, "g"), issueKeyPattern: tidyPattern(0, ""), handoffReviewPattern: tidyPattern(0, "i"), reviewStage: tidyText,
    reviewAgentName: tidyText, reviewAgentOwner: tidyText, reviewAgentPhases: tidyPhases, handoffOwner: tidyText, handoffStage: tidyText, handoffTitle: tidyText,
    vulnNoun: tidyText, dueLabel: tidyText,
    pollerName: tidyText, pollerWords: tidyWords, heldBy: tidyText, resourceWaitPattern: tidyPattern(2, ""),
    teamTitle: tidyText, teamRunKinds: tidyKinds, findingsHeading: tidyText, reviewHost: tidyText, findingsExplainer: tidyText, findingsColumns: tidyColumns,
  };

  // The usable keys of one declaration; a key whose value is the wrong shape is left out.
  function tidyDeclared(declared) {
    var raw = plain(declared), out = {};
    if (!raw) return out;
    Object.keys(TIDY).forEach(function (k) {
      var v = has(raw, k) ? TIDY[k](raw[k]) : null;
      if (v !== null) out[k] = v;
    });
    return out;
  }

  // Declarations in provider order: a later provider's usable key replaces an earlier one's.
  function overlayDeclared(list) {
    var out = {};
    (Array.isArray(list) ? list : []).forEach(function (d) {
      var t = tidyDeclared(d);
      Object.keys(t).forEach(function (k) { out[k] = t[k]; });
    });
    return out;
  }

  function escaped(words) { return words.map(function (w) { return w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }).join("|"); }
  function edged(word, boundary, edgeChar, nonWordEdge) { return boundary === "\\b" && !/[\w\s]/.test(edgeChar) ? nonWordEdge : boundary; }
  function anyOf(words, before, after) {
    if (!words.length) return /(?!)/;
    return new RegExp(words.map(function (w) {
      return edged(w, before, w.charAt(0), "(?<!\\w)") + escaped([w]) + edged(w, after, w.charAt(w.length - 1), "(?!\\w)");
    }).join("|"), "i");
  }
  function withinInput(s) { return String(s).length <= LIMITS.inputLength; }
  function lowered(words) { return words.reduce(function (m, w) { m[w.toLowerCase()] = true; return m; }, Object.create(null)); }
  function lowerKeys(map) { return Object.keys(map).reduce(function (m, k) { m[k.toLowerCase()] = map[k]; return m; }, Object.create(null)); }

  function resolveVocabulary(declared) {
    var data = {}, tidy = tidyDeclared(declared);
    Object.keys(DEFAULT).forEach(function (k) { data[k] = has(tidy, k) ? tidy[k] : DEFAULT[k]; });
    data.pollerWords = Object.keys(DEFAULT.pollerWords).reduce(function (m, k) { m[k] = has(tidy, "pollerWords") && has(tidy.pollerWords, k) ? tidy.pollerWords[k] : DEFAULT.pollerWords[k]; return m; }, {});
    if (!has(tidy, "handoffTitle")) data.handoffTitle = data.reviewAgentName + " deferred QA to a local run";
    if (!has(tidy, "findingsExplainer")) data.findingsExplainer = findingsExplainerFor(data.reviewNoun, data.issueNoun);
    if (!has(tidy, "findingsColumns")) data.findingsColumns = findingsColumnsFor(data.reviewNoun);
    var settled = lowered(data.settledStatuses), kinds = lowerKeys(data.runKinds);
    function wordSet(key, before, after) {
      try { return anyOf(data[key], before, after); } catch (e) { data[key] = DEFAULT[key]; return anyOf(DEFAULT[key], before, after); }
    }
    var verdictCard = wordSet("verdictCardWords", "\\b", "\\b"), reviewRun = wordSet("reviewRunWords", "^", "\\b"), reviewClosed = wordSet("reviewClosedWords", "", "");
    var reviewUrl = new RegExp(data.reviewUrlPattern, "g"), issueKey = new RegExp(data.issueKeyPattern), handoffReview = new RegExp(data.handoffReviewPattern, "i"), resourceWait = new RegExp(data.resourceWaitPattern);
    function bounded(key) { return has(tidy, key) ? withinInput : function () { return true; }; }
    var urlInput = bounded("reviewUrlPattern"), keyInput = bounded("issueKeyPattern"), handoffInput = bounded("handoffReviewPattern"), waitInput = bounded("resourceWaitPattern");
    var sep = data.reviewKeySeparator, numbered = new RegExp(escaped([sep]) + "\\d+$");
    function reviewNumber(key) { return numbered.test(key || "") ? key.slice(key.lastIndexOf(sep)) : null; }
    return {
      data: data,
      isSettled: function (status) { return !!settled[String(status || "").toLowerCase()]; },
      verdictOwedByCard: function (status) { return verdictCard.test(status || ""); },
      isVerdictRun: function (status) { return status === data.verdictRunStatus; },
      isQueuedRun: function (status) { return status === data.queuedRunStatus; },
      isNoReviewRun: function (status) { return status === data.noReviewRunStatus; },
      isStoppedRun: function (status) { return data.stoppedRunStatuses.indexOf(status) >= 0; },
      isFinishedRun: function (status) { return data.finishedRunStatuses.indexOf(status) >= 0; },
      isFailedGeneration: function (state) { return data.failedGenerationStates.indexOf(state) >= 0; },
      runKind: function (name) { var w = String(name || "").split(/\s+/)[0].toLowerCase(); return w in kinds ? kinds[w] : ""; },
      isReviewRun: function (name) { return reviewRun.test(name); },
      queuedKind: function (label) { return has(data.queuedKinds, label) ? data.queuedKinds[label] : data.queuedKindFallback; },
      isReviewClosed: function (status) { return reviewClosed.test(status || ""); },
      reviewNumber: reviewNumber,
      reviewRepo: function (key) { return key.indexOf(sep) > 0 ? key.slice(0, key.lastIndexOf(sep)).split("/").pop() : null; },
      shortReviewKey: function (key) { var i = key.lastIndexOf(sep); return key.slice(0, i).split("/").pop() + key.slice(i); },
      shortenReviewUrls: function (s) { return !urlInput(s) ? s : s.replace(reviewUrl, function (m, repo, number) { return (repo || "") + sep + (number || ""); }); },
      isIssueKey: function (key) { return keyInput(key || "") && issueKey.test(key || ""); },
      isHandoffReview: function (title) { return handoffInput(title) && handoffReview.test(title); },
      resourceWait: function (detail) { var m = waitInput(detail || "") ? resourceWait.exec(detail || "") : null; return m && text(m[1]) && text(m[2]) ? { res: m[1], by: m[2] } : null; },
      isReviewStage: function (stage) { return stage === data.reviewStage; },
    };
  }

  root.EngramVocabulary = { DEFAULT: DEFAULT, LIMITS: LIMITS, tidyDeclared: tidyDeclared, overlayDeclared: overlayDeclared, resolveVocabulary: resolveVocabulary, defaults: resolveVocabulary() };
})(typeof globalThis !== "undefined" ? globalThis : this);

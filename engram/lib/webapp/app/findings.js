// exports: viewFindings, loadFindings, toggleFindingOpen
var Findings = (function () {
  // ---- findings: review-finding outcomes per day, then per card ------------------------------
  var VOCABULARY = window.EngramVocabulary;
  var findings = { data: null, error: null, busy: false, poll: null, open: {} };
  var vocabMemo = { work: null, findings: null, vocab: null };

  function findingsVocab() {
    if (work.data !== vocabMemo.work || findings.data !== vocabMemo.findings) {
      var own = ((findings.data && findings.data.providers) || []).map(function (p) { return p && p.vocabulary; });
      vocabMemo = { work: work.data, findings: findings.data, vocab: VOCABULARY.resolveVocabulary(VOCABULARY.overlayDeclared(workDeclared().concat(own))) };
    }
    return vocabMemo.vocab;
  }

  function columnValue(col, row) {
    var source = col.from === "row" ? row : row[col.from] || {};
    return col.keys.reduce(function (sum, k) { return sum + (Number(source[k]) || 0); }, 0);
  }

  function loadFindings(force) {
    if (findings.busy) return;
    clearTimeout(findings.poll); findings.poll = null;
    findings.busy = true; findings.error = null;
    paintFindings();
    api("/api/findings" + (force ? "?refresh=1" : "")).then(function (f) { findings.data = f; }, function (e) { findings.error = "Could not load findings: " + e.message; })
      .then(function () {
        findings.busy = false; paintFindings();
        if (!findings.error && findings.data && findings.data.refreshing && TAB === "findings") findings.poll = setTimeout(function () { findings.poll = null; loadFindings(false); }, 1000);
      });
  }

  function toggleFindingOpen(key) { findings.open[key] = !findings.open[key]; paintFindings(); }

  function paintFindings() { var el = $("#fd-pane"); if (el && TAB === "findings") swap(el, findingsPane()); }

  function viewFindings() {
    var d = findings.data;
    if (!findings.busy && !findings.poll && !findings.error && (!d || d.refreshing)) setTimeout(function () { loadFindings(false); }, 0);
    return '<section class="fd-pane" id="fd-pane" data-keep>' + findingsPane() + "</section>";
  }

  function findingsProgress(run) {
    var secs = Math.round(run.elapsedMs / 1000), parts = [], v = findingsVocab().data;
    Object.keys(run.progress || {}).forEach(function (name) {
      var p = run.progress[name];
      parts.push(p.done < p.total ? v.reviewNoun + " " + (p.done + 1) + " of " + p.total + (p.label ? " · " + p.label : "") : p.label || p.done + " of " + p.total);
    });
    var bar = Object.keys(run.progress || {}).map(function (name) { var p = run.progress[name]; return '<progress class="fd-prog" max="' + Math.max(1, p.total) + '" value="' + p.done + '"></progress>'; }).join("");
    return '<div class="fd-run" role="status">' + bar + '<span>Checking ' + esc(v.reviewHost) + ' · ' + secs + "s" + (parts.length ? " · " + esc(parts.join(" · ")) : " · starting") + "</span></div>";
  }

  function extLink(url, text, title) {
    return url ? '<a href="' + esc(url) + '" target="_blank" rel="noopener"' + (title ? ' title="' + esc(title) + '"' : "") + ">" + esc(text) + "</a>" : esc(text);
  }

  function workLink(provider, card) {
    var item = "card:" + provider + ":" + card;
    return '<a class="fd-work" href="#t=' + esc(encodeURIComponent(TOKEN)) + "&tab=work&item=" + esc(encodeURIComponent(item))
      + '" data-item="' + esc(item) + '" title="Show this card on the Work tab">Work</a>';
  }

  function dayLabel(iso) { return new Date(/T/.test(iso) ? iso : iso + "T12:00:00").toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" }); }

  function shortMr(key) { return findingsVocab().shortReviewKey(key); }

  function cardDrill(r, span) {
    var v = findingsVocab().data;
    var mrs = r.mrs.map(function (m) { return "<li>" + extLink(m.url, shortMr(m.mr), m.mr) + "</li>"; }).join("");
    var rows = r.threads.map(function (t) {
      return '<tr><td title="' + esc(t.severity) + '">' + esc(t.severity) + '</td><td class="fd-ftitle">' + extLink(t.url, t.title || "(untitled finding)", "Open the thread in " + v.reviewHost) + "</td>"
        + '<td class="fd-nowrap">' + extLink(t.mrUrl, shortMr(t.mr), t.mr) + '</td><td class="fd-nowrap">' + esc(dayLabel(t.at)) + '</td><td class="fd-nowrap">' + esc(t.outcome) + "</td></tr>";
    }).join("");
    return '<tr class="fd-drill"><td colspan="' + span + '"><div class="fd-dd">'
      + '<div class="fd-lab">' + esc(v.reviewNoun) + 's reviewed (' + r.mrs.length + ")</div>" + (mrs ? '<ul class="fd-mrs">' + mrs + "</ul>" : '<p class="muted">None.</p>')
      + '<div class="fd-lab">Findings posted (' + r.threads.length + ")</div>"
      + (rows ? '<table class="tbl fd-sub"><thead><tr><th>Sev</th><th>Finding</th><th>' + esc(v.reviewNoun) + '</th><th>Posted</th><th>Outcome</th></tr></thead><tbody>' + rows + "</tbody></table>" : '<p class="muted">None.</p>')
      + "</div></td></tr>";
  }

  function findingsTable(p) {
    var v = findingsVocab().data, byDay = Array.isArray(p.days), rowsAll = (byDay ? p.days : p.weeks).concat([p.total]);
    var cols = v.findingsColumns.filter(function (c) { return rowsAll.some(function (r) { return Number(columnValue(c, r)) !== 0; }); });
    var hidden = v.findingsColumns.filter(function (c) { return cols.indexOf(c) < 0; });
    var first = function (i) { return i === 0 || cols[i - 1].group !== cols[i].group; };
    var cell = function (r) { return cols.map(function (c, i) { return '<td class="c-num' + (first(i) ? " fd-g" : "") + '">' + esc(String(columnValue(c, r))) + "</td>"; }).join(""); };
    var rounds = Object.keys(p.total.rounds || {}).map(function (n) { return n + "×" + p.total.rounds[n]; }).join(" · ");
    var span = cols.length + 1;
    var runs = [];
    cols.forEach(function (c, i) {
      if (first(i)) runs.push({ name: c.group, n: 0 });
      runs[runs.length - 1].n++;
    });
    var groups = runs.map(function (g) { return '<th class="fd-grp" colspan="' + g.n + '" scope="colgroup">' + esc(g.name) + "</th>"; }).join("");
    var toggle = function (attr, key, open, label, title) {
      return '<button type="button" class="fd-wk" ' + attr + '="' + esc(key) + '" aria-expanded="' + open + '" title="' + esc(title) + '"><span class="fd-chev" aria-hidden="true"></span>' + esc(label) + "</button>";
    };
    var cardRow = function (day, c) {
      var key = p.name + "|" + day + "|" + (c.card || ""), open = !!findings.open[key];
      return '<tr class="fd-wkrow fd-cardrow"><td class="fd-nowrap">' + toggle("data-fcard", key, open, c.card || "No card", "Show this card's " + v.reviewNoun + "s and findings for the day") + " "
        + (c.card ? (c.cardUrl ? extLink(c.cardUrl, v.issueNoun, "Open in " + v.issueNoun) + " " : "") + workLink(p.name, c.card) : "") + "</td>" + cell(c) + "</tr>"
        + (open ? cardDrill(c, span) : "");
    };
    var row = function (r) {
      if (!byDay) return "<tr><td>" + esc(r.week) + "</td>" + cell(r) + "</tr>";
      var key = p.name + "|" + r.day, open = !!findings.open[key];
      return '<tr class="fd-wkrow"><td>' + toggle("data-fday", key, open, dayLabel(r.day), "Show this day's cards") + "</td>" + cell(r) + "</tr>"
        + (open ? (r.cards || []).map(function (c) { return cardRow(r.day, c); }).join("") : "");
    };
    return '<div class="card fd-card"><table class="tbl fd-tbl"><thead><tr class="fd-grprow"><th rowspan="2">' + (byDay ? "Day" : "Week of") + "</th>" + groups + "</tr><tr>"
      + cols.map(function (c, i) { return '<th class="c-num' + (first(i) ? " fd-g" : "") + '" title="' + esc(c.tip) + '">' + esc(c.label) + "</th>"; }).join("") + "</tr></thead><tbody>"
      + (byDay ? p.days : p.weeks).slice().reverse().map(row).join("")
      + '<tr class="fd-total"><td>Total</td>' + cell(p.total) + "</tr></tbody></table></div>"
      + '<p class="muted">Rounds per ' + esc(v.reviewNoun) + " (rounds×" + esc(v.reviewNoun) + "s): " + esc(rounds || "none") + " · pre-existing findings: " + esc(String(p.total.preExisting)) + "</p>"
      + (hidden.length ? '<p class="muted fd-hid">Hidden (all zero): ' + esc(hidden.map(function (c) { return c.label; }).join(", ")) + "</p>" : "");
  }

  function findingsPane() {
    var v = findingsVocab().data, d = findings.data, run = d && d.refreshing, head = '<div class="fd-h"><h2>' + esc(v.findingsHeading) + "</h2>"
      + (d && d.at ? '<span class="muted">checked ' + esc(new Date(d.at).toLocaleString()) + "</span>" : "")
      + '<button type="button" class="btn" data-frefresh="1"' + (run ? " disabled" : "") + ">" + (run ? "Checking " + esc(v.reviewHost) + "…" : "Refresh") + "</button></div>"
      + (run ? findingsProgress(run) : "")
      + '<p class="muted">' + esc(v.findingsExplainer) + "</p>";
    if (findings.error) return head + '<p class="err">' + esc(findings.error) + "</p>";
    if (d && d.failed) head += '<p class="err">Last check failed: ' + esc(d.failed) + "</p>";
    if (!d || !d.providers) return head + (run || !d ? '<p class="muted">Reading every reviewed ' + esc(v.reviewNoun) + "'s threads from " + esc(v.reviewHost) + ", one " + esc(v.reviewNoun) + " at a time. The result is kept for 15 minutes and refreshed in the background.</p>" : "");
    if (!d.providers.length) return head + empty("No findings provider", "Add dashboard.findings to the engram config.json.");
    return head + d.providers.map(function (p) {
      return (d.providers.length > 1 ? "<h3>" + esc(p.name) + "</h3>" : "") + (p.error ? '<div class="err">' + esc(p.name + ": " + p.error) + errorDetailHtml(p.detail, p.name) + "</div>" : findingsTable(p));
    }).join("");
  }

  return { viewFindings: viewFindings, loadFindings: loadFindings, toggleFindingOpen: toggleFindingOpen };
})();
var viewFindings = Findings.viewFindings, loadFindings = Findings.loadFindings, toggleFindingOpen = Findings.toggleFindingOpen;

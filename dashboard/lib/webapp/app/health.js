// exports: HEALTH_POLL_MS, healthBtn, healthPop, healthOpen, placeHealthPop, pollHealth, toggleHealth, toggleHealthGroup
var Health = (function () {
  // ---- host health -------------------------------------------------------------
  var health = { data: null, error: null, busy: false, open: false, groups: {} };
  var HEALTH_POLL_MS = 15000;
  var LEVEL_RANK = { ok: 0, unknown: 1, warn: 2, bad: 3 };
  var LEVEL_WORD = { ok: "OK", unknown: "Unknown", warn: "Warning", bad: "Problem" };

  function healthProblems() {
    return health.data ? health.data.checks.filter(function (c) { return c.level !== "ok"; })
      .sort(function (a, b) { return LEVEL_RANK[b.level] - LEVEL_RANK[a.level]; }) : [];
  }

  function healthBtn() {
    if (TEAM) return "";
    var level = health.error ? "unknown" : health.data ? health.data.level : "unknown";
    var probs = healthProblems(), top = probs[0];
    var text = health.error ? "Host <b>?</b>" : !health.data ? "Host <b>–</b>" : !top ? "Host <b>OK</b>"
      : "<b>" + esc(top.tag || top.label) + "</b>" + (probs.length > 1 ? " +" + (probs.length - 1) : "");
    return '<button type="button" class="vital hb" data-health="1" aria-haspopup="dialog" aria-expanded="' + health.open + '" title="Host health">'
      + '<span class="hb-dot l-' + level + '" aria-hidden="true"></span><span class="hb-t">' + text + "</span></button>";
  }

  var HEALTH_GROUP_ORDER = ["Machine", "Claude", "Chains"];

  function healthGroups(checks) {
    var by = {}, names = [];
    checks.forEach(function (c) {
      var g = c.group || "Other";
      if (!by[g]) { by[g] = []; names.push(g); }
      by[g].push(c);
    });
    var rank = function (g) { var i = HEALTH_GROUP_ORDER.indexOf(g); return i < 0 ? HEALTH_GROUP_ORDER.length : i; };
    names.sort(function (a, b) { return rank(a) - rank(b); });
    return names.map(function (g) { return [g, by[g]]; });
  }

  function healthProblemRow(c) {
    return '<li class="hp-row"><span class="hb-dot l-' + c.level + '" title="' + LEVEL_WORD[c.level] + '"></span>'
      + '<span class="hp-label">' + esc(c.label) + '</span><span class="hp-val l-' + c.level + '">' + esc(c.value) + "</span>"
      + (c.detail ? '<span class="hp-detail">' + esc(c.detail) + "</span>" : "") + "</li>";
  }

  function healthGroupHtml(g) {
    var open = !!health.groups[g[0]];
    return '<div class="hp-g"><button type="button" class="hp-gh" data-hgroup="' + esc(g[0]) + '" aria-expanded="' + open + '">'
      + '<span class="hp-caret" aria-hidden="true">' + (open ? "▾" : "▸") + "</span>"
      + "<b>" + esc(g[0]) + '</b><span class="muted"> · ' + g[1].length + " OK</span></button>"
      + (open ? '<dl class="hp-grid">' + g[1].map(function (c) { return "<dt>" + esc(c.label) + "</dt><dd>" + esc(c.value) + "</dd>"; }).join("") + "</dl>" : "")
      + "</div>";
  }

  function healthPop() {
    if (health.error) return '<div class="hp-h"><b>Host health</b></div><p class="err">' + esc(health.error) + "</p>";
    if (!health.data) return '<div class="hp-h"><b>Host health</b></div><p class="muted">Checking…</p>';
    var all = health.data.checks, probs = healthProblems();
    var oks = all.filter(function (c) { return c.level === "ok"; });
    var level = probs.length ? health.data.level : "ok";
    var verdict = probs.length ? probs.length + " need" + (probs.length === 1 ? "s" : "") + " attention" : "All " + all.length + " checks OK";
    var ago = Math.max(0, Math.round((Date.now() - health.data.at) / 1000));
    return '<div class="hp-h"><span class="hp-verdict l-' + level + '"><span class="hb-dot l-' + level + '" aria-hidden="true"></span>' + verdict + "</span>"
      + '<span class="muted">checked ' + (ago < 5 ? "just now" : ago + "s ago") + "</span></div>"
      + (probs.length ? '<ul class="hp-list">' + probs.map(healthProblemRow).join("") + "</ul>" : "")
      + (oks.length ? '<div class="hp-groups">' + healthGroups(oks).map(healthGroupHtml).join("") + "</div>" : "");
  }

  function placeHealthPop() {
    var pop = document.getElementById("health-pop"), btn = $("#health .hb");
    if (!pop || !btn || pop.hidden) return;
    var r = btn.getBoundingClientRect();
    pop.style.top = Math.round(r.bottom + 6) + "px";
    pop.style.left = Math.round(Math.max(16, Math.min(r.right - pop.offsetWidth, window.innerWidth - pop.offsetWidth - 16))) + "px";
  }

  function paintHealth() {
    var el = $("#health"), pop = document.getElementById("health-pop");
    if (el) swap(el, healthBtn());
    if (!pop) return;
    pop.hidden = !health.open;
    if (health.open) { swap(pop, healthPop()); placeHealthPop(); }
  }

  function healthOpen() { return health.open; }

  function toggleHealthGroup(g) { health.groups[g] = !health.groups[g]; paintHealth(); }

  function toggleHealth(open) {
    health.open = open == null ? !health.open : open;
    paintHealth();
  }

  function pollHealth() {
    if (TEAM || health.busy) return;
    health.busy = true;
    api("/api/health").then(function (h) { health.data = h; health.error = null; }, function (e) { health.error = "Could not check the host: " + e.message; })
      .then(function () { health.busy = false; paintHealth(); });
  }

  return { HEALTH_POLL_MS: HEALTH_POLL_MS, healthBtn: healthBtn, healthPop: healthPop, healthOpen: healthOpen, placeHealthPop: placeHealthPop, pollHealth: pollHealth, toggleHealth: toggleHealth, toggleHealthGroup: toggleHealthGroup };
})();
var HEALTH_POLL_MS = Health.HEALTH_POLL_MS, healthBtn = Health.healthBtn, healthPop = Health.healthPop, healthOpen = Health.healthOpen, placeHealthPop = Health.placeHealthPop, pollHealth = Health.pollHealth, toggleHealth = Health.toggleHealth, toggleHealthGroup = Health.toggleHealthGroup;

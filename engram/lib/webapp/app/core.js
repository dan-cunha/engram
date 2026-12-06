  var TEAM = (window.__ENGRAM__ || {}).role === "team";
  var HASH = new URLSearchParams(location.hash.slice(1));
  var TOKEN = TEAM ? "" : HASH.get("t") || "";
  try { if (!TEAM) { if (TOKEN) localStorage.setItem("engram-token", TOKEN); else TOKEN = localStorage.getItem("engram-token") || ""; } } catch (e) {}
  if (TOKEN && !HASH.get("t")) { HASH.set("t", TOKEN); history.replaceState(null, "", "#" + HASH.toString()); }
  var CFG = window.__ENGRAM__ || {};
  var SPACES = [["work", "Work"], ["sessions", "Sessions"], ["findings", "Findings"]].filter(function (s) { return TEAM ? s[0] === "work" : s[0] !== "findings" || CFG.findings; });
  var OLD_TABS = { chains: "work", chain: "work", handoffs: "work", stash: "work", context: "work", memories: "work", health: "work", budget: "work", doctor: "work", records: "work", inbox: "work" };
  var S = null;
  function spaceOf(t) { return SPACES.some(function (s) { return s[0] === t; }) ? t : null; }
  var TAB = spaceOf(HASH.get("tab")) || spaceOf(OLD_TABS[HASH.get("tab")]) || "work";
  var WHO_PREFS = "engram-admin-prefs:v1";
  var FOLDED_BY_DEFAULT = { done: true, superseded: true };
  var ui = {
    item: TAB === "work" ? HASH.get("item") : null, hashRun: TAB === "work" && !!HASH.get("run"), handoff: null, findRaw: "", vital: null, topFind: false, topVitals: false,
    openSections: {}, renaming: null, newChain: null, chainForm: { goal: "", name: "", next: "", starter: "", input: "", fields: {} },
    showDismissed: false, drawer: TAB === "work" && !!(HASH.get("item") || HASH.get("run")), wide: typeof adminPrefs().wide === "boolean" ? adminPrefs().wide : null, drop: null, stopAsk: null, focusBox: false, dragging: null,
    bf: { kind: "all", mine: false, repo: "" },
    who: HASH.get("who") || String(adminPrefs().who || ""),
    folded: savedFolds(),
    view: HASH.get("view") === "board" || HASH.get("view") === "stack" ? HASH.get("view") : adminPrefs().view === "board" ? "board" : "stack",
    menuOpen: false, stackAll: false,
  };
  function adminPrefs() { try { return JSON.parse(localStorage.getItem(WHO_PREFS)) || {}; } catch (e) { return {}; } }
  function savePrefs() { try { localStorage.setItem(WHO_PREFS, JSON.stringify({ who: ui.who, folded: ui.folded, view: ui.view, wide: ui.wide })); } catch (e) {} }
  function savedFolds() {
    var saved = adminPrefs().folded;
    return saved && typeof saved === "object" && !Array.isArray(saved) ? saved : Object.assign({}, FOLDED_BY_DEFAULT);
  }
  var app = document.getElementById("app");
  var RUNS = window.EngramRuns;
  var HERD = window.EngramHerd;

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function $(sel) { return app.querySelector(sel); }
  function val(sel) { var e = $(sel); return e ? e.value : ""; }
  function on(sel) { var e = $(sel); return !!(e && e.checked); }
  function num(n) { return Number(n || 0).toLocaleString(); }
  function plural(n, one, many) { return num(n) + " " + (n === 1 ? one : many || one + "s"); }
  function quote(s) { return "“" + s + "”"; }
  function empty(title, text) { return '<div class="empty-state"><b>' + esc(title) + "</b>" + (text ? esc(text) : "") + "</div>"; }
  function daysAgo(n) {
    if (n == null) return "never";
    if (n <= 0) return "today";
    if (n === 1) return "yesterday";
    if (n < 60) return n + " days ago";
    return Math.round(n / 30) + " months ago";
  }

  // ---- server ----------------------------------------------------------------
  var TEAM_NAME_KEY = "engram-team-name", nameAsk = null;
  function teamName() { try { return (localStorage.getItem(TEAM_NAME_KEY) || "").trim(); } catch (e) { return ""; } }
  function ensureName() {
    if (teamName()) return Promise.resolve(teamName());
    return nameAsk = nameAsk || askText({ title: "Your name", text: "Shown next to anything you do here. It is a label, not a login.", yes: "Save", no: "Skip", max: 80, check: function (v) { return v ? "" : "Type a name or skip."; } }).then(function (v) {
      try { if (v) localStorage.setItem(TEAM_NAME_KEY, v); } catch (e) {}
      return v || "";
    });
  }
  function api(path, opts) {
    opts = opts || {};
    var method = opts.method || "GET";
    if (TEAM && !window.EngramRoutes.teamReachable(method, path.split("?")[0])) return Promise.reject(new Error("Not available on the team dashboard"));
    if (TEAM && method === "POST") return ensureName().then(function (who) { return send(path, opts, Object.assign({ who: who }, opts.body)); });
    return send(path, opts, opts.body);
  }
  function send(path, opts, body) {
    var headers = { "content-type": "application/json" };
    if (!TEAM) headers["x-engram-token"] = TOKEN;
    return fetch(path, {
      method: opts.method || "GET",
      headers: headers,
      body: body ? JSON.stringify(body) : undefined,
    }).then(function (r) {
      return r.json().catch(function () { return { error: "HTTP " + r.status }; }).then(function (j) {
        if (!r.ok) { var e = new Error(j.error || "HTTP " + r.status); e.status = r.status; e.candidates = j.candidates; throw e; }
        return j;
      });
    });
  }

  // afterFetch runs once the new state is in, before the selection is checked against it.
  var TEAM_STATE = { stashIndex: [], stashes: [], starters: [], root: "" };
  function load(afterFetch) {
    if (TEAM) { S = TEAM_STATE; settleSelection(); settleItem(); render(); return Promise.resolve(); }
    return api("/api/state").then(function (s) {
      S = s;
      if (afterFetch) afterFetch();
      settleSelection();
      settleItem();
      render();
    }).catch(function (e) {
      if (e.status === 403 && !TEAM) { try { localStorage.removeItem("engram-token"); } catch (x) {} }
      lastHtml = "";
      app.innerHTML = '<div class="notice"><p class="err">Could not load: ' + esc(e.message) + "</p>"
        + (e.status !== 403 ? "" : TEAM ? "<p>The dashboard refused this address. Open it at the address you were given.</p>"
          : "<p>Open the full link <code>dashboard dashboard</code> printed once (it ends in <code>#t=…</code>); this browser remembers it after that.</p>") + "</div>";
    });
  }

  // ---- toast + dialog --------------------------------------------------------
  var toastTimer = null;
  function toast(msg, bad) {
    var t = document.querySelector(".toast") || document.body.appendChild(document.createElement("div"));
    t.className = "toast" + (bad ? " bad" : "");
    t.setAttribute("role", "status");
    t.textContent = msg;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.remove(); }, bad ? 7000 : 3500);
  }

  function ask(o) {
    return new Promise(function (done) {
      var d = document.createElement("dialog");
      d.innerHTML = '<div class="body"><h3>' + esc(o.title) + "</h3>"
        + (o.text ? "<p>" + esc(o.text) + "</p>" : "")
        + (o.list ? "<ul>" + o.list.map(function (x) { return "<li>" + esc(x) + "</li>"; }).join("") + "</ul>" : "")
        + '</div><div class="actions"><button class="btn" value="no">' + esc(o.no || "Cancel") + "</button>"
        + '<button class="btn ' + (o.danger ? "danger solid" : "primary") + '" value="yes">' + esc(o.yes) + "</button></div>";
      document.body.appendChild(d);
      d.addEventListener("click", function (e) {
        var b = e.target.closest("button[value]");
        if (b) d.close(b.value);
      });
      d.addEventListener("close", function () { d.remove(); done(d.returnValue === "yes"); });
      d.showModal();
      d.querySelector('[value="' + (o.danger ? "no" : "yes") + '"]').focus();
    });
  }

  function askText(o) {
    return new Promise(function (done) {
      var d = document.createElement("dialog"), value = null;
      d.innerHTML = '<form><div class="body"><h3>' + esc(o.title) + "</h3>" + (o.text ? "<p>" + esc(o.text) + "</p>" : "")
        + '<input type="text" maxlength="' + (o.max || 200) + '" aria-label="' + esc(o.title) + '" autocomplete="off"><p class="err" role="alert" hidden></p></div>'
        + '<div class="actions"><button type="button" class="btn" value="no">' + esc(o.no || "Cancel") + '</button><button type="submit" class="btn primary">' + esc(o.yes) + "</button></div></form>";
      document.body.appendChild(d);
      d.addEventListener("click", function (e) { if (e.target.closest("button[value]")) d.close(); });
      d.querySelector("form").addEventListener("submit", function (e) {
        e.preventDefault();
        var v = d.querySelector("input").value.trim(), bad = o.check ? o.check(v) : "", msg = d.querySelector(".err");
        msg.hidden = !bad;
        msg.textContent = bad || "";
        if (bad) return;
        value = v;
        d.close();
      });
      d.addEventListener("close", function () { d.remove(); done(value); });
      d.showModal();
      d.querySelector("input").focus();
    });
  }

  function copy(text, what) {
    var ok = function () { toast("Copied " + what); };
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text).then(ok, function () { copyFallback(text, ok); });
    copyFallback(text, ok);
  }
  // Plain-http hosts (tailnet IP/hostname) are not a secure context, so navigator.clipboard is undefined there.
  function copyFallback(text, ok) {
    var ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.cssText = "position:fixed;top:0;left:0;opacity:0";
    document.body.appendChild(ta);
    ta.select();
    var done = false;
    try { done = document.execCommand("copy"); } catch (e) { done = false; }
    ta.remove();
    if (done) ok(); else toast("Could not copy — select the text and copy it by hand", true);
  }

  // ---- frame -----------------------------------------------------------------
  var lastView = "";

  function findTerm() { return ui.findRaw.trim(); }

  var lastHtml = "";

  function scrollOffsets() {
    var out = {};
    app.querySelectorAll("[id]").forEach(function (e) { if (e.scrollTop || e.scrollLeft) out[e.id] = [e.scrollTop, e.scrollLeft]; });
    return out;
  }

  function render() {
    var view = TAB;
    var html = '<div class="shell">' + topbar() + '<div class="main">' + (TAB === "work" ? viewWork() : TAB === "sessions" ? viewSessions() : viewFindings()) + "</div></div>"
      + (TEAM ? "" : '<div class="hp" id="health-pop" role="dialog" aria-label="Host health"' + (healthOpen() ? "" : " hidden") + ">" + healthPop() + "</div>");
    var changed = html !== lastHtml;
    var kept = {}, winX = window.scrollX, winY = window.scrollY, refocus = null;
    if (changed) {
      if (view === lastView) kept = scrollOffsets();
      saveChainScroll();
      var active = document.activeElement;
      if (active && active.id === "find") refocus = { id: active.id, start: active.selectionStart, end: active.selectionEnd };
      app.innerHTML = html;
      lastHtml = html;
    }
    placeHealthPop();
    lastView = view;
    if (TAB === "work") attachWork();
    if (TAB === "sessions") attachSessions();
    if (!changed) return;
    Object.keys(kept).forEach(function (id) { var e = document.getElementById(id); if (e) { e.scrollTop = kept[id][0]; e.scrollLeft = kept[id][1]; } });
    if (chain.root && chain.root.isConnected) restoreChainScroll();
    if (winX || winY) window.scrollTo({ left: winX, top: winY, behavior: "instant" });
    var back = refocus && document.activeElement === document.body ? document.getElementById(refocus.id) : null;
    if (back) { back.focus({ preventScroll: true }); back.setSelectionRange(refocus.start, refocus.end); }
  }

  var PHONE = window.matchMedia("(max-width:520px)");

  var ICON_FIND = '<svg viewBox="0 0 16 16" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5 14 14"/></svg>';
  var ICON_VITALS = '<svg viewBox="0 0 16 16" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M3 13V8M8 13V3M13 13V6"/></svg>';

  function topbar() {
    return '<header class="topbar' + (ui.topFind ? " find-open" : "") + (ui.topVitals ? " vitals-open" : "") + '"><span class="wordmark"' + (TEAM ? "" : ' title="Closes by itself about a minute after you close this tab."') + '>' + (CFG.icon ? '<span class="mark" aria-hidden="true">' + CFG.icon + "</span>" : "") + 'engram</span>'
      + '<div class="seg" role="group" aria-label="Space">' + SPACES.map(function (s) {
        return '<button type="button" class="seg-btn" data-tab="' + s[0] + '" aria-pressed="' + (TAB === s[0]) + '">' + s[1] + "</button>";
      }).join("") + "</div>"
      + '<label class="search find"><input type="text" id="find" data-fk="find" placeholder="' + esc(vocab().data.searchPlaceholder) + '" aria-label="Find" value="' + esc(ui.findRaw) + '"><kbd>⌘K</kbd></label>'
      + '<button type="button" class="tb-btn tb-find-btn" data-tfind="1" aria-label="Find" aria-expanded="' + ui.topFind + '">' + ICON_FIND + "</button>"
      + '<button type="button" class="tb-btn tb-vitals-btn" data-tvitals="1" aria-label="Status" aria-controls="vitals" aria-expanded="' + ui.topVitals + '">' + (CFG.icon ? '<span class="mark" aria-hidden="true">' + CFG.icon + "</span>" : ICON_VITALS) + "</button>"
      + '<div class="vitals" id="vitals">' + vitalsHtml() + "</div>"
      + '<div class="health" id="health">' + healthBtn() + "</div>"
      + (TAB === "work" ? '<div class="tb-work" id="tb-work"></div>' : "") + "</header>";
  }

  function setTopFind(open, restoreFocus) {
    ui.topFind = open;
    var bar = $(".topbar"), btn = $(".tb-find-btn");
    if (!bar) return;
    bar.classList.toggle("find-open", open);
    btn.setAttribute("aria-expanded", open);
    if (open) $("#find").focus();
    else if (restoreFocus) btn.focus();
  }

  function toggleTopVitals(open) {
    ui.topVitals = open == null ? !ui.topVitals : open;
    var bar = $(".topbar"), btn = $(".tb-vitals-btn");
    var hadFocus = bar.querySelector(".vitals").contains(document.activeElement);
    bar.classList.toggle("vitals-open", ui.topVitals);
    btn.setAttribute("aria-expanded", ui.topVitals);
    if (!ui.topVitals && hadFocus) btn.focus();
  }

  var TONES = {
    live: ["good", "dot"], running: ["good", "dot"], done: ["good", "check"],
    "handed-off": ["accent", "check"], answered: ["accent", "check"],
    blocked: ["warn", "tri"],
    dead: ["bad", "x"], "check-failed": ["bad", "x"], "timed-out": ["bad", "x"], "gave-up": ["bad", "x"], "launch-error": ["bad", "x"],
    stopped: ["mute", "sq"], ended: ["mute", "sq"], opener: ["mute", "ring"], closed: ["mute", "ring"],
  };
  var SHAPES = {
    dot: '<circle cx="6" cy="6" r="3.4"/>',
    check: '<path d="M2.4 6.5l2.4 2.4 4.8-5.2" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>',
    tri: '<path d="M6 1.8l4.8 8.4H1.2z"/>',
    x: '<path d="M2.8 2.8l6.4 6.4M9.2 2.8l-6.4 6.4" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/>',
    sq: '<rect x="2.4" y="2.4" width="7.2" height="7.2" rx="1.2"/>',
    ring: '<circle cx="6" cy="6" r="3.1" fill="none" stroke="currentColor" stroke-width="1.7"/>',
    clock: '<circle cx="6" cy="6" r="4.3" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M6 3.7V6l1.6 1.1" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>',
  };
  var ICON_COPY = '<svg class="gl" viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M5 15V6a2 2 0 0 1 2-2h8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';

  function toMs(v) { return RUNS.toMs(v); }
  function dollars(n) { return "$" + Number(n || 0).toFixed(2); }
  function dur(ms) {
    if (ms == null || !isFinite(ms) || ms < 0) return "—";
    var m = Math.floor(ms / 60000);
    if (m < 1) return "<1m";
    return m < 60 ? m + "m" : Math.floor(m / 60) + "h " + String(m % 60).padStart(2, "0") + "m";
  }
  function ago(v) {
    var t = toMs(v);
    if (!isFinite(t)) return "unknown";
    var s = Math.max(0, (Date.now() - t) / 1000);
    if (s < 60) return "just now";
    if (s < 3600) return Math.floor(s / 60) + " min ago";
    if (s < 86400) return Math.floor(s / 3600) + "h ago";
    return daysAgo(Math.floor(s / 86400));
  }
  function clock(v) {
    var t = toMs(v);
    return isFinite(t) ? new Date(t).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", second: "2-digit" }) : "";
  }
  function percent(part, whole) { return whole > 0 ? Math.max(0, Math.min(100, (part / whole) * 100)) : 0; }
  function runKey(r) { return RUNS.runKey(r); }
  function runBase(sel) {
    var p = RUNS.splitRunKey(sel);
    return "/api/chain/run/" + encodeURIComponent(p.slug) + "/" + encodeURIComponent(p.run);
  }
  function setHash(key, value) {
    if (value == null) HASH.delete(key); else HASH.set(key, value);
    history.replaceState(null, "", "#" + HASH.toString());
  }
  function tone(state) { return TONES[state] || ["mute", "sq"]; }
  function glyph(state) { return '<svg class="gl t-' + tone(state)[0] + '" viewBox="0 0 12 12" aria-hidden="true">' + SHAPES[tone(state)[1]] + "</svg>"; }
  function dotTone(state) { return needsYou(state) ? "warn" : tone(state)[0]; }

  // Writes html into el only when it changed, and puts focus (and a text selection) back on the same control afterwards.
  function swap(el, html) {
    if (el._html === html) return false;
    var focused = document.activeElement;
    var key = focused && el.contains(focused) ? focused.getAttribute("data-fk") || focused.id : "";
    var range = key && focused.selectionStart != null ? [focused.selectionStart, focused.selectionEnd] : null;
    el._html = html;
    el.innerHTML = html;
    if (!key) return true;
    var back = el.querySelector('[data-fk="' + CSS.escape(key) + '"]') || document.getElementById(key);
    if (back) { back.focus(); if (range && back.setSelectionRange) back.setSelectionRange(range[0], range[1]); }
    return true;
  }

  // ---- safe markdown: every character of the source is escaped before any tag is added ----
  function inlineMd(s) {
    var codes = [];
    s = s.replace(/`([^`\n]+)`/g, function (_, c) { codes.push(c); return "\u0000" + (codes.length - 1) + "\u0000"; });
    s = esc(s);
    s = s.replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, '$1 <span class="md-url">($2)</span>');
    s = s.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/(^|[^*\w])\*([^*\n]+)\*(?![*\w])/g, "$1<em>$2</em>");
    s = s.replace(/(^|[^\w])_([^_\n]+)_(?!\w)/g, "$1<em>$2</em>");
    return s.replace(/\u0000(\d+)\u0000/g, function (_, i) { return "<code>" + esc(codes[Number(i)]) + "</code>"; });
  }

  function md(src) {
    var lines = String(src == null ? "" : src).replace(/\u0000/g, "").replace(/\r\n?/g, "\n").split("\n");
    var out = [], para = [], i = 0, m;
    function flush() {
      if (para.length) out.push("<p>" + para.map(inlineMd).join("<br>") + "</p>");
      para = [];
    }
    while (i < lines.length) {
      var line = lines[i];
      if (/^\s*```/.test(line)) {
        flush();
        var code = [];
        for (i++; i < lines.length && !/^\s*```\s*$/.test(lines[i]); i++) code.push(lines[i]);
        i++;
        out.push('<pre class="md-code"><code>' + esc(code.join("\n")) + "</code></pre>");
      } else if ((m = /^(#{1,6})\s+(.*)$/.exec(line))) {
        flush();
        var level = Math.min(6, m[1].length + 2);
        var inline = /^(\S+)\s{2,}(\S.*)$/.exec(m[2]);
        out.push("<h" + level + ' class="md-h">' + inlineMd(inline ? inline[1] : m[2]) + "</h" + level + ">" + (inline ? "<p>" + inlineMd(inline[2]) + "</p>" : ""));
        i++;
      } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
        flush(); out.push("<hr>"); i++;
      } else if (/^\s*>/.test(line)) {
        flush();
        var quote = [];
        for (; i < lines.length && /^\s*>/.test(lines[i]); i++) quote.push(lines[i].replace(/^\s*>\s?/, ""));
        out.push("<blockquote>" + quote.map(inlineMd).join("<br>") + "</blockquote>");
      } else if (/^(\s*)([-*+]|\d+[.)])\s+/.test(line)) {
        flush();
        var tag = /^\s*\d/.test(line) ? "ol" : "ul", items = [];
        for (; i < lines.length; i++) {
          var item = /^(\s*)(?:[-*+]|\d+[.)])\s+(.*)$/.exec(lines[i]);
          if (item) items.push({ depth: Math.min(3, Math.floor(item[1].length / 2)), text: item[2] });
          else if (items.length && lines[i].trim() && /^\s+/.test(lines[i])) items[items.length - 1].text += "\n" + lines[i].trim();
          else break;
        }
        out.push("<" + tag + ">" + items.map(function (x) {
          return '<li class="md-d' + x.depth + '">' + x.text.split("\n").map(inlineMd).join("<br>") + "</li>";
        }).join("") + "</" + tag + ">");
      } else if (!line.trim()) {
        flush(); i++;
      } else {
        para.push(line); i++;
      }
    }
    flush();
    return out.join("");
  }

  function vitalsHtml() {
    var counts = workReady() && workLoaded() ? boardCounts() : null, needs = counts ? counts.needs : "–", running = counts ? counts.running : "–";
    var btn = function (key, text, cls, tip) {
      return '<button type="button" class="vital' + (cls ? " " + cls : "") + '" data-vital="' + key + '" aria-pressed="' + (ui.vital === key) + '"' + (tip ? ' title="' + esc(tip) + '"' : "") + ">" + text + "</button>";
    };
    var board = boardState(), holds = board && board.capacity ? board.capacity.holds : [];
    var held = holds.map(function (h) { return h.resource + (h.card ? " " + vocab().data.heldBy + " " + h.card : ""); }).join("\n");
    return btn("needs", "<b>" + needs + "</b> needs you", needs ? "t-warn" : "") + btn("running", "<b>" + running + "</b> running", "", held)
      + (TAB === "work" ? "" : vitalsExtraHtml());
  }
  function vitalsExtraHtml() {
    return (chain.today ? '<span class="vital static" title="Chain run cost today across ' + esc(plural(chain.today.runs, "run")) + ', from list-price estimates, not a bill">today <b>' + esc(dollars(chain.today.cost)) + "</b></span>" : "");
  }
  function paintVitals() { var el = $("#vitals"); if (el) swap(el, vitalsHtml()); }

  function go(tab) {
    TAB = tab;
    ui.menuOpen = false;
    ui.focusBox = false;
    syncHash();
  }

  function syncHash() {
    HASH.set("tab", TAB);
    ["sub", "sel", "g", "item", "run", "gen", "all", "qs", "qk", "who", "view"].forEach(function (k) { HASH.delete(k); });
    if (TAB === "work" && ui.item) HASH.set("item", ui.item);
    if (TAB === "work" && ui.who) HASH.set("who", ui.who);
    if (TAB === "work") HASH.set("view", ui.view);
    if (TAB === "work" && chain.sel) HASH.set("run", chain.sel);
    if (TAB === "work" && chain.sel && chain.gen != null && !chain.following) HASH.set("gen", String(chain.gen));
    history.replaceState(null, "", "#" + HASH.toString());
  }

  function finds(text) {
    var term = findTerm();
    if (!term) return true;
    return String(text == null ? "" : text).toLowerCase().indexOf(term.toLowerCase()) >= 0;
  }

  // Drops a selection or edit that no longer exists after a reload (or a stale URL).
  function settleSelection() {
    if (ui.handoff && !handoffByAbs(ui.handoff)) ui.handoff = null;
    syncHash();
  }

  function startPolling() {
    pollRuns(); pollDetail(); pollWork(); pollHealth();
    setInterval(function () { if (!document.hidden) pollRuns(); }, 5000);
    setInterval(detailTick, 2000);
    setInterval(function () { if (!document.hidden) pollWork(); }, WORK_POLL_MS);
    if (TEAM) return;
    setInterval(function () { if (!document.hidden) pollHealth(); }, HEALTH_POLL_MS);
    setInterval(function () { if (chain.mounted && !document.hidden && chainOpen()) paintPulse(chain.mounted); }, 1000);
    startHerdPolling();
  }

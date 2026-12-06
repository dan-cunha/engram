  // ---- events ----------------------------------------------------------------
  function setMenu(open) {
    if (ui.menuOpen === open) return;
    ui.menuOpen = open;
    paintWork();
  }

  function dismissPanel() {
    if (TAB === "work") return dismissWorkPanel();
  }

  function repaint() { if (TAB === "work") paintWork(); }

  app.addEventListener("focusout", function (e) {
    if (e.target.id !== "find" || !ui.topFind) return;
    setTimeout(function () { if (ui.topFind && document.activeElement !== $("#find")) setTopFind(false); }, 0);
  });

  app.addEventListener("input", function (e) {
    var id = e.target.id;
    if (id === "find") {
      ui.findRaw = e.target.value;
      repaint(); return;
    }
    if (e.target.hasAttribute("data-hdreply")) { editHerdDraft(e.target); return; }
    if (id === "ch-answer") { chain.answerText = e.target.value; return; }
    if (id === "ask-text") { editAskDraft(e.target.value); return; }
    if (id === "ch-message") { chain.messageText = e.target.value; return; }
    if (id === "nc-goal" || id === "nc-name" || id === "nc-next" || id === "nc-input") { ui.chainForm[id.slice(3)] = e.target.value; return; }
    if (e.target.dataset.ncfield) { ui.chainForm.fields[e.target.dataset.ncfield] = e.target.type === "checkbox" ? e.target.checked : e.target.value; return; }
    if (id === "as-q") { chain.assets.query = e.target.value; paintAssets(); return; }
    if (id === "ch-q") {
      chain.query = e.target.value.trim().toLowerCase();
      chain.searchOpen = true;
      if (chain.mounted) applySearch(chain.mounted);
      paintSearch();
      return;
    }
  });

  app.addEventListener("change", function (e) {
    if (e.target.hasAttribute("data-bfrepo")) { ui.bf.repo = e.target.value; paintWork(); return; }
    if (e.target.hasAttribute("data-qwho")) { ui.who = e.target.value; savePrefs(); syncHash(); paintWork(); return; }
  });

  app.addEventListener("toggle", function (e) {
    if (e.target.dataset && e.target.dataset.sec) ui.openSections[e.target.dataset.sec] = e.target.open;
  }, true);

  app.addEventListener("submit", function (e) {
    e.preventDefault();
    var f = e.target;
    if (f.dataset.answerForm) return sendAnswer();
    if (f.dataset.askForm) return sendAsk();
    if (f.dataset.messageForm) return sendMessage();
    if (f.dataset.chainForm) return startChain();
    if (f.dataset.renameForm) return renameHandoff(f.dataset.renameForm);
  });

  app.addEventListener("click", function (e) {
    var t = e.target.closest("[data-health],[data-tfind],[data-tvitals],[data-frefresh],[data-fday],[data-fcard],[data-ch],[data-tab],[data-item],[data-vital],[data-rename],[data-drop],[data-handoff],[data-copy],[data-newchain],[data-newchain-cancel],[data-ncpick],[data-dismiss],[data-undismiss],[data-qdismissall],[data-qshowdis],[data-qfold],[data-hgroup],[data-vact],[data-vmore],[data-dr],[data-bact],[data-dact],[data-pact],[data-tact],[data-bf],[data-sview],[data-menu],[data-stackall],[data-hdcomplete],[data-hdghost],[data-hdact]");
    if (!t || e.target.closest("a[data-ext]")) return;
    var d = t.dataset;

    if (d.copy) return copy(d.copy, d.what || "text");
    if (d.vact) return runVulnAction(d);
    if (d.vmore) return toggleVulnMore(d.vmore);
    if (d.dr) return drawerClick(d.dr);
    if (d.bact) return boardAction(d);
    if (d.dact) return confirmDrop(d.dact === "yes");
    if (d.pact) return runPoller(d.pact);
    if (d.tact !== undefined) return runTeamAction(Number(d.tact));
    if (d.sview) { ui.view = d.sview; savePrefs(); syncHash(); return paintWork(); }
    if (d.menu) return setMenu(!ui.menuOpen);
    if (d.stackall) { ui.stackAll = !ui.stackAll; return paintWork(); }
    if (d.bf) { if (d.bf === "mine") ui.bf.mine = !ui.bf.mine; else ui.bf.kind = d.v; return paintWork(); }
    if (d.hdact) return herdClick(d);
    if (d.hdghost) return toggleHerdGhost(Number(d.hdghost));
    if (d.hdcomplete) return toggleHerdComplete();
    if (d.health) return toggleHealth();
    if (d.tfind) return setTopFind(true);
    if (d.tvitals) return toggleTopVitals();
    if (d.hgroup) return toggleHealthGroup(d.hgroup);
    if (d.frefresh) return loadFindings(true);
    if (d.fday) return toggleFindingOpen(d.fday);
    if (d.fcard) return toggleFindingOpen(d.fcard);
    if (d.ch) return chainClick(t);

    if (d.tab) {
      if (d.tab === TAB) return;
      ui.renaming = null; go(d.tab); render();
      return;
    }
    if (d.newchain != null) return openNewChain(d.newchain || "");
    if (d.newchainCancel) { ui.newChain = null; if (!ui.item) ui.drawer = false; return paintWork(); }
    if (d.ncpick != null) return pickStarter(d.ncpick);
    if (d.dismiss) return dismissKey(d.dismiss);
    if (d.undismiss) return dismissKey(d.undismiss, true);
    if (d.qdismissall != null) return dismissGroup(d.qdismissall);
    if (d.qfold) { ui.folded[d.qfold] = t.getAttribute("aria-expanded") === "true"; savePrefs(); return paintWork(); }
    if (d.qshowdis != null) { ui.showDismissed = !ui.showDismissed; return paintWork(); }
    if (d.item) {
      e.preventDefault();
      ui.newChain = null;
      if (TAB !== "work") { go("work"); render(); }
      return selectItem(d.item);
    }
    if (d.vital != null) {
      ui.vital = ui.vital === d.vital || !d.vital ? null : d.vital;
      if (TAB !== "work") { go("work"); render(); } else paintWork();
      return;
    }
    if (d.handoff != null) return openHandoff(d.handoff);

    if (d.rename != null) {
      ui.renaming = d.rename || null;
      paintWork();
      var ft = $("#f-title"); if (ft) { ft.focus(); ft.select(); }
      return;
    }

    if (d.drop) return dropHandoff(d.drop);
  });

  document.addEventListener("keydown", function (e) {
    if (document.querySelector("dialog")) return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      var f = $("#find");
      if (!f) return;
      if (PHONE.matches && !ui.topFind) setTopFind(true); else f.focus();
      f.select(); return;
    }
    if (e.key === "Escape" && e.target.id === "find" && ui.topFind && PHONE.matches) { setTopFind(false, true); return; }
    if (e.key === "Escape" && ui.findRaw && (e.target.id === "find" || e.target.classList.contains("tb-find-btn"))) {
      ui.findRaw = ""; var fe = document.getElementById("find"); if (fe) fe.value = "";
      repaint(); return;
    }
    if (e.key === "Escape" && healthOpen()) { toggleHealth(false); return; }
    if (e.key === "Escape" && ui.menuOpen) { setMenu(false); var mb = $(".tb-more"); if (mb) mb.focus(); return; }
    if (e.key === "Escape" && ui.topVitals && PHONE.matches) { toggleTopVitals(false); return; }
    if ((e.key === "Enter" || e.key === " ") && e.target.classList && (e.target.classList.contains("bd-card") || e.target.classList.contains("stk-row"))) { e.preventDefault(); selectItem(e.target.dataset.item); return; }
    if (e.key === "Escape" && e.target.id === "ch-q") {
      if (PHONE.matches) { closeSearch(); chain.el.sq.focus(); }
      return;
    }
    if (e.key === "Escape") { dismissPanel(); return; }
  });

  app.addEventListener("keydown", function (e) {
    if (e.target.hasAttribute && e.target.hasAttribute("data-hdreply")) {
      if (!e.metaKey && !e.ctrlKey && !e.altKey) e.stopPropagation();
      if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); sendHerdReply(Number(e.target.getAttribute("data-hdreply"))); }
      return;
    }
    chainKey(e);
  });

  document.addEventListener("pointerdown", function (e) { herdPointerDown(e.target); }, true);
  ["pointerup", "pointercancel"].forEach(function (type) {
    document.addEventListener(type, herdPointerUp, true);
  });
  document.addEventListener("pointermove", herdPointerMove);
  document.addEventListener("selectionchange", flushHerdPaint);
  document.documentElement.addEventListener("mouseleave", herdMouseLeave);
  window.addEventListener("blur", releaseHerd);
  app.addEventListener("compositionstart", function (e) { if (e.target.hasAttribute("data-hdreply")) herdCompositionStart(); });
  app.addEventListener("compositionend", function (e) { if (e.target.hasAttribute("data-hdreply")) herdCompositionEnd(); });

  document.addEventListener("click", function (e) {
    var path = e.composedPath();
    if (ui.menuOpen && !path.some(function (n) { return n.classList && n.classList.contains("tb-menu-wrap"); })) setMenu(false);
    if (healthOpen() && path.indexOf(document.getElementById("health")) < 0 && path.indexOf(document.getElementById("health-pop")) < 0) toggleHealth(false);
    if (ui.topVitals && PHONE.matches && !path.some(function (n) { return n.classList && (n.classList.contains("vitals") || n.classList.contains("tb-vitals-btn")); })) toggleTopVitals(false);
  });

  document.addEventListener("visibilitychange", function () {
    if (document.hidden) return;
    pollRuns(); pollDetail(); pollWork(); pollHealth(); pollHerd();
  });

  window.addEventListener("hashchange", function () {
    if (!TEAM && new URLSearchParams(location.hash.slice(1)).get("t") !== TOKEN) location.reload();
  });

  window.addEventListener("resize", placeHealthPop);
  window.addEventListener("resize", function () { if (TEAM) fitNow(); });

  window.addEventListener("focus", function () {
    pollHerd();
    if (S && !TEAM && !ui.renaming && !document.querySelector("dialog")) load();
  });

  if (!TOKEN && !TEAM) {
    app.innerHTML = '<div class="notice"><h1>engram</h1><p class="err">This page needs the full address that <code>dashboard dashboard</code> printed '
      + "(it ends in <code>#t=…</code>). Open that link once; this browser remembers it after that.</p></div>";
    return;
  }
  if (!TEAM) setInterval(function () { fetch("/api/ping", { method: "POST", headers: { "x-engram-token": TOKEN } }).catch(function () {}); }, 15000);
  if (TEAM) ensureName();
  load().then(startPolling);

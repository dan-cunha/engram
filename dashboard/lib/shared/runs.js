(function (root) {
  var CHAIN_TITLE = /^chain [\w-]+: (.*?)…?$/;
  var CHAIN_PREFIX = /^chain [\w-]+:\s*/i;
  var CHAIN_DONE = /^chain done:/i;

  function toMs(v) { return typeof v === "number" ? v : Date.parse(v); }
  var GENERATION_SUFFIX = {
    torch: ".torch.md", log: ".jsonl", err: ".err", session: ".session.json",
    cutTold: ".cut-told", nextRepeated: ".next-repeated", review: ".review", triage: ".triage",
  };

  function runKey(r) { return r.slug + "/" + r.run; }
  function splitStoredKey(key) {
    var at = typeof key === "string" ? key.lastIndexOf("/") : -1;
    return at < 0 ? null : { slug: key.slice(0, at), run: key.slice(at + 1) };
  }
  function sameRunKey(storedKey, currentKey) {
    if (storedKey === currentKey) return true;
    var stored = splitStoredKey(storedKey), current = splitStoredKey(currentKey);
    if (!stored || !current || stored.run !== current.run) return false;
    var a = stored.slug, b = current.slug;
    return projectName(a) === projectName(b) || a === projectName(b) || projectName(a) === b;
  }
  function slugOfKey(key) { var k = splitStoredKey(key); return k ? k.slug : null; }
  function projectName(slug) { return String(slug).replace(/-[0-9a-f]{8}$/, ""); }
  function splitRunKey(key) { var p = key.split("/"); return { slug: p[0], run: p[1] }; }
  function generationFile(n, kind) {
    if (!Object.prototype.hasOwnProperty.call(GENERATION_SUFFIX, kind)) throw new Error("unknown generation file kind: " + kind);
    return "gen-" + n + GENERATION_SUFFIX[kind];
  }
  function generationIndex(file, kind) {
    var suffix = GENERATION_SUFFIX[kind];
    if (file.indexOf("gen-") !== 0 || file.slice(-suffix.length) !== suffix) return null;
    var digits = file.slice(4, file.length - suffix.length);
    return /^\d+$/.test(digits) ? Number(digits) : null;
  }
  function projectOf(store) { return projectName(String(store).replace(/\/\.engram\/stash$/, "").split("/").pop()); }
  function plainTitle(s, vocab) { return (vocab || root.EngramVocabulary.defaults).shortenReviewUrls(String(s || "").replace(/^Done when:\s*/i, "")); }
  function plainGoal(run) { return String(run.goal || "").replace(/^Done when:\s*/i, ""); }
  function runTitle(run, vocab) { return plainTitle(run.name || run.heading || run.goal, vocab); }
  function handoffTitle(h, vocab) { return plainTitle(String(h.title == null ? h.name : h.title).replace(CHAIN_PREFIX, ""), vocab); }
  function isFinishedChain(h) { return CHAIN_DONE.test(h.title || ""); }

  // Older handoffs carry no run link; a chain handoff's title is "chain <state>: <goal>", cut short with "…".
  function handoffRunKey(h, runs) {
    runs = Array.isArray(runs) ? runs : [];
    if (h.run) { var linked = runs.filter(function (r) { return sameRunKey(h.run, runKey(r)); })[0]; return linked ? runKey(linked) : null; }
    var m = CHAIN_TITLE.exec(h.title || "");
    if (!m || !m[1].trim()) return null;
    var lead = m[1].trim(), slug = projectOf(h.store);
    var r = runs.filter(function (r) { return projectName(r.slug) === slug && plainGoal(r).indexOf(lead) === 0; })
      .sort(function (a, b) { return toMs(b.started) - toMs(a.started); })[0];
    return r ? runKey(r) : null;
  }

  root.EngramRuns = {
    toMs: toMs, runKey: runKey, sameRunKey: sameRunKey, slugOfKey: slugOfKey, projectName: projectName, splitRunKey: splitRunKey, generationFile: generationFile, generationIndex: generationIndex, projectOf: projectOf, plainTitle: plainTitle, plainGoal: plainGoal, runTitle: runTitle,
    handoffTitle: handoffTitle, isFinishedChain: isFinishedChain, handoffRunKey: handoffRunKey,
  };
})(typeof globalThis !== "undefined" ? globalThis : this);

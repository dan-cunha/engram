(function (root) {
  var ROLES = { Assignee: 1, Author: 1 };

  function slugify(s) {
    return String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  }

  function mrsOf(card) {
    return (card && (card.mrs || card.children)) || [];
  }

  function tidy(p) {
    if (!p || typeof p !== "object" || !ROLES[p.role] || typeof p.name !== "string" || !p.name) return null;
    var slug = typeof p.slug === "string" && p.slug ? p.slug.toLowerCase() : slugify(p.name);
    var username = typeof p.username === "string" && p.username ? p.username.toLowerCase() : null;
    return { role: p.role, name: p.name, slug: slug, username: username };
  }

  function peopleOf(card) {
    var out = [];
    function add(list) {
      (Array.isArray(list) ? list : []).forEach(function (p) { var t = tidy(p); if (t) out.push(t); });
    }
    add(card && card.people);
    mrsOf(card).forEach(function (mr) { add(mr && mr.people); });
    return out;
  }

  function ownersOf(card) {
    var authors = [];
    mrsOf(card).forEach(function (mr) {
      (Array.isArray(mr && mr.people) ? mr.people : []).forEach(function (p) {
        var t = tidy(p);
        if (t && t.role === "Author") authors.push(t);
      });
    });
    if (authors.length) return authors;
    return peopleOf({ people: card && card.people });
  }

  function norm(who) {
    return String(who || "").trim().toLowerCase();
  }

  function matches(card, who) {
    var w = norm(who);
    if (!w) return false;
    return peopleOf(card).some(function (p) { return p.slug === w || p.username === w || slugify(p.name) === w; });
  }

  function ownerUnknown(card) {
    return peopleOf(card).length === 0;
  }

  function collect(cards) {
    var seen = {};
    cards.forEach(function (card) {
      var here = {};
      peopleOf(card).forEach(function (p) {
        if (here[p.slug]) return;
        here[p.slug] = true;
        var e = seen[p.slug] || (seen[p.slug] = { slug: p.slug, name: p.name, usernames: [], count: 0 });
        e.count++;
        if (p.username && e.usernames.indexOf(p.username) < 0) e.usernames.push(p.username);
      });
    });
    return Object.keys(seen).map(function (k) { return seen[k]; })
      .sort(function (a, b) { return b.count - a.count || a.name.localeCompare(b.name); });
  }

  function resolveWho(hash, saved, people) {
    var linked = norm(new URLSearchParams(String(hash || "").replace(/^#/, "")).get("who"));
    var raw = linked || norm(saved);
    if (!raw) return { who: "", fromLink: false };
    var hit = (people || []).filter(function (p) { return p.slug === raw || slugify(p.name) === raw || (p.usernames || []).indexOf(raw) >= 0; })[0];
    return { who: hit ? hit.slug : raw, fromLink: Boolean(linked) };
  }

  root.EngramPeople = { slugify: slugify, peopleOf: peopleOf, ownersOf: ownersOf, matches: matches, ownerUnknown: ownerUnknown, collect: collect, resolveWho: resolveWho, norm: norm };
})(typeof globalThis !== "undefined" ? globalThis : this);

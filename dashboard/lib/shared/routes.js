(function (root) {
  // The dashboard's route allowlist per role; admin reaches every route, team only what is marked here.
  var row = function (team) { return Object.freeze({ admin: true, team: team }); };

  var ROUTE_MAP = Object.freeze({
    "GET /api/ping": row(true),
    "POST /api/ping": row(false),
    "GET /api/state": row(false),
    "GET /api/chain/runs": row("gated"),
    "POST /api/chain/new": row(false),
    "GET /api/chain/run/:slug/:run": row("gated"),
    "GET /api/chain/run/:slug/:run/gen/:n/events": row(false),
    "GET /api/chain/run/:slug/:run/gen/:n/feed": row(false),
    "GET /api/chain/run/:slug/:run/gen/:n/line": row(false),
    "GET /api/chain/run/:slug/:run/file": row(false),
    "GET /api/chain/run/:slug/:run/assets": row(false),
    "GET /api/chain/run/:slug/:run/asset": row(false),
    "POST /api/chain/run/:slug/:run/stop": row(false),
    "POST /api/chain/run/:slug/:run/clear": row(false),
    "POST /api/chain/run/:slug/:run/message": row(false),
    "POST /api/chain/run/:slug/:run/answer": row("gated"),
    "POST /api/chain/run/:slug/:run/resume": row(false),
    "GET /api/herd/sessions": row(false),
    "GET /api/herd/pending": row(false),
    "GET /api/herd/peek/:id": row(false),
    "POST /api/herd/answer": row(false),
    "POST /api/herd/send": row(false),
    "POST /api/herd/jump": row(false),
    "POST /api/ask": row("gated"),
    "GET /api/ask/:thread": row("gated"),
    "GET /api/health": row(false),
    "GET /api/findings": row(false),
    "GET /api/work": row("gated"),
    "POST /api/work/dismissed": row(false),
    "POST /api/work/action": row("gated"),
    "GET /api/stash/:name": row(false),
    "POST /api/stash/:name/pop": row(false),
    "POST /api/stash/:name/title": row(false),
  });

  var TEAM_READY = Object.freeze(["GET /api/chain/runs", "GET /api/chain/run/:slug/:run", "GET /api/work", "POST /api/chain/run/:slug/:run/answer", "POST /api/work/action", "POST /api/ask", "GET /api/ask/:thread"]);

  var PATTERNS = Object.keys(ROUTE_MAP).map(function (key) {
    var parts = key.split(" ");
    return { key: key, method: parts[0], segs: parts[1].split("/").filter(Boolean) };
  });

  function routeKey(method, pathname) {
    var segs = pathname.split("/").filter(Boolean);
    var hit = PATTERNS.find(function (p) {
      return p.method === method && p.segs.length === segs.length
        && p.segs.every(function (s, i) { return s.charAt(0) === ":" || s === segs[i]; });
    });
    return hit ? hit.key : null;
  }

  function teamReachable(method, pathname) {
    var key = routeKey(method, pathname);
    if (!key) return false;
    var team = ROUTE_MAP[key].team;
    return team === true || (team === "gated" && TEAM_READY.indexOf(key) >= 0);
  }

  root.EngramRoutes = Object.freeze({ ROUTE_MAP: ROUTE_MAP, TEAM_READY: TEAM_READY, routeKey: routeKey, teamReachable: teamReachable });
})(typeof globalThis !== "undefined" ? globalThis : this);

// The page and the server gate team access through one route table. Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { ROUTE_MAP, TEAM_READY, routeKey, teamReachable } from "../lib/route-map.mjs";
import { renderApp } from "../lib/webapp.mjs";

const LIB = resolve(dirname(fileURLToPath(import.meta.url)), "..", "lib");

const teamReadable = (path, method) => method === "GET" && /^\/api\/(work|chain\/runs(\?all=1)?|chain\/run\/[^\/?]+\/[^\/?]+|ask\/[^\/?]+)$/.test(path);
const teamWritable = (path, method) => method === "POST" && /^\/api\/(work\/action|ask|chain\/run\/[^\/?]+\/[^\/?]+\/answer)$/.test(path);
const oldPageGate = (method, path) => teamReadable(path, method) || teamWritable(path, method);
const pageGate = (method, path) => teamReachable(method, path.split("?")[0]);

const PAIRS = [
  ["GET", "/api/work"],
  ["GET", "/api/chain/runs"],
  ["GET", "/api/chain/runs?all=1"],
  ["GET", "/api/chain/run/app/20261104-140000"],
  ["GET", "/api/ask/thread-1"],
  ["POST", "/api/work/action"],
  ["POST", "/api/ask"],
  ["POST", "/api/chain/run/app/20261104-140000/answer"],
  ["GET", "/api/state"],
  ["GET", "/api/health"],
  ["GET", "/api/findings"],
  ["GET", "/api/herd/sessions"],
  ["GET", "/api/chain/run/app/20261104-140000/file"],
  ["GET", "/api/chain/run/app/20261104-140000/gen/1/events"],
  ["POST", "/api/chain/new"],
  ["POST", "/api/chain/run/app/20261104-140000/stop"],
  ["POST", "/api/work/dismissed"],
  ["POST", "/api/ping"],
  ["GET", "/api/nope"],
  ["POST", "/api/chain/runs"],
  ["GET", "/api/work/action"],
];

for (const [method, path] of PAIRS) {
  test(`page gate: ${method} ${path} agrees with the frozen regex pair`, () => {
    assert.equal(pageGate(method, path), oldPageGate(method, path));
  });
}

const DELIBERATE_DIFFERENCES = [
  ["GET", "/api/ping", false, true],
  ["GET", "/api/work?x=1", false, true],
  ["GET", "/api/chain/run/a/b?y=1", false, true],
  ["POST", "/api/ask?z=1", false, true],
];

for (const [method, path, was, now] of DELIBERATE_DIFFERENCES) {
  test(`page gate: ${method} ${path} differs from the old regexes on purpose (ping row, query stripping)`, () => {
    assert.equal(oldPageGate(method, path), was);
    assert.equal(pageGate(method, path), now);
  });
}

test("ping is a row for both methods and POST stays closed to the team", () => {
  assert.deepEqual(ROUTE_MAP["POST /api/ping"], { admin: true, team: false });
  assert.equal(teamReachable("POST", "/api/ping"), false);
});

test("route-map shim re-exports the shared table", () => {
  const shared = globalThis.EngramRoutes;
  assert.ok(Object.isFrozen(shared));
  assert.equal(ROUTE_MAP, shared.ROUTE_MAP);
  assert.equal(TEAM_READY, shared.TEAM_READY);
  assert.equal(routeKey, shared.routeKey);
  assert.equal(teamReachable, shared.teamReachable);
});

test("rendered page inlines the routes script before the app script and it evaluates to the same table", () => {
  const html = renderApp({ role: "team" }).html;
  const source = readFileSync(join(LIB, "shared", "routes.js"), "utf8");
  assert.ok(html.indexOf("EngramRoutes = ") > 0 && html.indexOf("EngramRoutes = ") < html.indexOf("engram dashboard SPA"));
  const window = {};
  vm.runInNewContext(source, { globalThis: window });
  assert.deepEqual(Object.keys(window.EngramRoutes.ROUTE_MAP), Object.keys(ROUTE_MAP));
  assert.equal(window.EngramRoutes.teamReachable("GET", "/api/work"), true);
});

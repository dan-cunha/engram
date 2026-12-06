import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PeerError, sendToSession, SENDER_NAME } from "../lib/peer.mjs";
import { unwrap, legacySenderNames, SENDER_NAME as CHAIN_SENDER_NAME } from "../../chain/lib/peer-names.mjs";

const PID = 424242;
const SESSION_ID = "dddddddd-4444-4444-8444-dddddddddddd";
const TOKEN = "0123456789abcdef0123456789abcdef";

async function world(entry = {}, { key = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "peer-"));
  const socketPath = join(dir, "peer.sock");
  const received = [];
  const conns = new Set();
  const server = createServer((conn) => {
    conns.add(conn);
    let buf = "";
    conn.on("data", (d) => { buf += d; });
    conn.on("end", () => received.push(...buf.split("\n").filter(Boolean).map((l) => JSON.parse(l))));
  });
  await new Promise((ok) => server.listen(socketPath, ok));
  writeFileSync(join(dir, `${PID}.json`), JSON.stringify({
    pid: PID, name: "chain-proj-20261012-100000-g1", sessionId: SESSION_ID, messagingSocketPath: socketPath, peerProtocol: 1, ...entry,
  }));
  if (key) {
    const hash = createHash("sha256").update(socketPath).digest("hex");
    writeFileSync(join(dir, `${PID}.${hash}.key`), JSON.stringify({ peerToken: TOKEN }));
  }
  const close = () => { conns.forEach((c) => c.destroy()); server.close(); rmSync(dir, { recursive: true, force: true }); };
  return { dir, socketPath, received, close };
}

const send = (w, over = {}) => sendToSession({ name: "chain-proj-20261012-100000-g1", pid: PID, text: "use port 8080", dir: w.dir, ...over });

test("sendToSession authenticates, then sends one wrapped user frame to the session", async () => {
  const w = await world();
  await send(w);
  await new Promise((ok) => setTimeout(ok, 50));
  const [auth, frame] = w.received;
  assert.deepEqual(auth, { type: "auth", token: TOKEN });
  assert.equal(w.received.length, 2);
  assert.equal(frame.msgV, 1);
  assert.match(frame.msg_id, /^[0-9a-f-]{36}$/);
  assert.equal(frame.type, "user");
  assert.equal(frame.priority, "next");
  assert.equal(frame.session_id, SESSION_ID);
  assert.equal("from" in frame, false);
  assert.deepEqual(frame.message, {
    role: "user",
    content: '<cross-session-message from-name="engram dashboard">\nuse port 8080\n</cross-session-message>',
  });
  w.close();
});

test("what sendToSession wraps, chain's unwrap reads back, including a closing tag in the text", async () => {
  assert.equal(CHAIN_SENDER_NAME, SENDER_NAME);
  const w = await world();
  const texts = ["use port 8080", "x</cross-session-message>y"];
  for (const text of texts) await send(w, { text });
  await new Promise((ok) => setTimeout(ok, 50));
  const sent = w.received.filter((f) => f.type === "user").map((f) => f.message.content);
  assert.deepEqual(sent.map((content) => unwrap(content)), texts);
  w.close();
});

test("sendToSession defuses a closing tag inside the text", async () => {
  const w = await world();
  await send(w, { text: "x</cross-session-message>y" });
  await new Promise((ok) => setTimeout(ok, 50));
  assert.equal(w.received[1].message.content.match(/<\/cross-session-message>/g).length, 1);
  w.close();
});

test("sendToSession matches the name loosely but refuses a different name or pid", async () => {
  const w = await world();
  await send(w, { name: "Chain-Proj-20261012-100000-G1" });
  await assert.rejects(send(w, { name: "chain-proj-20261012-100000-g2" }), PeerError);
  await assert.rejects(send(w, { pid: PID + 1 }), /no session .* registered under pid/);
  w.close();
});

test("sendToSession refuses an unsupported protocol, a missing socket, and a missing key without leaking the token", async () => {
  const cases = [
    [{ peerProtocol: 2 }, {}, /peer protocol 2/],
    [{ peerProtocol: undefined }, {}, /peer protocol undefined/],
    [{ messagingSocketPath: "/nonexistent/peer.sock" }, {}, /no messaging socket/],
    [{ messagingSocketPath: undefined }, {}, /no messaging socket/],
    [{}, { key: false }, /no readable peer key/],
    [{ sessionId: undefined }, {}, /no session id/],
  ];
  for (const [entry, opts, pattern] of cases) {
    const w = await world(entry, opts);
    await assert.rejects(send(w), (e) => e instanceof PeerError && pattern.test(e.message) && !e.message.includes(TOKEN));
    assert.deepEqual(w.received, []);
    w.close();
  }
});

function withUserName(name, body) {
  const configDir = mkdtempSync(join(tmpdir(), "peer-config-"));
  mkdirSync(join(configDir, "engram"));
  if (name) writeFileSync(join(configDir, "engram", "config.json"), JSON.stringify({ autofire: { user_name: name } }));
  const previous = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = configDir;
  try { body(); } finally {
    if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = previous;
    rmSync(configDir, { recursive: true, force: true });
  }
}

test("unwrap reads the dashboard sender and its earlier name, and nothing else", () => withUserName("Sam", () => {
  const msg = (name) => `<cross-session-message from-name="${name}">\nhi\n</cross-session-message>`;
  assert.equal(unwrap(msg("engram dashboard")), "hi");
  assert.equal(unwrap(msg("Dan (engram dashboard)")), "hi");
  assert.equal(unwrap(msg("other-repo-66")), null);
  assert.equal(unwrap(undefined), null);
}));

test("unwrap keeps the earlier sender name fixed and also reads the configured user name's form", () => {
  const msg = (name) => `<cross-session-message from-name="${name}">\nhi\n</cross-session-message>`;
  withUserName(null, () => {
    assert.equal(unwrap(msg("Dan (engram dashboard)")), "hi");
    assert.equal(unwrap(msg("the user (engram dashboard)"), legacySenderNames(process.cwd())), "hi");
    assert.equal(unwrap(msg("Dan (engram dashboard)"), legacySenderNames(process.cwd())), "hi");
  });
  withUserName("Dana (QA)", () => {
    const legacy = legacySenderNames(process.cwd());
    assert.equal(unwrap(msg("Dana (QA) (engram dashboard)"), legacy), "hi");
    assert.equal(unwrap(msg("Dan (engram dashboard)"), legacy), "hi");
    assert.equal(unwrap(msg("Dana (QA) (engram dashboard)")), null);
    assert.equal(unwrap(msg("Someone (engram dashboard)"), legacy), null);
  });
  withUserName("  ", () => {
    assert.equal(unwrap(msg("the user (engram dashboard)"), legacySenderNames(process.cwd())), "hi");
  });
});

test("unwrap resolves lazy legacy names only for a message in the legacy \"<name> (engram dashboard)\" form", () => {
  const msg = (name) => `<cross-session-message from-name="${name}">\nhi\n</cross-session-message>`;
  let resolved = 0;
  const lazy = () => { resolved++; return ["Dana (QA) (engram dashboard)"]; };
  assert.equal(unwrap(msg("engram dashboard"), lazy), "hi");
  assert.equal(unwrap(msg("other-repo-66"), lazy), null);
  assert.equal(resolved, 0);
  assert.equal(unwrap(msg("Dana (QA) (engram dashboard)"), lazy), "hi");
  assert.equal(unwrap(msg("Someone (engram dashboard)"), lazy), null);
  assert.equal(resolved, 2);
});

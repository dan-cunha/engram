// Speaks Claude Code's undocumented cross-session peer socket (peerProtocol 1, verified on 2.1.299); a Claude Code update can break it silently.
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import { connect } from "node:net";
import { join, resolve } from "node:path";
import { configDir } from "./app-paths-config.mjs";

const PEER_PROTOCOL = 1;
const TAG = "cross-session-message";
const SOCKET_TIMEOUT_MS = 5000;
const FLUSH_MS = 150;

export const SENDER_NAME = "engram dashboard";

export class PeerError extends Error {}

export const sessionsDir = () => join(configDir(), "sessions");

const normalizeName = (s) => String(s).normalize("NFKC").trim().toLowerCase().replace(/\s+/g, "-");

function readJson(file) {
  try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; }
}

function readPeerToken(dir, pid, socketPath) {
  const hash = createHash("sha256").update(resolve(socketPath)).digest("hex");
  const token = readJson(join(dir, `${pid}.${hash}.key`))?.peerToken;
  return typeof token === "string" && token ? token : null;
}

function wrap(text) {
  return `<${TAG} from-name="${SENDER_NAME}">\n${text.replaceAll(`</${TAG}`, `<\\/${TAG}`)}\n</${TAG}>`;
}

function writeFrames(socketPath, frames) {
  return new Promise((ok, fail) => {
    const sock = connect({ path: socketPath });
    sock.setTimeout(SOCKET_TIMEOUT_MS, () => { sock.destroy(); fail(new PeerError("timed out writing to the generation's messaging socket")); });
    sock.on("error", (e) => fail(new PeerError(`could not reach the generation's messaging socket (${e.code || e.message})`)));
    sock.on("connect", () => {
      sock.write(frames.map((f) => JSON.stringify(f) + "\n").join(""));
      setTimeout(() => sock.end(), FLUSH_MS);
    });
    sock.on("close", (hadError) => { if (!hadError) ok(); });
  });
}

export async function sendToSession({ name, pid, text, dir = sessionsDir() }) {
  const entry = readJson(join(dir, `${pid}.json`));
  if (!entry || normalizeName(entry.name ?? "") !== normalizeName(name)) {
    throw new PeerError(`no session "${name}" is registered under pid ${pid}`);
  }
  if (entry.peerProtocol !== PEER_PROTOCOL) {
    throw new PeerError(`session "${name}" speaks peer protocol ${entry.peerProtocol}, this client speaks ${PEER_PROTOCOL}`);
  }
  if (!entry.sessionId) throw new PeerError(`session "${name}" has no session id`);
  if (!entry.messagingSocketPath || !existsSync(entry.messagingSocketPath)) {
    throw new PeerError(`session "${name}" has no messaging socket`);
  }
  const token = readPeerToken(dir, pid, entry.messagingSocketPath);
  if (!token) throw new PeerError(`session "${name}" has no readable peer key`);

  await writeFrames(entry.messagingSocketPath, [
    { type: "auth", token },
    {
      msgV: 1,
      msg_id: randomUUID(),
      type: "user",
      message: { role: "user", content: wrap(text) },
      priority: "next",
      session_id: entry.sessionId,
    },
  ]);
}

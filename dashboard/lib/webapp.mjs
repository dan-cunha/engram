// The SPA as one self-contained document — CSS/JS inlined, no external asset, no bundler.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { homedir, hostname } from "node:os";
import { APP_LIB_DIR } from "./app-root.mjs";
import { pageCsp } from "./team-listener.mjs";
import "./shared/vocabulary.js";

const asset = (f) => readFileSync(join(APP_LIB_DIR, "webapp", f), "utf8");
const sharedScript = (f) => readFileSync(join(APP_LIB_DIR, "shared", f), "utf8");

// Concatenation order is execution order: the fragments share one closure and top-level var initializers run in this order.
export const APP_FILES = [
  "app/core.js",
  "app/health.js",
  "app/chain.js",
  "app/team.js",
  "app/sessions.js",
  "app/work.js",
  "app/findings.js",
  "app/events.js",
];

const APP_HEAD = "// engram dashboard SPA. Served inlined by lib/webapp.mjs; talks to lib/server.mjs.\n(function () {\n";

export const appSource = () => APP_HEAD + APP_FILES.map(asset).join("") + "})();\n";

const ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#7c3aed"/><path d="M9 22 16 10l7 12" fill="none" stroke="#fff" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/><g fill="#fff"><circle cx="9" cy="22" r="3.5"/><circle cx="16" cy="10" r="3.5"/><circle cx="23" cy="22" r="3.5"/></g></svg>`;

export function machineName() {
  try {
    const m = readFileSync(join(homedir(), ".machine-context"), "utf8").match(/^DOTFILES_HOST=(.+)$/m);
    if (m) return m[1].trim();
  } catch {}
  return hostname().replace(/\.local$/, "");
}

const esc = (s) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

const sha256 = (body) => `'sha256-${createHash("sha256").update(body).digest("base64")}'`;

export function renderApp({ findings = false, role = "admin", ask = false } = {}) {
  const boot = JSON.stringify({ icon: ICON, findings, role, ask: ask === true });
  const styles = [asset("app.css")];
  const scripts = [`window.__ENGRAM__ = ${boot};`, ...["people.js", "vocabulary.js", "runs.js", "board.js", "herd.js", "routes.js"].map(sharedScript), appSource()];
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${role === "team" ? `engram · ${esc(globalThis.EngramVocabulary.DEFAULT.teamTitle)}` : `engram · ${esc(machineName())}`}</title>
<link rel="icon" href="data:image/svg+xml,${encodeURIComponent(ICON)}">
${styles.map((css) => `<style>${css}</style>`).join("\n")}
</head><body>
<div id="app"></div>
${scripts.map((js) => `<script>${js}</script>`).join("\n")}
</body></html>
`;
  return { html, csp: pageCsp(scripts.map(sha256), styles.map(sha256)) };
}

// Text scrubber for the team views: every string that leaves them passes through scrub().
const REDACTED = "[redacted]";

const PEM = /-----BEGIN [A-Z0-9 ]*(?:KEY|CERTIFICATE)-----[\s\S]*?(?:-----END [A-Z0-9 ]*(?:KEY|CERTIFICATE)-----|$)/g;

const TOKENS = [
  /\bgl(?:pat|dt|ptt|rt|cbt|ft|soat|agent|imt|oas|wt)-[A-Za-z0-9_-]{10,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bxox[abprso]-[A-Za-z0-9-]{10,}/g,
  /\bxapp-[A-Za-z0-9-]{10,}/g,
  /https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/]+/g,
  /\b(?:AKIA|ASIA|AGPA|AIDA|AROA|ANPA|ANVA|AIPA)[A-Z0-9]{16}\b/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  /\bsk-[A-Za-z0-9_-]{20,}/g,
  /\bnpm_[A-Za-z0-9]{30,}/g,
];

const AUTH_HEADER = /\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{8,}/g;
const SECRET_KEY = "(?:password|passwd|pwd|passphrase|token|secret|api[_-]?key|apikey|access[_-]?key|private[_-]?key|client[_-]?secret|credential)s?";
const ASSIGNMENT = new RegExp(`\\b([A-Za-z0-9_.-]*${SECRET_KEY}[A-Za-z0-9_.-]*)(\\s*=\\s*)(?:"[^"]*"|'[^']*'|[^\\s"',;&)]+)`, "gi");
const QUOTED_PAIR = new RegExp(`(["'][A-Za-z0-9_.-]*${SECRET_KEY}[A-Za-z0-9_.-]*["']\\s*:\\s*)(["'])[^"']*\\2`, "gi");
const YAML_PAIR = new RegExp(`^(\\s*[A-Za-z0-9_.-]*${SECRET_KEY}[A-Za-z0-9_.-]*\\s*:\\s*)(?!\\[redacted\\])\\S.*$`, "gim");
const URL_USERINFO = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const RUN_DIR = /(?:~|\/(?:Users|home)\/[A-Za-z0-9._-]+)\/\.claude\/chain\/[\w.-]+\/[\w.-]+/g;
const TRANSCRIPT_PATH = /(?:~|\/(?:Users|home)\/[A-Za-z0-9._-]+)\/\.claude\/projects\/\S+/g;
const TMP_PATH = /(?<![\w.~:/-])\/(?:private\/)?(?:tmp|var\/folders)\/\S+/g;
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const HOME_PATH = /\/(?:Users|home)\/[A-Za-z0-9._-]+(?=\/|\b)/g;

export function scrub(text) {
  if (typeof text !== "string" || !text) return text;
  let out = text.replace(PEM, `[redacted key]`);
  for (const re of TOKENS) out = out.replace(re, REDACTED);
  out = out.replace(URL_USERINFO, `$1${REDACTED}@`);
  out = out.replace(AUTH_HEADER, `$1 ${REDACTED}`);
  out = out.replace(QUOTED_PAIR, `$1$2${REDACTED}$2`);
  out = out.replace(ASSIGNMENT, `$1$2${REDACTED}`);
  out = out.replace(YAML_PAIR, `$1${REDACTED}`);
  out = out.replace(EMAIL, "[email]");
  out = out.replace(RUN_DIR, "[run dir]").replace(TRANSCRIPT_PATH, "[session log]").replace(TMP_PATH, "[tmp path]");
  out = out.replace(UUID, "[id]").replace(/\.jsonl\b/g, ".log");
  out = out.replace(HOME_PATH, "~");
  return out;
}

export function scrubTree(value) {
  if (typeof value === "string") return scrub(value);
  if (Array.isArray(value)) return value.map(scrubTree);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrubTree(v)]));
  return value;
}

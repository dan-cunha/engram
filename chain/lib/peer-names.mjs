import { configSection } from "./paths.mjs";
import { DEFAULT_USER_NAME } from "./autofire-vocabulary.mjs";

export const TAG = "cross-session-message";
export const SENDER_NAME = "engram dashboard";
// Earlier sender name, still present in generation logs written before the rename.
const LEGACY_SENDER_NAME = `${DEFAULT_USER_NAME} (engram dashboard)`;
const autofireUserName = configSection({ key: "autofire", defaults: { user_name: DEFAULT_USER_NAME } });
const userNameOf = ({ user_name }) => (typeof user_name === "string" && user_name.trim() ? user_name.trim() : DEFAULT_USER_NAME);
const legacyNamesFor = (answer) => [...new Set([LEGACY_SENDER_NAME, `${userNameOf(answer)} (engram dashboard)`])];

export function legacySenderNames(cwd) {
  try { return legacyNamesFor(autofireUserName(cwd)); } catch { return [LEGACY_SENDER_NAME]; }
}

const MESSAGE_OPEN = `<${TAG} from-name="`;

const headOf = (content, names) => names.map((name) => `<${TAG} from-name="${name}">\n`).find((h) => content.startsWith(h));

const LEGACY_FORM = new RegExp(`^${MESSAGE_OPEN}[^\n]* \\(engram dashboard\\)">\n`);

// legacyNames may be a function: resolving the configured name reads config files, so only a message in the legacy "<name> (engram dashboard)" form pays it.
export function unwrap(content, legacyNames = [LEGACY_SENDER_NAME]) {
  if (typeof content !== "string" || !content.startsWith(MESSAGE_OPEN)) return null;
  const head = headOf(content, [SENDER_NAME]) ?? (LEGACY_FORM.test(content) ? headOf(content, typeof legacyNames === "function" ? legacyNames() : legacyNames) : undefined);
  const tail = `\n</${TAG}>`;
  if (!head || !content.endsWith(tail) || content.length < head.length + tail.length) return null;
  return content.slice(head.length, content.length - tail.length).replaceAll(`<\\/${TAG}`, `</${TAG}`);
}

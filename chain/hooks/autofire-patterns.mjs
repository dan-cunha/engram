// The regex structure behind the auto-fire hooks. Word lists and the user's name come from the autofire config and are escaped, so a configured value is always matched literally.
import { AUTOFIRE_DEFAULTS, cleanText } from "../lib/autotorch.mjs";

const LIST_KEYS = Object.keys(AUTOFIRE_DEFAULTS).filter((key) => Array.isArray(AUTOFIRE_DEFAULTS[key]));
const BUILT_IN_LISTS = new Set(LIST_KEYS.map((key) => AUTOFIRE_DEFAULTS[key]));

const cleanList = (value) => Array.isArray(value) && value.every((w) => typeof w === "string") ? value.map((w) => w.trim()).filter(Boolean) : null;
const sameWords = (a, b) => a.length === b.length && a.every((w, i) => w === b[i]);

const withBuiltIns = (builtIn, list) => {
  const seen = new Set(builtIn.map((word) => word.toLowerCase()));
  const added = list.filter((word) => !seen.has(word.toLowerCase()) && seen.add(word.toLowerCase()));
  return added.length ? [...builtIn, ...added] : builtIn;
};

export function policyOf(cfg) {
  const policy = { ...AUTOFIRE_DEFAULTS, ...cfg };
  for (const key of LIST_KEYS) {
    const list = cleanList(cfg?.[key]);
    if (key === "arm_phrases") policy[key] = list ? withBuiltIns(AUTOFIRE_DEFAULTS[key], list) : AUTOFIRE_DEFAULTS[key];
    else policy[key] = list && !sameWords(list, AUTOFIRE_DEFAULTS[key]) ? list : AUTOFIRE_DEFAULTS[key];
  }
  for (const key of ["user_name", "user_subject_pronoun", "user_possessive_pronoun"]) policy[key] = cleanText(cfg?.[key], AUTOFIRE_DEFAULTS[key]);
  return policy;
}

export const escapeRegExp = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const literalWithFlexibleSpaces = (text) => escapeRegExp(text).replace(/\s+/g, "\\s+");

// The built-in lists keep the single literal space they always matched; a configured list tolerates any whitespace run.
export function anyOf(words) {
  const literals = words.map(BUILT_IN_LISTS.has(words) ? escapeRegExp : literalWithFlexibleSpaces);
  return literals.length ? `(?:${literals.join("|")})` : "(?!)";
}

const CHECK_VERB = "(?:check|verify|test|confirm|try)";

export const asksToCheckPattern = (name) => new RegExp(
  `^(?:(?:then|and|now)\\s+)?(?:${literalWithFlexibleSpaces(name)}|you)(?:\\s*,|\\s+to\\b|\\s+(?:should|can|could|will|must|needs?\\s+to))?\\s+(?:please\\s+)?${CHECK_VERB}\\b` +
  `|\\b(?:can|could|would|will)\\s+(?:you|${literalWithFlexibleSpaces(name)})\\s+(?:please\\s+)?${CHECK_VERB}\\b` +
  `|\\b(?:please|pls)\\s+${CHECK_VERB}\\b` +
  "|\\blet me know (?:if|whether|how)\\b",
  "i",
);

export const changeRequestMentionPattern = (policy) => new RegExp(`(?<!\\w)${anyOf(policy.park_change_requests)}(?!\\w)`, "gi");

export function outwardActPattern(policy) {
  const externalTarget = `(?:${anyOf(policy.park_external_targets)}|the\\s+${anyOf(policy.park_external_target_nouns)}|${anyOf(policy.park_change_requests)})`;
  const remoteNoun = anyOf(policy.park_remote_nouns);
  const destroyVerbs = anyOf(policy.park_destroy_verbs);
  const publishVerbs = anyOf(policy.park_publish_verbs);
  const localPublishObject = anyOf(policy.park_publish_local_objects);
  return new RegExp(
    `(?<!\\w)${anyOf(policy.park_verbs)}(?!\\w)|\\bforce[- ]push` +
    "|\\b(?:gh\\s+pr|glab\\s+mr)\\b" +
    "|\\bmerg(?:e|es|ing)\\b[^.;\\n]*?\\b(?:on|at|via|in|to)\\s+(?:the\\s+)?(?:remote|origin|upstream|github|gitlab)\\b" +
    `|(?<!\\w)${anyOf(policy.park_release_verbs)}(?!\\w)(?!\\s+(?:builds?|candidates?|notes?|branch(?:es)?|scripts?|config\\w*|artifacts?|mode|tests?|changelog|checklist|workflow)\\b)` +
    `|(?<![\\w-])${publishVerbs}(?![\\w-])(?!(?:\\s+[\\w@/.-]+){0,3}?\\s+${localPublishObject}(?![\\w-]))` +
    `|\\bsend(?:s|ing)?\\s+(?:\\S+\\s+){0,3}?${anyOf(policy.park_send_objects)}(?!\\w)` +
    `|\\bpost(?:s|ing)?\\s+(?:\\S+\\s+){0,3}?${anyOf(policy.park_post_objects)}(?!\\w)` +
    `|(?<!\\w)${anyOf(policy.park_send_verbs)}\\w*(?!\\w)[^.;\\n]*?\\b(?:to|on|in|at|via|for|with)\\s+(?:(?:the|a|an|this|that|our|their)\\s+)?(?:\\w+\\s+)?${externalTarget}(?!\\w)` +
    `|(?<!\\w)(?:${destroyVerbs}|tear\\s*down)\\w*(?!\\w)[^.;\\n]*?(?<!\\w)${remoteNoun}(?!\\w)` +
    `|(?<!\\w)${destroyVerbs}\\w*(?!\\w)[^.;\\n]*?(?:\\s~(?:/|\\s|$)|~/|\\$HOME|\\s/[\\w.~-]|\\s\\.\\./|outside (?:the\\s+)?(?:repo|worktree))`,
    "i",
  );
}

const CLAUSE = /[^\n.,;:!?—–]*[.,;:!?—–]?/g;
const QUESTION_OPENING = /^\s*(?:(?:and|but|so|please)\s+)*(?:what(?:['’]s)?|why|how|does|did|is|are|was|can|could|should|would|when|where|which|who|do\s+(?:you|i|we|they|it))\b/i;
const NEGATION = /(?<![\w'’])(?:don['’]?t|do\s+not|doesn['’]?t|does\s+not|didn['’]?t|isn['’]?t|not|no|never|without|stop|cancel|skip|avoid|ignore)(?!\w)/i;

const CLAUSE_PUNCTUATION = /[.,;:!?—–]/g;

function clausesOf(text, phrase) {
  const phraseKeptWhole = text.replace(phrase, (found) => found.replace(CLAUSE_PUNCTUATION, "\u0001"));
  return [...phraseKeptWhole.matchAll(CLAUSE)].map((clause) => text.slice(clause.index, clause.index + clause[0].length));
}

function armsInClause(clause, phrase) {
  if (clause.trimEnd().endsWith("?")) return false;
  if (QUESTION_OPENING.test(clause)) return false;
  for (const found of clause.matchAll(phrase)) {
    if (!NEGATION.test(clause.slice(0, found.index))) return true;
  }
  return false;
}

export function armPatterns(policy) {
  const alternatives = policy.arm_phrases.map((word) => AUTOFIRE_DEFAULTS.arm_phrases.includes(word) ? escapeRegExp(word) : literalWithFlexibleSpaces(word));
  const phrase = alternatives.length ? `(?:${alternatives.join("|")})` : "(?!)";
  const phraseInClause = new RegExp(`(?<!\\w)${phrase}(?!\\w)`, "gi");
  return {
    arm: { test: (text) => clausesOf(text, phraseInClause).some((clause) => armsInClause(clause, phraseInClause)) },
    off: new RegExp(
      `(?<!\\w)(?:(?:turn\\s+)?(?:off|disable|stop)\\s+${phrase}(?!\\w)|turn\\s+${phrase}\\s+off\\b|${phrase}[\\s:-]*(?:off|disable[ds]?)\\b|${phrase}[\\s:-]*stop\\s*[.!]*\\s*$)`,
      "i",
    ),
  };
}

// The regex structure behind the auto-fire hooks, including the arm test: a bare command line or a standing-go phrase stated anywhere. Word lists and the user's name come from the autofire config and are escaped, so a configured value is always matched literally.
import { AUTOFIRE_DEFAULTS, cleanText } from "../lib/autotorch.mjs";
import { DEFAULT_STANDING_GO_PHRASES } from "../lib/autofire-vocabulary.mjs";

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

const STANDING_GO_APOSTROPHE = "['\u2019]?";

const standingGoPattern = new RegExp(
  `(?<!\\w)(?:${DEFAULT_STANDING_GO_PHRASES.map((phrase) => literalWithFlexibleSpaces(phrase).replace(/'/g, STANDING_GO_APOSTROPHE)).join("|")})(?!\\w)`,
  "gi",
);

const NEGATOR = /(?<!\w)(?:don['\u2019]?t|do\s+not|never|not)(?!\w)/i;
const SENTENCE = /[\s\S]*?(?:[.!?]+(?=\s|$)|\n[ \t]*\n|$)/g;
const QUOTED = [/```[\s\S]*?(?:```|$)/g, /`[^`]*`/g, /^[ \t]*>.*$/gm, /"[^"]*"/g, /\u201C[^\u201D]*\u201D/g];

const withoutQuotedText = (text) => QUOTED.reduce((kept, quoted) => kept.replace(quoted, "_"), text);

function hasStatedStandingGo(text) {
  const stated = withoutQuotedText(text);
  if (stated.trimEnd().endsWith("?")) return false;
  return [...stated.matchAll(SENTENCE)].some(([sentence]) =>
    !sentence.trimEnd().endsWith("?") &&
    [...sentence.matchAll(standingGoPattern)].some((match) => !NEGATOR.test(sentence.slice(0, match.index))),
  );
}

export function armPatterns(policy) {
  const alternatives = policy.arm_phrases.map((word) => AUTOFIRE_DEFAULTS.arm_phrases.includes(word) ? escapeRegExp(word) : literalWithFlexibleSpaces(word));
  const phrase = alternatives.length ? `(?:${alternatives.join("|")})` : "(?!)";
  const commandLine = new RegExp(
    `^(?:(?:turn\\s+on|enable|go|ok|okay|yes|please)\\s+)?${phrase}(?:\\s+(?:on|now|please|go))?[.!]*(?:\\s*,\\s*(?:go|proceed|continue|do\\s+it)[.!]*)?$`,
    "i",
  );
  return {
    arm: {
      test: (text) => {
        if (hasStatedStandingGo(text)) return true;
        const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
        if (!lines.length) return false;
        const [first, last] = [lines[0], lines[lines.length - 1]];
        if (first.endsWith("?") || last.endsWith("?")) return false;
        return commandLine.test(first) || commandLine.test(last);
      },
    },
    off: new RegExp(
      `(?<!\\w)(?:(?:turn\\s+)?(?:off|disable|stop)\\s+${phrase}(?!\\w)|turn\\s+${phrase}\\s+off\\b|${phrase}[\\s:-]*(?:off|disable[ds]?)\\b|${phrase}[\\s:-]*stop\\s*[.!]*\\s*$)`,
      "i",
    ),
  };
}

import { inPaneWaitingActsText } from "./wait-list.mjs";

export const DEFAULT_USER_NAME = "the user";

export const DEFAULT_ARM_PHRASES = ["auto torch", "auto-torch", "autotorch", "auto next", "auto-next", "autonext"];

export const DEFAULT_STANDING_GO_PHRASES = [
  "continue until you need me",
  "keep going until you need me",
  "don't stop unless you need me",
  "don't stop for me",
  "don't wait for me",
  "do not stop unless you need me",
  "do not stop for me",
  "do not wait for me",
  "until you need me for something",
];

export const PARK_POLICY_NAME = "auto-fire park policy";

export const parkPolicyText = (policy) =>
  "Judge the `Next:` line the hook gives you. " +
  inPaneWaitingActsText(policy) +
  `Park that Next. Finish every other in-scope step that is unblocked and does not need ${policy.user_name}, skipping steps that depend on that Next. ` +
  "Then make your last line the parked step as a plain `Next:` line, even if you parked other steps earlier, and list those other parked steps above it, one per line. " +
  "If nothing else is unblocked, reply with only that same step as a plain `Next:` line, word for word; never end the turn with no output. " +
  "Local work is not a reason to park: local merges and fast-forwards, deletes inside the repo, release builds, and deleting merged branches locally or on origin.";

export const armedContext = (policy) =>
  "Next auto-fire is armed in this pane. When your final message ends in a `Next:` line, the Stop hook may block the stop and ask you to run it: " +
  `run it then without waiting for ${policy.user_name}'s go, inline for a plain \`Next:\` and through \`torch:torch\` for a \`Next 🔦\` line. ` +
  `The ${PARK_POLICY_NAME} below applies to every such request; the hook repeats only a pointer to it. ${parkPolicyText(policy)} ` +
  `The arm carries across its own handoffs and is disarmed only when ${policy.user_name} says "auto torch off" or a fresh session starts; a parked, finished or capped stretch only pauses it, and only a human turn resumes it.`;

export const firePolicyText = (policy) =>
  `The ${PARK_POLICY_NAME} applies to every Next auto-fire request in this session; later requests only point to it. ` +
  `Run a Next that does not need ${policy.user_name} without waiting for ${policy.user_name}'s go. ${parkPolicyText(policy)}`;

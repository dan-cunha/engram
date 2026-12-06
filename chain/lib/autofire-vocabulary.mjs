import { inPaneWaitingActsText } from "./wait-list.mjs";

export const DEFAULT_USER_NAME = "the user";

export const DEFAULT_ARM_PHRASES = ["auto torch", "auto-torch", "autotorch", "auto next", "auto-next", "autonext"];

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
  `The arm carries across its own handoffs and ends with the run or when ${policy.user_name} says "auto torch off".`;

export const firePolicyText = (policy) =>
  `The ${PARK_POLICY_NAME} applies to every Next auto-fire request in this session; later requests only point to it. ` +
  `Run a Next that does not need ${policy.user_name} without waiting for ${policy.user_name}'s go. ${parkPolicyText(policy)}`;

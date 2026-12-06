export const DEFAULT_USER_NAME = "the user";

export const DEFAULT_ARM_PHRASES = ["auto torch", "auto-torch", "autotorch", "auto next", "auto-next", "autonext"];

const ARMED_CONTEXT =
  "Next auto-fire is armed in this pane. When your final message ends in a `Next:` line, the Stop hook may block the stop and ask you to run it: " +
  "run it then without waiting for {{user}}'s go, inline for a plain `Next:` and through `torch:torch` for a `Next 🔦` line. " +
  "When the hook says that Next needs {{user}}, do not run it; follow the hook's park instructions. Outward acts still park. " +
  `The arm carries across its own handoffs and ends with the run or when {{user}} says "auto torch off".`;

export const armedContext = (userName) => ARMED_CONTEXT.replaceAll("{{user}}", () => userName);

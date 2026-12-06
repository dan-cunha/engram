export const CHAIN_SUBCOMMANDS = {
  new: { goal: "value", name: "value", check: "value", torch: "value", "no-mcp": "bool", "max-gens": "value", "max-cost": "value" },
  start: { detach: "bool", cut: "value", worktree: "bool", "max-gens": "value", "max-cost": "value" },
  status: { json: "bool" },
  stop: {},
  answer: {},
  close: { reason: "value" },
  migrate: { from: "value" },
};

export const CHAIN_FLAGS = Object.fromEntries(Object.entries(CHAIN_SUBCOMMANDS).map(([sub, flags]) => [sub, Object.keys(flags)]));

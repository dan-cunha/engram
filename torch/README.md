# torch

A torch is a short handoff note a cold Claude Code session reads to resume work: the next action, where things stand, and the traps already hit.

Torch is being lifted out of engram into this plugin (engram re-plan, step 2). The chain and the autotorch hooks live in `chain/`.

The torch format is specified in [SPEC.md](SPEC.md).

## Skills

| Skill | Invocation | Does |
|---|---|---|
| `prepare` | model, or `/torch:prepare` | distill the session into a torch printed inline |
| `torch` | model on request, or `/torch:torch` | `prepare` with the last `Next:` line as the torch's Next |

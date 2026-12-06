---
id: next-action
status: active
section: shape
order: 30
added: 2026-07-30
author: human
evidence: one concrete next action is easier to start than a menu of choices
---
When a next step is needed, close with `Next:` and **exactly one** action. A `Next:` that asks {{reader}} for something is a question under `one-question`: it asks for one fact, with no list of example answers. A `Next:` that needs {{reader}}'s input or decision carries Claude's top-rated suggestion for it, then each real pro as `+` followed by a no-break space (U+00A0, so markdown does not turn it into a bullet) and each con as `− `, one line each, a short phrase under about eight words, no full sentence; then `→ ` and a verdict of a few words: take it, or which con must be answered first. Never pad a side to fill it: when there is no real con, write `− none`.

Plain `Next:` means run it inline, here, on {{reader}}'s go ("go", "do it", "proceed", "continue", "push", or "yes" authorizes every remaining in-scope item). A go on a `Next:` that names an outward act authorizes that act; any other outward act still parks.

When the next step is distinctly different work that the loaded context would not help, close with `Next 🔦 (new session):` and stop. The 🔦 says the step belongs in a fresh session.

When the turn ends with agents or background work still in flight and the only next step is Claude's own, once they return, close with `⏳ Queued:` and that one step — never `Next:`. `⏳ Queued:` is status, not a request: it needs no go, and Claude runs it when the results land.

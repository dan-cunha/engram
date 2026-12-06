---
name: decision-review-artifact
description: Use when building any artifact that asks the user for an answer — decisions, findings triage, option pickers, mockup picks, card-by-card walkthroughs, or any set of items too long to settle in chat. Make sure to invoke before publishing such an artifact and whenever republishing one.
---

Every page that asks the user for an answer is the fixed template published with a `data.json` beside it. Agents write only the card data. Never hand-write or edit the page.

## Procedure

Paths to `template/` and `deck-reference.md` are relative to this skill's base directory.

1. Read `deck-reference.md` (schema, word limits, exhibits). Example: `template/fixtures/sample/data.json` (read-only; tests depend on it).
2. Write `data.json` and any exhibit files in the calling project. A candidate card that fits no `why_user` value is not a card: do the correct engineering fix (apply the fix that leaves no defect, which may differ from the option you'd have recommended), or log it where the project's instructions keep findings or, if they name none, tell the user in chat. A trivial card with an obvious answer that still needs the user goes `quick: true`; `check.mjs` caps full cards at 10.
3. Run `node template/check.mjs <data.json>` until it prints `ok`. It rejects a card that breaks the limits.
4. Optional: `node template/preview.mjs <deck-dir> [port]` serves the deck locally and prints the URL. Default port is a free one the OS picks; use the printed URL.
5. Copy `template/index.html` unchanged into the deck dir next to `data.json` (or the scratchpad); the plugin dir is outside the project and the publish tool can refuse it. Never edit the copy. Publish the copy by absolute path. The page has no `<title>`, so pass `title`; `icon` is required on a first publish.
   - Built-in Artifact tool: `title`, `icon`, `files: {"data.json": <deck path>, ...exhibits}`, `capabilities: {db: {}}`.
   - claude-artifacts MCP: `publish_files` (`files: [{as, path}]`, `title`, `icon`). It takes no capabilities argument, so publish first, then declare: `read_declaration`, then `declare_capabilities` with `{db: {}}`. `declare_capabilities` publishes a new version: use the version it returns as the next `base_version`, and pass `shared_live` once the deck is shared. Its `capabilities` is the whole declaration. Without the declaration answers never persist.
   - Sync check: listing `decks/<deck id>/answers` is empty right after publishing (nothing is written until a viewer answers), which is normal, not a failure and no reason to republish; sync is proven when the list matches the user's answers after they answer.
6. Republish. Load this plugin's `artifact-gotchas` skill first. A new URL orphans stored answers.
   - Built-in Artifact tool: pass the existing artifact `url:`.
   - claude-artifacts MCP: `publish_files` with the existing `slug` + `base_version` (+ `shared_live` when shared). After `publish_files`, run `read_declaration`; if `db` is missing, declare `{db: {}}` again.
   - Keep card ids and existing options stable: on load the page drops a stored answer that no longer fits its card (answer "3" after the card drops to 2 options) and overwrites that doc with an `{at}` tombstone; a renamed card id orphans its old answer. If the deck changes either, read the answers first. A fresh index.html needs `why_user` (or the legacy `why_dan`) on every card of an older deck (without either the on-load validator shows the rejected page); re-run `check.mjs`.

## Reading the user's answers

Answers sync to collection `decks/<deck id>/answers`, one doc per card id. Read them with the built-in tool's ArtifactData list (page with `query.cursor` / `next_cursor`) or the claude-artifacts MCP `db_list` (`slug`, collection `decks/<deck id>/answers`, page by passing `nextCursor` back as `cursor`); a list returns one page. A doc is unanswered if it has no `answer` or has `answer: "own"` with blank `text`; a doc with only `at` is unanswered: cleared, or dropped by a republish. A republish rewrites a stale answer only when a viewer next opens the page, so check each `answer` against the current card's options before acting on it. The page's copy button exports the same answers as markdown.

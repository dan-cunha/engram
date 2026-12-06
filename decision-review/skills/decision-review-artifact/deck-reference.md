# Deck reference

`check.mjs` runs the validator in `template/index.html` (`<script id="deck-rules">`); an unknown field fails. Word count splits on whitespace, en/em dash and `/`.

## data.json

| Field | Rule |
|---|---|
| `id` | required, `^[a-z0-9][a-z0-9-]*$`; names the answers collection, keep it stable across republishes |
| `title` | required |
| `background` | optional, up to 150 words, one collapsed drawer |
| `links` | optional, `[{title, url}]`, https only |
| `cards` | required, at least 1; at most 10 full cards and 20 `quick` cards |

## Card

Fields in display order.

| Field | Rule |
|---|---|
| `id` | required, unique, `^[A-Za-z0-9][A-Za-z0-9-]*$`; doc id of its answer, keep it and its existing options stable across republishes (a stored answer that no longer fits is overwritten by a tombstone, a renamed id orphans it) |
| `group` | optional, one tag |
| `proposed` | optional boolean; `true` prints "PROPOSED — unapproved" |
| `why_user` | required, one of the values below; not displayed. `why_dan` is accepted as a legacy alias; a card with both is rejected |
| `question` | required, up to 14 words |
| `where` | required, where it applies |
| `context` | required, up to 45 words |
| `options` | required, 1 to 3, each `{text, exhibit?}`, text up to 22 words |
| `conflicts` | optional string |
| `exhibit` | optional, one slot for the card |
| `quick` | optional boolean; a trivial card with an obvious answer: exactly 1 option, no exhibit (card or option), no `conflicts`, `context` up to 20 words. Quick cards render as one-line rows with Approve all |

`why_user`: why only the user can answer. A candidate that fits no value is not a card.

| Value | Meaning |
|---|---|
| `taste` | product or visual direction only the user sets |
| `scope` | expands beyond what they asked |
| `outward` | push, PR, remote merge, deploy, external send, publish, or a delete not yet authorized |
| `money` | spends or commits money |
| `others-work` | touches someone else's work |
| `conflict` | their own stated requirements conflict |
| `only-you` | information or a physical/credential step only the user has |

Option 1 is the recommendation; Enter takes it. The page adds four fixed links after the options (Don't do this, Talk first, Something else with write-in, Note) — do not write them.

## Exhibit

On the card or on any option. `caption` optional on every type.

| `type` | Fields |
|---|---|
| `image` | `src`, `alt` |
| `pair` | `before`, `after`; each side is `{src, alt}` or `{text}` |
| `terminal` | `text` |
| `html` | `html`: a small mock, rendered in a shadow root; page CSS variables such as `var(--text)` and `var(--accent)` are available |

`src` is a relative path (`[A-Za-z0-9_.\-/]`, no leading `/`, no `..`) or a `data:image/` URI. A relative path must also be a key in the publish `files` map, e.g. `"exhibits/overview.svg": <path>`.

## Answers

Collection `decks/<deck id>/answers`, doc id = card id. Body fields:

| Field | Meaning |
|---|---|
| `answer` | `"1"`–`"3"` option number, `"no"` Don't do this, `"talk"` Talk first, `"own"` write-in |
| `text` | the write-in, with `own` |
| `note` | optional note on any answer |
| `at` | ISO timestamp; a doc with only `at` is unanswered: cleared, or dropped by a republish |

The copy-button export groups by what the CLI does next: Talk first, Do, Your answers, Not doing, Unanswered.

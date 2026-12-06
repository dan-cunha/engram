# Chain mode — `## Moved` and `## Beliefs`

Read this only when the torch is a chain generation's hand-off; chains need the chain plugin.

A chain torch adds two sections to the usual shape.

````
## Moved    the Done-when clause this generation advanced, with a pointer to the evidence — or `none`
## Beliefs  - [id·N] claim — evidence: <pointer> — check: `<one command>` → <result that keeps it true>
````

- Inferences go in `## Beliefs`, never in `## Where`. `## Where` holds facts the draft derived.
- N counts generations since the check last passed. The draft carries each belief at N+1; you reset it to 0 when its check passes, and drop it when the check fails or it no longer bears on `## Next`.
- Run the check of the one belief `## Next` rests on unless its N is 0 or 1. A failed check voids that belief and the Next built on it.
- A null result from a diag or measurement tool is a finding only after the tool has fired on a known case; until then write it as untested.

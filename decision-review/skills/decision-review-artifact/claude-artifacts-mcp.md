# claude-artifacts MCP

- Publish: `publish_files` (`files: [{as, path}]`, `title`, `icon`). It takes no capabilities argument, so publish first, then declare: `read_declaration`, then `declare_capabilities` with `{db: {}}`. `declare_capabilities` publishes a new version: use the version it returns as the next `base_version`, and pass `shared_live` once the deck is shared. Its `capabilities` is the whole declaration. Without the declaration answers never persist.
- Republish: `publish_files` with the existing `slug` + `base_version` (+ `shared_live` when shared). After `publish_files`, run `read_declaration`; if `db` is missing, declare `{db: {}}` again.
- Read answers: `db_list` (`slug`, collection `decks/<deck id>/answers`); page by passing `nextCursor` back as `cursor`.

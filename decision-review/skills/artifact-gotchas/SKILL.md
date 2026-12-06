---
name: artifact-gotchas
description: >
  Traps when publishing or recovering claude.ai Artifacts — a page that renders
  blank, a republish that orphans the old URL's stored data, a changed favicon,
  recovering source that didn't survive the session. Load before republishing or
  updating an artifact from an earlier conversation, and when a freshly published
  page renders empty.
---

# Artifact traps

## A blank page is usually one of two things

**`class="wrap"` renders blank.** Any `<div class="wrap">` in a published page blanks the whole artifact in the claude.ai viewer — almost certainly a class-name collision with the viewer's own styles. Rename it; `pagecol` works.

Bisected 2026-07-29 on an admin-design artifact: CSS, embedded data-URI fonts, HTML5 sectioning tags and unicode glyphs were all innocent. Every failing version had that one class, and renaming it fixed it immediately.

**Or it's just slow.** A large artifact (~200KB with embedded fonts) can take 15+ seconds to first paint. The symptom is identical — a uniform dark empty frame. Rule out the wait before bisecting anything.

## Always republish with the existing url

Pass `url: <existing artifact URL>` when updating an artifact this conversation did not originally publish. Without it you mint a **new** URL and orphan everything stored against the old origin — localStorage decisions, artifact-database rows, anything keyed to that origin. Nothing recovers them.

claude-artifacts MCP: pass the existing `slug` + `base_version` to `publish_files` / `publish_version`; omitting `slug` creates a new artifact and orphans its stored data.

Find the URL with `action: "list"` (MCP: `list_artifacts`) if you don't have it; ask the user for the link rather than guessing.

## The favicon is not stored in the page

It lives outside the HTML, so a republish from a fresh session changes the tab icon unless you already know what it was. Omit `favicon` on a redeploy and the artifact keeps the one it has. MCP: the tab icon is `icon`.

## Recovering source from a published artifact

Published sources do **not** survive a session — they live in `/private/tmp` scratchpads that get cleaned up.

Current path: `Artifact` with `action: "read"` and the artifact's `url`. An artifact the user owns comes back as raw HTML (a large page is saved to a local file the result names). MCP: `read_artifact`.

Fallback if that is unavailable: `WebFetch` the artifact URL — it works via the claude.ai login, while `curl` gets the SPA shell or a Cloudflare 403 — then slice the saved file from `<title>` to `</body></html>`. Everything before `<title>` is injected frame runtime and must never be republished.

A decision deck has no `<title>`, so never slice its fetched page: recover only `data.json` (`read_artifact` / the built-in read) and recopy `template/index.html`.

Never rewrite from scratch what you can recover.

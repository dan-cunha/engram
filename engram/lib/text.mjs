export function parseFrontmatter(raw) {
  const m = raw.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  const fm = {};
  let body = raw;
  if (m) {
    body = m[2];
    for (const line of m[1].split("\n")) {
      const i = line.indexOf(":");
      if (i > 0) {
        let v = line.slice(i + 1).trim();
        if (v === "true") v = true; else if (v === "false") v = false;
        fm[line.slice(0, i).trim()] = v;
      }
    }
  }
  return { fm, body: body.trim() };
}

export function slugify(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").split("-").slice(0, 6).join("-") || "note";
}

export function firstLine(body) {
  const l = body.split("\n").map((s) => s.trim()).find(Boolean) || "";
  return l.replace(/^[-*#>\s]+/, "").trim();
}

// Truncate to `max` at a word boundary, ellipsizing.
export function clip(s, max) {
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const sp = cut.lastIndexOf(" ");
  return (sp > max * 0.6 ? cut.slice(0, sp) : cut).trimEnd() + "…";
}

// Auto-title for a stash: the torch's `# <goal>` line, minus the labels that
// carry no information in a title — a "Handoff:" prefix, and goal mode's
// "/goal Done when:" scaffolding, which would otherwise slug every goal torch
// to `goal-done-when-…`. Whitespace-collapsed and capped at a word boundary.
// Deterministic and predictable — a bad guess is fixed with
// `engram stash rename`, not by making this cleverer.
const TITLE_LABEL = /^(?:\/goal\s+)?(?:handoff|done\s+when)\s*[:—–-]\s*/i;
export function deriveTitle(body, max = 56) {
  const t = firstLine(body).replace(/^\/goal\s+/i, "").replace(TITLE_LABEL, "").replace(/\s+/g, " ").trim();
  return clip(t, max) || "untitled";
}

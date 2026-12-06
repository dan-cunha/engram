const GENERATION_SUFFIX = {
  torch: ".torch.md", log: ".jsonl", err: ".err", session: ".session.json",
  cutTold: ".cut-told", nextRepeated: ".next-repeated", review: ".review", triage: ".triage",
};

export const runKey = (r) => `${r.slug}/${r.run}`;

const splitKey = (key) => {
  const at = typeof key === "string" ? key.lastIndexOf("/") : -1;
  return at < 0 ? null : { slug: key.slice(0, at), run: key.slice(at + 1) };
};

const withoutKey = (slug) => slug.replace(/-[0-9a-f]{8}$/, "");

export function sameRunKey(storedKey, currentKey) {
  if (storedKey === currentKey) return true;
  const stored = splitKey(storedKey);
  const current = splitKey(currentKey);
  if (!stored || !current || stored.run !== current.run) return false;
  const [a, b] = [stored.slug, current.slug];
  return withoutKey(a) === withoutKey(b) || a === withoutKey(b) || withoutKey(a) === b;
}

export const slugOfKey = (key) => splitKey(key)?.slug ?? null;
export function generationFile(n, kind) {
  if (!Object.hasOwn(GENERATION_SUFFIX, kind)) throw new Error(`unknown generation file kind: ${kind}`);
  return `gen-${n}${GENERATION_SUFFIX[kind]}`;
}

export function generationIndex(file, kind) {
  const suffix = GENERATION_SUFFIX[kind];
  if (!file.startsWith("gen-") || !file.endsWith(suffix)) return null;
  const digits = file.slice(4, file.length - suffix.length);
  return /^\d+$/.test(digits) ? Number(digits) : null;
}

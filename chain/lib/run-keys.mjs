const GENERATION_SUFFIX = {
  torch: ".torch.md", log: ".jsonl", err: ".err", session: ".session.json",
  cutTold: ".cut-told", nextRepeated: ".next-repeated", review: ".review", triage: ".triage",
};

export const runKey = (r) => `${r.slug}/${r.run}`;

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

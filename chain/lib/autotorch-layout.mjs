// Auto-torch runs live in <configDir>/autotorch/<repoSlug>/<runStamp>-auto/. Runs written before this root existed stay under the chain root, so readers look in both.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { configDir } from "./paths.mjs";
import { repoSlug, freshRunDir } from "./run-layout.mjs";

// Chain run names never end in this, so a run key names one run whichever root holds it.
export const AUTOTORCH_RUN_SUFFIX = "-auto";

export const autotorchRoot = () => join(configDir(), "autotorch");

export const autotorchRepoRunsDir = (slug) => join(autotorchRoot(), slug);

export function createAutotorchRunDir(cwd) {
  const parent = autotorchRepoRunsDir(repoSlug(cwd));
  mkdirSync(parent, { recursive: true });
  return freshRunDir(parent, AUTOTORCH_RUN_SUFFIX);
}

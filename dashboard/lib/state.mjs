import { dirname } from "node:path";
import { homedir } from "node:os";
import { projectStoreDir, globalStoreDir, findProjectRoot } from "./paths-config.mjs";
import { torchJson } from "./torch-forward.mjs";

const abbreviateHome = (path) => (path.startsWith(homedir()) ? "~" + path.slice(homedir().length) : path);

function torchStashes(cwd) {
  try {
    return {
      stashes: torchJson(["stash", "ls", "--json"], { cwd }).map((s) => ({ name: s.name, title: s.title, body: s.body, run: s.run, store: dirname(s.abs) })),
      stashIndex: torchJson(["stash", "ls", "--all", "--json", "--prune"], { cwd }),
    };
  } catch (e) {
    console.error(`dashboard state: stashes unavailable, reporting none (${e.message.replace(/\s*\n\s*/g, " ")})`);
    return { stashes: [], stashIndex: [] };
  }
}

export function dashboardState(cwd) {
  return {
    store: projectStoreDir(cwd),
    globalStore: globalStoreDir(),
    root: abbreviateHome(findProjectRoot(cwd)),
    ...torchStashes(cwd),
  };
}

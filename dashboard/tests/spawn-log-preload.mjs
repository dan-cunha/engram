// Preload for tests: appends the arguments of every spawnSync the process makes to $SPAWN_LOG.
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { appendFileSync } from "node:fs";

const real = childProcess.spawnSync;
childProcess.spawnSync = (...args) => {
  appendFileSync(process.env.SPAWN_LOG, `${JSON.stringify(args[1])}\n`);
  return real(...args);
};
syncBuiltinESMExports();

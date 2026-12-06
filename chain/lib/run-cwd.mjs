import { join } from "node:path";

export const execCwd = (run) => (run.worktree ? join(run.worktree.path, run.worktree.subdir ?? "") : run.cwd);

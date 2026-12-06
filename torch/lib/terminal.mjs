export { findPane, readPaneText, typeText, pressEnter, notifyPane, badgePane } from "./terminal-wave.mjs";

// Workers spawned before an upgrade carry the old { wsh, block } job shape.
export const withPane = (job) => ({ ...job, pane: job.pane ?? { wsh: job.wsh, block: job.block } });

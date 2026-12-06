// Shared fixture: the work provider's `board` contract, and cards placed on it.
import "../lib/shared/vocabulary.js";
import "../lib/shared/board.js";

export const Board = globalThis.EngramBoard;

export const RAW_BOARD = {
  stages: [
    { key: "review", label: "Review", states: [{ key: "queued", label: "Queued" }, { key: "running", label: "Running" }, { key: "sent-back", label: "Sent Back", finished: true }, { key: "human", label: "Ready for Human", finished: true }], move: { action: "card-move", arg: "{key}=Code Reviewing" }, requeue: { action: "requeue", arg: "{key}=review" } },
    { key: "qa", label: "QA", states: [{ key: "queued", label: "Queued" }, { key: "running", label: "Running" }, { key: "verdict", label: "Verdict", finished: true }], move: { action: "card-move", arg: "{key}=Ready For QA" }, requeue: { action: "requeue", arg: "{key}=qa" } },
    { key: "release", label: "Release", states: [{ key: "ready", label: "Ready", finished: true }], move: { action: "card-move", arg: "{key}=Ready For Release" } },
  ],
  vulnStages: [{ key: "claim", label: "To claim" }, { key: "working", label: "Working" }, { key: "mr", label: "MR open" }],
  capacity: { running: 2, max: 3, holds: [{ resource: "emulator", card: "PROJ-2" }], paused: false, lastPoll: "2026-11-12T15:00:00.000Z", nextPoll: "2026-11-12T15:01:00.000Z" },
  poller: { pause: { action: "pause", arg: "poller" }, resume: { action: "resume", arg: "poller" } },
};

export const NOW = new Date(2026, 10, 12, 15, 0, 0).getTime();
export const at = (h, m = 0, dayOffset = 0) => new Date(2026, 10, 12 + dayOffset, h, m, 0).toISOString();

export const place = (stage, state, extra = {}, since = at(14)) => ({ stage, state, needs: false, since, reason: null, ...extra });

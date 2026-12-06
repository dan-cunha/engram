// The Work tab's built-in provider: chain runs and loose handoffs as cards on a one-stage board. Pure — callers read the disk.
import "./shared/vocabulary.js";
import "./shared/runs.js";
import "./shared/board.js";

const Runs = globalThis.EngramRuns;
const Board = globalThis.EngramBoard;

export const LOCAL_PROVIDER_NAME = "Local chains";

const STAGE = Board.chainStage;

export const LOCAL_BOARD = {
  cards: "runs",
  stages: [{
    key: STAGE,
    label: "Chains",
    states: [
      { key: "up-next", label: "Up next" },
      ...Board.chainStates,
    ],
  }],
};

const iso = (t) => {
  const ms = typeof t === "number" ? t : Date.parse(t);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};

const place = (state, since, extra = {}) => ({ stage: STAGE, state, needs: false, since: iso(since), reason: null, ...extra });

function runItem(run) {
  const { state, ...extra } = Board.chainPlacement(run);
  const since = run.enteredAt ?? run.active ?? run.started;
  return {
    key: `${run.slug}/${run.run}`,
    title: Runs.runTitle(run) || run.run,
    project: Runs.projectName(run.slug),
    status: run.state,
    place: place(state, since, extra),
    runs: [{ label: run.run, status: run.state, updated: iso(run.active ?? since), run_dir: run.dir, ...(run.chain ? { chain: run.chain } : {}) }],
  };
}

function handoffItem(h) {
  return {
    key: `handoff:${h.abs}`,
    title: Runs.handoffTitle(h),
    project: Runs.projectOf(h.store),
    status: "handoff",
    place: place("up-next", /^\d{4}-\d\d-\d\d$/.test(h.last_verified ?? "") ? `${h.last_verified}T00:00` : h.last_verified),
    runs: [],
  };
}

export function localProvider({ runs = [], handoffs = [] } = {}) {
  const loose = handoffs.filter((h) => !Runs.handoffRunKey(h, runs) && !Runs.isFinishedChain(h));
  return {
    name: LOCAL_PROVIDER_NAME,
    command: "",
    actions: [],
    title: LOCAL_PROVIDER_NAME,
    note: null,
    checked: null,
    items: [...loose.map(handoffItem), ...runs.map(runItem)],
    board: LOCAL_BOARD,
  };
}

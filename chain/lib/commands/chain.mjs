import { CHAIN_SUBCOMMANDS } from "../chain-flags.mjs";

export const chainCommands = [
  {
    name: "chain", order: 19,
    subcommands: Object.fromEntries(Object.entries(CHAIN_SUBCOMMANDS).map(([sub, flags]) => [sub, { flags }])),
    usage: `  engram chain new --goal "Done when: <condition>" [--name "<2-4 word name>"] [--check "<shell cmd>"] [--torch <path|stash-slug>] [--no-mcp] [--max-gens <n>] [--max-cost <usd>]   create a run dir under ~/.claude/chain/<repo>/ and print it; a run stops after 10 generations unless --max-gens says otherwise, after 3 in a row that move nothing, and, when --max-cost is set, once its cost reaches that many dollars
  engram chain start <run> [--detach] [--worktree[=<ref>]] [--cut n] [--max-gens <n>] [--max-cost <usd>]   the driver loop: one \`claude -p "/goal ..."\` per generation until DONE; --max-gens and --max-cost record a new generation cap or cost budget on the run before it starts, which is how a run that hit its cap or budget continues; --detach runs it under caffeinate -d when that command exists; --cut is for dry runs only; --worktree runs every generation in a new git worktree at <repo>/.worktrees/<run> on branch chain/<run>; the base is <ref> (branch, tag, remote-tracking ref or commit; the = form only), else origin/HEAD, else main, else master — never the live checkout's HEAD, and nothing is fetched
  engram chain status [<run>] [--json]   run summary, generation count, cost so far, tail of the live generation's log (default: newest run for this repo); --json prints {runs:[summary…]} for every run of this repo, auto-torch runs included (unlike the text form's newest-chain-run pick), or {summary,limits,live,generations} for <run>, and nothing else on stdout
  engram chain stop [<run>]         write STOP and SIGTERM the live generation
  engram chain close [<run>] --reason "<text>"   write CLOSED: the goal will never hold; the run reads closed, not blocked or dead. Refuses a live run (stop it first). A generation closes its own run with a Next line starting CLOSED:
  engram chain answer "<text>"      after BLOCKED: append the answer under the BLOCKED line of the newest blocked torch and restart the loop
  engram chain migrate              move run folders and saved and retired torch folders still named by bare project folder name (chain, autotorch, torch/saved, torch/retired under ~/.claude) to their <name>-<hash> folder, item by item: a torch by its project: line, a run by its run.json cwd. Refuses while any run is live and moves nothing then. An item with no recorded project or cwd, a path that is gone, or a taken destination stays where it is and is listed as not moved`,
  },
];

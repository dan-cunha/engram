export const dashboardCommands = [
  {
    name: "state", order: 20,
    flags: { json: "bool" },
    usage: `  dashboard state --json               the stash and starter state the dashboard reads, as JSON (store paths, stashes, stash index)`,
  },
  {
    name: "dashboard", order: 9,
    flags: {
      "no-open": "bool", port: "value", on: "value", bind: "value", "allow-host": "value", "always-on": "bool",
    },
    usage: `  dashboard dashboard [--no-open] [--port N] [--on <ssh-host>]   the work board in the browser
      exits once the tab stops heartbeating, unless --always-on
      --always-on   never idle-exit; the token is kept in <config>/engram-dashboard.token so the URL survives restarts
      --bind <addr>   listen address (default 127.0.0.1)
      --allow-host a,b   extra Host names accepted besides 127.0.0.1, localhost and --bind
      --on <ssh-host>   run it on that machine (same dir under ~) through an SSH tunnel, open it here; --port is then the remote port; default $ENGRAM_DASHBOARD_ON`,
  },
  {
    name: "api", order: 10,
    flags: { port: "value" },
    usage: `  dashboard api <path> [--port 4747]   GET the always-on dashboard's API (it serves the store of the directory it was started in) with the standing token (<config>/engram-dashboard.token) and print the body; nonzero exit on non-2xx or no dashboard
      e.g. dashboard api /api/ping`,
  },
];

# Install engram

engram remembers what matters across Claude Code sessions and has a dashboard to watch them. The chain plugin runs long jobs as a chain of fresh sessions. Eight steps, a few minutes. Each step is one thing to do and one thing you should see.

**You need first:** Node 22 or newer, git, and the `claude` CLI (Claude Code) that you can already log into. macOS or Linux (on Windows, use WSL); the optional always-on dashboard below is macOS only.

**Install engram, torch and chain.** engram needs torch (session handoffs) and chain (the chain runner). The other plugins in the marketplace are optional.

## Steps

### 1. Check that Node is installed

```
node --version
```

You should see `v22` or a bigger number. If it says "command not found" or a smaller number, install Node 22 or newer from [nodejs.org](https://nodejs.org) or your package manager (on macOS with Homebrew: `brew install node@22 && brew link --overwrite node@22`), then try again.

### 2. Check that Claude Code knows who you are

```
claude auth status
```

You should see `"loggedIn": true`. If not, run `claude auth login`.

### 3. Tell Claude Code where the plugins are

```
claude plugin marketplace add dan-cunha/engram
```

You should see a message that the `engram` marketplace was added. Inside Claude Code the same command is `/plugin marketplace add dan-cunha/engram`.

### 4. Install engram, torch and chain

```
claude plugin install engram@engram
claude plugin install torch@engram
claude plugin install chain@engram
```

You should see a message after each that the plugin was installed. Inside Claude Code: `/plugin install engram@engram`, and the same for `torch` and `chain`.

### 5. Make the `engram` command work in your terminal

```
mkdir -p ~/src && git clone https://github.com/dan-cunha/engram.git ~/src/engram
mkdir -p ~/.local/bin && ln -sf ~/src/engram/engram/bin/engram ~/.local/bin/engram
engram --help
```

You should see the help text, starting with `engram —`. If it says "command not found", add `export PATH="$HOME/.local/bin:$PATH"` to your shell's startup file (`~/.zshrc` or `~/.bashrc`) and open a new terminal window.

### 6. Open Claude Code in one of your projects

```
cd ~/<your project folder> && claude
```

Then type `/engram:`. You should see a menu that lists `capture` and `dashboard`.

### 7. Start a chain with a goal you can check

Inside Claude Code:

```
/chain:chain Done when: npm test passes
```

You should see Claude answer with the name of a run folder.

### 8. Watch it on your own dashboard

In a new terminal window:

```
cd ~/<your project folder> && engram dashboard
```

You should see your browser open a local page with your chain on the Work tab. Close the tab when you're done; the dashboard turns itself off a minute later.

## If something goes wrong

| You see | Do this |
|---|---|
| `engram: command not found` | Add `export PATH="$HOME/.local/bin:$PATH"` to your shell's startup file (`~/.zshrc` or `~/.bashrc`), then open a new terminal window. |
| `Repository not found`, or a prompt for a GitHub username or password | The repository name is mistyped. Check that it is spelled exactly `dan-cunha/engram`, then run the step again. |
| `node: not found` in a hook error | Install Node 22 or newer (step 1), then restart Claude Code. |
| `node --version` shows a number below `v22` | Your Node is too old (engram needs Node 22 or newer). Install a newer one (step 1). |
| `free disk … under the … GB floor` | Your disk is nearly full. Free some space and try again. To lower the floor (default 15 GB), put `{ "chain": { "free_disk_floor_gb": 5 } }` in `~/.claude/engram/config.json`. |
| `claude is not logged in here` | `claude auth login` |
| The dashboard page stopped updating | It turns itself off a minute after you close it. Run `engram dashboard` again. |
| You want the newest version | `git -C ~/src/engram pull && claude plugin marketplace update engram && claude plugin update engram@engram && claude plugin update torch@engram && claude plugin update chain@engram`, then restart Claude Code. |

## Optional, macOS: run the dashboard at login

Without this, `engram dashboard` runs only while its browser tab is open. This makes it start at login and stay up, on this Mac only (it listens on `127.0.0.1`, so no other computer can reach it, unless you turn on the team listener below).

1. Create the LaunchAgent from the template:

   ```
   mkdir -p ~/Library/LaunchAgents ~/Library/Logs
   sed -e "s|@HOME@|$HOME|g" -e "s|@NODE_DIR@|$(dirname "$(command -v node)")|g" -e "s|@CLAUDE_DIR@|$(dirname "$(command -v claude)")|g" \
     ~/src/engram/engram/install/local.engram-dashboard.plist.template > ~/Library/LaunchAgents/local.engram-dashboard.plist
   ```

   You should see no output.

2. Start it:

   ```
   launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/local.engram-dashboard.plist
   ```

   You should see no output.

3. Open it. The link keeps working across restarts, so bookmark it:

   ```
   echo "http://127.0.0.1:4747/#t=$(cat ~/.claude/engram-dashboard.token)"
   ```

   You should see a link; open it in your browser and you land on the dashboard.

To stop it: `launchctl bootout gui/$(id -u)/local.engram-dashboard`. If port 4747 is already used, change `4747` in the plist, run the stop command, then step 2 again.

## Settings you can change

Optional. Put them in `~/.claude/engram/config.json` (all your projects), or in `<project>/.engram/config.json` (one project, wins over the global file).

| Key | Default | Meaning |
|---|---|---|
| `chain.free_disk_floor_gb` | `15` | A chain refuses to start with less free disk than this. |
| `chain.exclusive_processes` | `[]` | Process names (for example an emulator) a chain refuses to start beside. |
| `chain.contract_extra` | `[]` | Extra rule lines added to every new chain's contract. |
| `dashboard.team.enabled` | `false` | `true` makes `engram dashboard` open a second listener for teammates, with no token: the Work board (items that have chain runs) and each run's transcript, nothing else. A teammate can answer a blocked run's question and run work actions you flag `"team": true`; both are logged with the name they give. Restart the dashboard after changing it. |
| `dashboard.team.bind` | none | The one interface address teammates reach. Required when enabled; `0.0.0.0`, `::` and `*` are refused. |
| `dashboard.team.port` | `4748` | Port of the team listener. |
| `dashboard.team.hosts` | `[]` | Extra Host names the team listener accepts besides the bind address, `127.0.0.1` and `localhost`. |

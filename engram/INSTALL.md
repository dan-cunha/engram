# Install engram

engram remembers what matters across Claude Code sessions. Five steps, a few minutes. Each step is one thing to do and one thing you should see.

**You need first:** Node 22 or newer, git, and the `claude` CLI (Claude Code) that you can already log into. macOS or Linux (on Windows, use WSL).

**Install engram and torch.** engram needs torch (session handoffs). The other plugins in the marketplace are optional.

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

### 4. Install engram and torch

```
claude plugin install engram@engram
claude plugin install torch@engram
```

You should see a message after each that the plugin was installed. Inside Claude Code: `/plugin install engram@engram`, and the same for `torch`.

### 5. Open Claude Code in one of your projects

```
cd ~/<your project folder> && claude
```

Then type `/engram:`. You should see a menu that lists `capture`.

## If something goes wrong

| You see | Do this |
|---|---|
| `Repository not found`, or a prompt for a GitHub username or password | The repository name is mistyped. Check that it is spelled exactly `dan-cunha/engram`, then run the step again. |
| `node: not found` in a hook error | Install Node 22 or newer (step 1), then restart Claude Code. |
| `node --version` shows a number below `v22` | Your Node is too old (engram needs Node 22 or newer). Install a newer one (step 1). |
| You want the newest version | `claude plugin marketplace update engram && claude plugin update engram@engram && claude plugin update torch@engram`, then restart Claude Code. |

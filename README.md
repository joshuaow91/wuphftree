# WUPHFtree

A macOS cockpit for multi-repo coding-agent workflows. Claude Code and Codex
can drive the terminal/session surfaces. One window with:

- **Sidebar** — Claude **projects → sessions** (read live from `~/.claude`, with busy/idle badges) and **repos → git worktrees** (create / remove / open).
- **Terminals** — split, resizable panes each running the real `claude` CLI. Click a session to `claude --resume` it; click a repo/worktree to start a fresh session in that directory.
- **Browser** — an embedded web browser pane.
- **GitHub tabs** — **Issues**, **My PRs**, **Review** (PRs awaiting your review, org-wide), and **Board** (Projects v2 kanban). All via the `gh` CLI.

## Architecture

Electron (main + preload + renderer) scaffolded with `electron-vite`.

- **Main** (`electron/main`) — reads `~/.claude` (`claude/ClaudeStore`), runs git/`gh` (`git/`, `github/`), and owns terminals (`terminal/`). The `TerminalBackend` interface is a seam: v1 uses `XtermPtyBackend` (node-pty + xterm.js); a future libghostty surface can drop in without touching callers.
- **Preload** (`electron/preload`) — exposes a typed, sandboxed `window.api`.
- **Renderer** (`src`) — React UI. Terminals and the browser stay mounted across tab switches so state survives.
- **Shared** (`shared`) — IPC channel registry and cross-process types.

## Develop

```bash
npm install          # also rebuilds node-pty against Electron (postinstall)
npm run dev          # launch the app with HMR
npm run typecheck    # tsc for main + renderer
npm run build        # production build of all three targets
```

Requires `gh` and at least one supported agent CLI (`claude` or `codex`) on `PATH`.

### Codex

Install and authenticate the CLI, then choose **Codex** in Settings → Coding agent:

```bash
npm install -g @openai/codex
codex login
```

WUPHFtree can run Claude and Codex sessions side by side. The provider is selected for each new
session and persisted with its pane, worktree binding, and saved layout. Sidebar rows carry
the provider logo so imported or similarly named conversations remain distinguishable.

Codex terminal panes use the real TUI. Structured Codex chat uses `codex app-server` for
thread creation and history, streamed messages and reasoning, tool activity, plans,
approvals, steering, interrupts, context usage, and deletion. One-shot helpers use
`codex exec`; browser MCP registration uses `codex mcp add`.

Stored Codex rollouts still do not provide reliable external-process liveness. WUPHFtree shows
authoritative live state for App Server chat sessions and for terminals it owns, but cannot
prove whether an independently launched Codex TUI is still running from rollout history alone.

### Board tab — one-time scope

GitHub Projects needs the `read:project` scope, which a default `gh` login lacks. Grant it once:

```bash
gh auth refresh -s read:project
```

The Board tab detects the missing scope and shows this command until it's granted.

## Roadmap

- libghostty-backed terminal surface (behind `TerminalBackend`) once its embedding API stabilizes.
- Agent-SDK / headless session driving and a rendered chat/diff view.
- Inline PR review with comment submission.
- An MCP server exposing app context (selected repo / open PR) to Claude sessions.

## Configure your workspace

WUPHFtree stores its own settings and browser data under
`~/Library/Application Support/wuphftree`. It does not import another app profile.

The `example_*` repository names and `example-org` owner are placeholders:

- Select your Code folder in Settings.
- Add `.wuphftree/config.json` to each repository to define commands and previews.
  See [repository configuration](docs/repository-config.md).
- For backend/frontend proxy wiring, replace the example repository names and
  environment mappings in `electron/main/devstack/devstack.config.ts`.
- Set your GitHub owner in `shared/types.ts` and `src/github/SprintTab.tsx`.
- Adapt the optional credential-switching example in `workosEnv.ts` and its
  commit protection in `credGuard.ts` to your own configuration property names.
  Keep real credentials in local files and never commit them here.
- Knowledge starts empty; generate descriptions of your own repositories in the app.

Development and production profiles both run servers locally. Production mode
can connect local code to production services; it does not deploy software.
Register your own authentication redirects for the proxy hosts you use. The proxy
uses port 7420, which cannot be owned by two applications at once.

This project retains its `UNLICENSED` status. Public visibility does not grant an
open-source license. Third-party notices remain with their source files.

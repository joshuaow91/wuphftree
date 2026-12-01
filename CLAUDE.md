# WUPHFtree

macOS Electron cockpit for a multi-repo Claude Code workflow. GitHub repo is `joshuaow91/wuphftree`
(SSH origin); the local directory is `example-wuphftree`. Branch `main`.

## Layout

- `electron/main` — reads `~/.claude` (`claude/ClaudeStore`), runs `git` and `gh`, owns terminals.
  `TerminalBackend` is a seam: `XtermPtyBackend` (node-pty + xterm.js) today, libghostty later.
- `electron/preload` — typed, sandboxed `window.api`.
- `shared/` — IPC channel registry and cross-process types.
- `src/` — React renderer. Panes: chat, diff, github, datadog, mongo, obsidian, knowledge, sidebar.
- `electron/main/chat/wuphftreeTools.ts` — the `wuphftree` MCP server exposed to spawned sessions.

## Commands

```bash
npm run dev        # HMR
npm run typecheck  # tsc, main + renderer
npm run build      # all three targets
```

Requires `claude` and `gh` on PATH. The Board tab needs `gh auth refresh -s read:project`.
`npm install` rebuilds node-pty against Electron via postinstall — a plain install in a fresh
worktree is not enough on its own.

## Gotchas

- Terminals and the browser stay **mounted** across tab switches. State must survive; don't
  unmount to "clean up".
- Renderer dev port must stay **outside the dev-stack pools** — 5199, not 5180 (5180 was inside
  the dashWeb pool and the window loaded the dashboard).
- Session keep-alive uses `display:none` LRU(10). A virtualized chat list blanks on that remount —
  it needs the IntersectionObserver remount.
- Session status comes from the **transcript** and is gated on a live pid. Never output timing or
  turn events.
- A recorded session binding's branch goes stale after a wip→feature rename. `resolveSessionContext`
  reads the **live** worktree branch.
- The sidebar reads `git worktree list --porcelain` per repo, so sibling worktrees nest under their
  parent repo.

## Direction

- Keep the real `claude` TUI in node-pty. A headless chat UI was evaluated and **rejected**.
- The `AgentProvider` seam exists to keep this agent-agnostic — don't hardcode Claude in new
  surfaces. The mode badge and subagent handling currently bypass it; that's known drift.
- The unified feature-first sidebar was scrapped (2026-08-07): the session→feature join collapsed
  orphaned-worktree sessions onto main's current branch.

## Style

No barrel files. Functional components. Match the existing pane pattern.
**Never restart, kill, or relaunch the app without explicit per-action approval** — it takes down
live sessions.

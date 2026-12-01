# WUPHFtree

macOS Electron cockpit for multi-repo coding-agent workflows. Keep provider-neutral
surfaces behind `AgentProvider`; Claude-specific SDK and transcript behavior belongs in
the existing Claude modules.

## Commands

```bash
npm run typecheck
npm run build
```

## Repository expectations

- Terminals and browser views stay mounted across tab switches; do not unmount them to clean up state.
- Do not restart, kill, or relaunch the app without explicit per-action approval because it takes down live sessions.
- Keep the renderer dev port outside the dev-stack pools (use 5199, not 5180).
- Resolve session branch/worktree context from durable bindings and the live worktree branch, not lossy cwd guesses.
- New provider-specific behavior must declare or enforce its capability; never fall through to a different provider silently.
- No barrel files. Use functional React components and match existing pane patterns.
- Use the installed Lucide icon set for interface actions; do not substitute Unicode glyphs for standard icons.
- GitHub identities use their GitHub avatars throughout the PR interface; do not generate letter avatars.
- Keep GitHub workflows inside the GitHub page. Give each top-level GitHub tab a Lucide icon; do not duplicate a nested workflow in the app sidebar.
- The Sprint Board is personal: filter it to the currently authenticated GitHub login instead of exposing the organization-wide board.
- Codex archived tasks live under `~/.codex/archived_sessions`; include and watch that directory. Removing a row from Archived is a permanent provider delete.
- Mixed-provider bulk session deletion must pass each row's provider explicitly, await every deletion, and surface failures instead of clearing the selection optimistically.
- GitHub-authored Markdown must render supported structured content, including Mermaid diagrams, disclosures, and tables, with app-native styling.

## Codex integration

- The terminal provider uses the real `codex` TUI and Codex-owned CLI operations for resume, delete, MCP, and one-shot execution.
- `ChatSession` is backed by the Claude Agent SDK; `CodexChatSession` is backed by `codex app-server`.
- Keep the renderer event contract provider-neutral. Do not scrape ANSI output or depend on private rollout JSONL details for live control.
- Never call a Codex-inspired feature "parity" after only build or screenshot checks. Exercise the matching workflow in Codex and WUPHFtree, including navigation, resizing, persistence, error states, and reopening, before marking it complete.
- Browser device comparison is one page with one shared URL row and one shared device toolbar. The optional split opens and closes from that toolbar; each viewport keeps its own device controls and symmetric resize rails.
- Chat diff-card Review actions open the session's Review workspace tab; inline file references open the session's Files workspace tab. Do not create a separate app-level sidebar for either action.
- The Files workspace lists every repository in the session binding from each repository's own worktree root. Do not derive a multi-repo tree from a bounded walk of the umbrella feature directory.
- Side-workspace, browser-page, and open-file tabs size to their content, then shrink and scroll when the row runs out of room; they do not stretch to fill an expanded workspace. They support drag reordering. Resolve relative inline file references against the session's bound repository roots before opening them.
- Browser preview navigation can arrive before its native `WebContentsView` finishes creating; replay the latest controlled URL after creation instead of leaving the native view on `about:blank`.
- Kept-alive workspace windows register concurrently. Workspace action buses must retain every router and let the matching session claim a request; a hidden window must not replace the visible window's router.
- Reordering tabs updates the candidate order while the pointer crosses each tab and animates displaced tabs into place; do not wait until drop to show the result.
- An empty browser address resolves to `about:blank`. Never use a website such as GitHub as an implicit new-tab or navigation fallback.
- Controlled browser navigation owns the URL until the native view reports that destination; ignore stale `about:blank` events instead of writing them back into tab state.
- Workspace tabs stay compact, fade truncated label text, pin close controls to the tab's right edge, and keep the add button immediately after the last tab.
- Overflowing workspace tab titles use the measured sidebar-title marquee: fade at rest, then reveal the full title by sliding left on hover, with reduced-motion support.
- Resizable split boundaries use a broad hit target with a visible resting grip and the same solid 2px accent line on hover or active drag. Native browser or artifact splits reserve a DOM gutter for that handle so Electron cannot paint over it. Explicit device-frame rails remain visible controls.
- Managed dev servers remain in a starting state until their service ports accept connections. Preview controls stay disabled until the web app and a bound `example_server` are ready; process spawn alone is not readiness.
- Probe managed service readiness through `localhost`, not a hard-coded IPv4 address; Vite may bind only to IPv6 loopback. Disabled preview controls must remain visibly disabled while readiness is pending.
- A controlled non-empty browser tab must ignore blank native-view state during creation, even after the target URL first appears; otherwise the first Preview click can be overwritten by a late `about:blank` event.
- Codex "Send now" reorders the native queued submission and interrupts the active turn; start it only after the interrupted turn reports done, render it as the next user turn, and exclude that active submission from later queue refreshes until its turn finishes.
- WUPHFtree's Follow-up behavior setting reads and writes Codex's `desktop.followUpQueueMode`: Steer uses `turn/steer`, while Queue uses native queued submissions and pills.
- The session name in the main pane header is identity-only, not a workspace tab or pane-reorder handle. It must never close the side workspace. Main and side-workspace header backgrounds are native Electron window-drag regions; interactive controls opt out with `-webkit-app-region: no-drag`.
- Dev-stack preview hosts must always come from the registered `wt-N` pool, and pooled roles must always use their configured port ranges. Never fall back to a branch-derived hostname or random port when a fixed pool is full; reclaim the oldest allocation with no running stack, or report that every slot is active.
- Review repository selection is a dropdown in the diff toolbar, not a row of tabs. Unified/split controls must change the rendered layout and use the same red/green visual language as the diff.
- The Notes page uses the shared side-workspace tab component for open notes. Keep note switching, drag order, rename, close/delete, and the trailing add button in that row.
- A file-backed HTML artifact renders as a chrome-free Artifact preview that fills its workspace. Its external action reveals the source file in Finder; it does not open an external browser.

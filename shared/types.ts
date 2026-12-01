// Shared types used across the Electron main, preload, and renderer.
// Keep this file dependency-free so it can be imported from any process.

// ---- Settings ----

export interface AgentInfo {
  id: string
  label: string
  cli: string
}

export type AgentProviderId = 'claude' | 'codex'

export interface ProviderUsage {
  checkedAt: number
  resetPending: boolean
  windows: { label: string; usedPercent: number | null; resetsAt: number | null }[]
  resets: { availableCount: number; credits: { title: string; expiresAt: number | null }[] } | null
}

export interface ProviderUpdateStatus {
  providerId: AgentProviderId
  installedVersion?: string
  latestVersion?: string
  executable?: string
  updateAvailable: boolean
  canUpdate: boolean
  checkedAt: number
  error?: string
}

export interface ProviderAuthStatus {
  providerId: AgentProviderId
  authenticated: boolean
  label: string
  detail: string
  checkedAt: number
}

export type ArtifactKind =
  'image' | 'document' | 'spreadsheet' | 'presentation' | 'html' | 'text' | 'file' | 'url'

/** A provider-neutral output produced by a skill, plugin, app, or ordinary tool. */
export interface ChatArtifact {
  id: string
  title: string
  uri: string
  kind: ArtifactKind
  description?: string
  mimeType?: string
  /** Inline content for virtual artifacts such as provider-native plans. */
  content?: string
}

/** 'wuphftree' plays the bundled chime, 'system' the macOS default, 'none' stays quiet. */
export type NotifySound = 'wuphftree' | 'system' | 'none'
export type FollowUpQueueMode = 'queue' | 'steer'

export interface AppSettings {
  /** Active coding agent id ('claude' | 'codex' | …). */
  agent: string
  /** Directory used to launch new claude sessions / shells when no repo or session cwd is given. */
  defaultSessionDir: string
  /** User-approved external files and folders that workspace viewers may reopen. */
  approvedFilePaths: string[]
  approvedDirectoryPaths: string[]
  /** Name of the active Ghostty theme. */
  themeName: string
  /** Base interface and code text sizes, in CSS pixels. */
  uiFontSize: number
  codeFontSize: number
  /** Use WUPHFtree's macOS-optimized font smoothing. */
  fontSmoothing: boolean
  /** Browser used by the optional Playwright MCP integration. */
  playwrightBrowser: 'auto' | 'chrome' | 'brave'
  /** Built-in browser profile controls. */
  browserDownloadPath: string
  browserAskWhereToSave: boolean
  browserFullCdpAccess: boolean
  browserAllowedSites: string[]
  browserBlockedSites: string[]
  /** User-renamed session titles, keyed by sessionId. */
  sessionTitles: Record<string, string>
  /** Default model for new chat sessions ('' = account/SDK default). */
  chatModel: string
  /** Default reasoning effort for chat sessions ('' = model default; 'off'|'low'|
   *  'medium'|'high'|'xhigh'|'max'). Subscription-served — no separate API billing. */
  chatEffort: string
  /** Last permission choice for Claude chat sessions. */
  chatPermissionMode: string
  /** Codex defaults are separate so switching providers never sends a Claude model id. */
  codexChatModel: string
  codexChatEffort: string
  codexServiceTier: string
  /** Last permission choice for Codex chat sessions. */
  codexPermissionMode: string
  /** How Codex handles a message sent while a turn is running. */
  followUpQueueMode: FollowUpQueueMode
  /** Per-session provider permission choice. */
  chatSessionModes: Record<string, string>
  /** Per-Codex-thread collaboration mode; independent from sandbox permissions. */
  chatSessionPlanModes: Record<string, boolean>
  /** Last-seen SDK slash commands, so the composer "/" menu survives a reload
   *  (they refresh from the next turn's init event). */
  chatSlashCommands: string[]
  /** Last-known context fill + cost per session, so the context meter survives a
   *  reload instead of showing 0% until the next turn. Keyed by sessionId. */
  chatContext: Record<string, { tokens: number; window: number; cost: number }>
  /** Chats dedicated to schedule setup/results; kept in the Scheduled sidebar bucket. */
  scheduledSessionIds: string[]
  /** Datadog API credentials (fallback to DD_API_KEY/DD_APP_KEY/DD_SITE env). */
  ddApiKey: string
  ddAppKey: string
  ddSite: string
  /** Absolute path to the Obsidian vault directory. */
  obsidianVault: string
  /** MongoDB connection string (fallback to MONGODB_URI env). Legacy single
   *  connection; kept as the default/fallback when mongoConnections is empty. */
  mongoUri: string
  /** Named MongoDB connections (e.g. read-only Prod + Local) to switch between. */
  mongoConnections: MongoConnection[]
  /** Inject the repo knowledge map into new agent sessions (when a map exists). */
  injectRepoMap: boolean
  /** Auto fast-forward repos/worktrees from their upstream on a schedule. */
  autoUpdateRepos: 'off' | 'hourly' | 'daily'
  /** Remove only provably safe worktrees belonging to inactive sessions. */
  autoCleanupWorktrees: 'off' | 'daily' | 'weekly'
  /** Last completed automatic or manual cleanup; used to catch up after restart. */
  lastWorktreeCleanupAt: number
  /** Native notifications. */
  notifyPrReview: boolean
  notifyPrMerged: boolean
  notifySessionResponse: boolean
  /** Which sound a notification plays: the WUPHFtree chime, the macOS default, or nothing. */
  notifySound: NotifySound
  /** Whole-app opacity, 0.6–1: drives the chrome glass and the terminal together. */
  appOpacity: number
  /** Default WorkOS environment a dev stack launches against. */
  workosEnv: 'dev' | 'prod'
  /** Default Mongo environment the server dev stack connects to. */
  mongoEnv: 'dev' | 'prod'
  /** A pixel-art desktop pet that roams the app. */
  petEnabled: boolean
  /** Which pet sprite is active (id from PETS). */
  petAvatar: string
}

export interface UpdateResult {
  repo: string
  branch: string
  status: 'updated' | 'skipped' | 'error'
  detail?: string
}

export interface AutoUpdateStatus {
  interval: 'off' | 'hourly' | 'daily'
  lastRunAt: number | null
  running: boolean
  results: UpdateResult[]
}

export interface WorktreeCleanupResult {
  sessionId: string
  branch: string | null
  worktrees: number
  status: 'cleaned' | 'skipped' | 'error'
  detail: string
}

export interface WorktreeCleanupEntry {
  repo: string
  path: string
  branch: string | null
  sessionId: string | null
  group: 'active' | 'archived' | 'unbound'
}

export interface WorktreeCleanupStatus {
  interval: AppSettings['autoCleanupWorktrees']
  lastRunAt: number | null
  running: boolean
  bindings: number
  worktrees: number
  entries: WorktreeCleanupEntry[]
  results: WorktreeCleanupResult[]
}

export interface MongoDatabase {
  name: string
  sizeOnDisk?: number
}

export interface MongoConnection {
  name: string
  uri: string
}

// ---- Repo knowledge graph ----

export interface RepoKnowledge {
  name: string
  path: string
  defaultBranch: string | null
  purpose: string
  stack: string
  keyPaths: string[]
  /** Names of other repos this one integrates with / depends on. */
  related: string[]
  summary: string
  updatedAt: number
  /** Whether the repo is actually present on this machine (else a ghost node). */
  present?: boolean
}

export interface ObsidianTheme {
  /** Active community theme name, or null if using the default. */
  name: string | null
  scheme: 'dark' | 'light'
  /** Raw theme.css (empty if default theme). */
  css: string
}

export interface ObsidianNote {
  /** Path relative to the vault root, e.g. "Work/Ideas.md". */
  path: string
  title: string
  folder: string
  mtime: number
}

export interface DatadogDashboard {
  id: string
  title: string
  url: string
  /** Custom (user-authored) dashboards have alphanumeric ids; built-ins are numeric. */
  custom: boolean
}

/** A PR that rode along in a deploy (resolved from the git compare range). */
export interface PrInRange {
  number: number
  title: string
  url: string
}

// ---- Agent browser ----

export interface AgentActivity {
  tool: string
  ok: boolean
  detail: string
  at: number
}

// ---- Per-session progress ----

export interface SessionTask {
  id: number
  subject: string
  description?: string
  status: 'pending' | 'in_progress' | 'completed'
}

export interface FileChange {
  path: string
  /** M modified, A added, D deleted, R renamed, ? untracked. */
  status: string
  additions: number
  deletions: number
  binary: boolean
}

// One file changed within a per-turn checkpoint. `path` is absolute (a turn can
// span multiple repos); `repo` is its git root.
export interface TurnDiffFile extends FileChange {
  repo: string
}

// What a single chat turn changed, from its git checkpoints (base→head snapshot
// diff). Attached to the turn's terminal assistant row.
export interface TurnDiffSummary {
  turnId: string
  files: TurnDiffFile[]
  /** True when the turn's checkpoint index no longer exists (e.g. it was captured
   *  before checkpoints became durable, or pruned) — lets the diff view show a
   *  "checkpoint unavailable" note instead of a misleading empty state. */
  missing?: boolean
}

/** The focused session's git state, for the Git dock's PR tab. */
export interface GitDockStatus {
  /** The repo the dock is acting on (absolute path), or null if none resolved. */
  repo: string | null
  branch: string
  /** Whether the branch has an upstream set (drives push -u vs push). */
  hasUpstream: boolean
  ahead: number
  behind: number
  /** Count of changed (tracked + untracked) files in the working tree. */
  changed: number
  /** The branch's PR, if one exists. */
  pr: { number: number; url: string; state: string; title: string; isDraft: boolean } | null
  /** True when this is the repo's default branch (main/master) — no PR/commit UI. */
  onDefault: boolean
}

/** Result of a git/gh write action from the dock. */
export interface GitDockResult {
  ok: boolean
  /** stdout on success, stderr/message on failure — shown to the user verbatim. */
  detail: string
}

/** One CI check on the branch's PR (from `gh pr checks`). */
export interface GitDockCheck {
  name: string
  /** SUCCESS | FAILURE | PENDING | SKIPPED | … (gh `state`). */
  state: string
  link?: string
}

/** One commit ahead of the base branch, for the mini-graph. */
export interface GitDockCommit {
  sha: string
  subject: string
  /** Relative author date, e.g. "2h ago". */
  when: string
}

export interface GitChanges {
  /** The base ref when in branch mode (e.g. origin/main), else null. */
  base: string | null
  files: FileChange[]
}

export interface BrowserHistoryEntry {
  url: string
  title: string
  visits: number
  last: number
}

export interface BrowserDownloadEntry {
  id: string
  filename: string
  path: string
  url: string
  state: 'progressing' | 'completed' | 'cancelled' | 'interrupted'
  receivedBytes: number
  totalBytes: number
  startedAt: number
}

export interface Bookmark {
  url: string
  title: string
}

/** Per-view navigation state pushed from main for a WebContentsView browser. */
export interface BrowserViewState {
  id: string
  url: string
  title: string
  canGoBack: boolean
  canGoForward: boolean
  loading: boolean
  webContentsId: number
  /** Favicon URL for the current page, if the page reported one. */
  favicon?: string
}

/** found-in-page result pushed from main for a browser view. */
export interface BrowserFindResult {
  id: string
  activeMatchOrdinal: number
  matches: number
}

/** A browser keyboard shortcut intercepted from a focused native page and
 *  forwarded to the renderer (the DOM can't see keys while the page has focus). */
export type BrowserShortcutAction =
  'find' | 'reload' | 'back' | 'forward' | 'focusAddress' | 'newTab' | 'closeTab'

export interface BrowserShortcut {
  id: string
  action: BrowserShortcutAction
}

export interface SessionRef {
  kind: 'pr' | 'issue'
  repo: string
  number: number
  url: string
  /** The issue/PR this session is about (anchored from the launch / first message). */
  primary?: boolean
  /** Current state from gh: OPEN | CLOSED | MERGED (filled by enrichLinks). */
  state?: string
  isDraft?: boolean
  reviewDecision?: string
  /** Project board Status single-select (e.g. "In Review"), if on a Projects v2 board. */
  boardStatus?: string
}

export interface SetupCheck {
  name: string
  ok: boolean
  required: boolean
  detail: string
  /** A shell command or instruction to satisfy this requirement. */
  fix?: string
}

// ---- Claude sidebar ----

export interface ClaudeSession {
  /** Provider that owns this session. Required for mixed-provider workspaces. */
  providerId: AgentProviderId
  sessionId: string
  /** Display title: ai-title line if present, else first user message (truncated). */
  title: string
  /** Real working directory from the JSONL `cwd` field (authoritative, unlike the slug). */
  cwd: string
  gitBranch: string | null
  /** ISO timestamp of the first line. */
  startedAt: string | null
  /** ISO timestamp / mtime of the last activity, for sorting. */
  lastActivityAt: string | null
  /** ms epoch from sessions/<pid>.json if this session is live, else null. */
  live: { pid: number; status: string } | null
  messageCount: number
  /** Claude Code permission mode: default | plan | auto | acceptEdits | bypassPermissions. */
  permissionMode: string | null
  /** One line of what this session last said, or the tool it's still waiting on —
   *  read from the transcript, so terminal panes and chat panes both have one. */
  note: string | null
  /** Mid-turn right now, from the transcript's own state machine (a tool still out, or
   *  a turn the agent hasn't answered). Not inferred from output timing. Only
   *  meaningful for a session whose process is still alive — a transcript records the
   *  past and cannot know the agent was killed mid-turn. */
  busy: boolean
  /** The pending tool is waiting on a HUMAN (a question, a plan approval) rather than
   *  running. Blocked, not working. */
  awaitingInput: boolean
  /** Provider-native archive state. Claude leaves this unset and uses pane activity. */
  archived?: boolean
  /** Codex child threads spawned by this session. They stay out of the top-level sidebar. */
  subagents?: CodexSubagent[]
}

export interface CodexSubagent {
  sessionId: string
  parentSessionId: string
  name: string
  nickname: string | null
  cwd: string
  startedAt: string | null
  lastActivityAt: string | null
  status: 'working' | 'done'
  note: string | null
}

export interface ClaudeProject {
  providerId: AgentProviderId
  /** Directory slug under ~/.claude/projects (lossy; key only). */
  slug: string
  /** Best-effort real path, resolved from session cwd fields. */
  path: string
  /** Last path segment for display. */
  name: string
  sessions: ClaudeSession[]
}

// ---- Worktrees / repos ----

export interface Worktree {
  path: string
  branch: string | null
  head: string | null
  isMain: boolean
  locked: boolean
}

export interface BranchInfo {
  name: string
  current: boolean
  isDefault: boolean
  /** Upstream remote branch was deleted (typically a merged PR). */
  gone: boolean
  /** Merged into origin/<default>. */
  merged: boolean
  upstream: string | null
  /** Checked out in a secondary worktree. Deleting it removes that worktree first. */
  worktree: boolean
  /** The secondary worktree's path, when `worktree` is true. */
  worktreePath?: string
}

// ---- Dev stack (approach A: run a repo's dev server from any worktree on its
// canonical port, one at a time, so cross-service URLs + auth keep working) ----
export interface DevService {
  /** Repo folder name this service belongs to (matches Repo.name). */
  repo: string
  /** Shell command that starts the dev server (run in the chosen worktree's cwd). */
  command: string
  /** Canonical port it binds — freed before (re)starting so ports never drift. */
  port: number
  /** URL to open in the Browser tab once it's up. */
  browserUrl?: string
  /** Extra env for the command (e.g. JAVA_HOME for a Gradle server). */
  env?: Record<string, string>
  /** Repo-owned lifecycle commands from .wuphftree/config.json. `command` mirrors dev. */
  commands?: {
    dev: string
    prod?: string
    test?: string
    build?: string
  }
  /** Browser entry point relative to either the direct or worktree-proxy origin. */
  preview?: {
    path?: string
    /** Values support ${env:NAME}, read from the selected repo env file. */
    query?: Record<string, string>
  }
}

/** A PR a session opened, from an authoritative `pr-link` transcript entry. */
export interface SessionPrLink {
  repo: string
  number: number
  url: string
}

/** What a session SHIPPED, split by what GitHub says became of each PR.
 *
 *  Past tense, and deliberately not interchangeable with SessionFeature: that one says
 *  where a session works NOW and may only come from its binding. Nothing here may be
 *  used to derive a branch, a repo list, a port or a dev server — history must never be
 *  able to make a row look live. Keeping them as separate types is the enforcement. */
export interface SessionShipped {
  merged: SessionRef[]
  closed: SessionRef[]
  open: SessionRef[]
}

/** One repo's state going into a shipped-session cleanup. */
export interface CleanupRepo {
  repo: string
  repoPath: string
  worktreePath: string | null
  /** The LIVE branch at the worktree, not the recorded one. */
  branch: string | null
  /** Uncommitted files that are meant to be uncommitted (env, IDE, local config).
   *  Discarded without a warning — flipping WorkOS dev/prod dirties these every time. */
  configFiles: string[]
  /** Uncommitted files that are NOT expected — real unfinished work. */
  sourceFiles: string[]
  /** Local tip differs from the merged PR's head: commits that never shipped. */
  aheadOfPr: boolean
  /** No merged PR was opened from this branch, so deleting it is unproven on PR
   *  evidence alone — see ownCommits for the other half of the test. */
  prUnknown: boolean
  /** Commits this branch has that the trunk doesn't. 0 = an empty scratch branch (a
   *  repo pulled in just to run the stack), so nothing is lost by deleting it.
   *  -1 = the probe failed, which counts as "has work". */
  ownCommits: number
  prNumber: number | null
  /** Another session is bound to this same branch. */
  otherSession: string | null
}

export interface CleanupPreflight {
  sessionId: string
  repos: CleanupRepo[]
  /** Reasons cleanup must not run at all. */
  blocked: string[]
  note?: string
}

/** Binds a session to a feature branch and the per-repo worktrees it works in, so
 *  everything (cwd, ports, dev server, browser, diff) derives from the session
 *  deterministically instead of being inferred from its cwd. Worktrees are added
 *  lazily as the session first uses each repo. The default branch (main/master) is
 *  never bound — it stays on canonical ports / the main checkout. */
/** One `!command` run: both streams and the exit code, all three shown as-is. */
export interface ShellRunResult {
  stdout: string
  stderr: string
  code: number
}

export interface SessionBinding {
  sessionId: string
  providerId?: AgentProviderId
  branch: string
  /** repo name → that repo's worktree path for this branch. Grows on demand. */
  worktrees: Record<string, string>
}

/** Request to create a bound session: a worktree per repo on one feature branch. */
export interface StartBoundInput {
  providerId: AgentProviderId
  /** Repo folder names under the code root (e.g. 'example_dashboard'). */
  repos: string[]
  /** Optional human name → feature/<slug>; blank → feature/wip-<id>. */
  name?: string
  /** Explicit branch override (wins over name). */
  branch?: string
}

/** Result of startBoundSession — the pinned id + the feature-dir cwd to launch in. */
export interface StartBoundResult {
  sessionId: string
  branch: string
  cwd: string
  worktrees: Record<string, string>
}

export interface DevStackEntry {
  profile?: 'dev' | 'prod'
  repo: string
  /** The worktree/checkout path this instance runs from (the per-instance key). */
  cwd: string
  /** Branch checked out in that worktree — ties same-branch services to one port set. */
  branch?: string
  port: number
  browserUrl?: string
  running: boolean
  /** The service port is accepting connections; false while the process boots. */
  ready: boolean
  pid?: number
  startedAt?: number
  /** WorkOS environment this stack was launched against, if chosen. */
  workos?: 'dev' | 'prod'
  /** Mongo environment (server only). */
  mongo?: 'dev' | 'prod'
}

export interface RepoBranchStatus {
  repo: string
  path: string
  defaultBranch: string
  currentBranch: string
  /** Commits local default is behind origin/default (0 = up to date). */
  defaultBehind: number
  branches: BranchInfo[]
}

export interface BranchDeleteResult {
  deleted: string[]
  failed: { name: string; error: string }[]
}

export interface Repo {
  name: string
  path: string
  /** owner/name parsed from the origin remote, if any. */
  nameWithOwner: string | null
  currentBranch: string | null
  /** Detected default branch (main/master), for branching new worktrees off. */
  defaultBranch: string | null
  worktrees: Worktree[]
}

// ---- Terminal ----

export interface TerminalSpawnOptions {
  cwd: string
  /** Agent that owns this terminal/session. Absent means a plain shell. */
  providerId?: AgentProviderId
  /** Durable provider session/thread id; avoids parsing it back out of a command. */
  sessionId?: string
  /** Optional command typed into the shell on start, e.g. "claude" or "claude --resume <id>". */
  initialCommand?: string
  /** Short label shown in the pane header; defaults to the cwd basename. */
  label?: string
  /** Composer text supplied when opening a purpose-built chat, such as schedule setup. */
  initialDraft?: string
  cols?: number
  rows?: number
}

export interface TerminalDataEvent {
  id: string
  data: string
}

export interface TerminalExitEvent {
  id: string
  exitCode: number
  signal?: number
}

// ---- Chat-mode sessions (spike) ----
// Normalized events from an agent run in headless streaming mode (claude
// `--output-format stream-json`), rendered as a chat instead of a raw terminal.
// The shape is agent-neutral so a future ACP-backed provider can emit the same.

/** An MCP server's connection state, from the SDK init message. */
export interface McpServerBrief {
  name: string
  /** 'connected' | 'failed' | 'needs-auth' | 'pending' | 'disabled' | … */
  status: string
}

export interface ClaudeBackgroundTask {
  taskId: string
  taskType: string
  description: string
}

export type ChatEvent =
  | {
      kind: 'session'
      sessionId: string
      model: string
      slashCommands?: string[]
      mcpServers?: McpServerBrief[]
    }
  | { kind: 'assistant_text'; text: string; providerTurnId?: string }
  /** Provider-native turn boundary. WUPHFtree keeps its local turn id for layout, but
   * lifecycle operations such as fork/revert must use this durable id. */
  | { kind: 'turn_started'; providerTurnId: string }
  | { kind: 'thinking'; text: string }
  | { kind: 'artifact'; artifact: ChatArtifact }
  | {
      kind: 'tool_use'
      id: string
      name: string
      input: unknown
      parentToolUseId?: string | null
      /** Edit/Write only: the file line the hunk starts at, so the diff can show real
       *  gutters. Resolved in main at emit time, while the file still holds
       *  `old_string` — the tool result is a bare confirmation and carries no offsets,
       *  and the renderer has no disk access to work it out later. */
      startLine?: number
    }
  | { kind: 'tool_result'; toolUseId: string; content: string; isError: boolean }
  | { kind: 'background_tasks_changed'; tasks: ClaudeBackgroundTask[] }
  /** Incremental output from a still-running tool (primarily Codex commands). */
  | { kind: 'tool_output'; toolUseId: string; content: string }
  | {
      kind: 'result'
      text: string
      isError: boolean
      costUsd?: number
      /** Tokens currently in context (input + cache) and the model's window. */
      contextTokens?: number
      contextWindow?: number
    }
  | {
      // The agent needs approval before running a tool (canUseTool). For
      // AskUserQuestion, `questions` carries the choices to present; otherwise
      // it's a plain allow/deny on `toolName`.
      kind: 'permission_request'
      requestId: string
      toolName: string
      /** Bridge-rendered prompt sentence, e.g. "Claude wants to read foo.txt". */
      title?: string
      input: unknown
      questions?: AskQuestion[]
      /** Native Codex approval category; absent for Claude's canUseTool bridge. */
      approvalType?:
        | 'command'
        | 'fileChange'
        | 'patch'
        | 'legacyCommand'
        | 'permissions'
        | 'elicitation'
        | 'question'
      /** Decisions advertised by App Server for this exact request. */
      availableDecisions?: unknown[]
    }
  | { kind: 'error'; message: string }
  // An API call failed with a retryable error and the CLI is backing off. The
  // terminal shows this as "529 Overloaded · Retrying in 3s · attempt 2/10"; without
  // it the chat pane just sits on the working label for minutes with no reason.
  | {
      kind: 'api_retry'
      attempt: number
      maxRetries: number
      delayMs: number
      /** HTTP status, or null for a connection error that never got a response. */
      status: number | null
      /** Short form for the row, e.g. "529 Overloaded" or "overloaded". */
      error: string
      /** The subagent whose request is retrying; absent for the main session. Streaks
       *  are tracked per source so a subagent's storm and the session's stay apart. */
      source?: string
    }
  // A message about the run rather than from the model: a tip, a warning, an
  // auto-mode denial, a compaction. The terminal renders these inline; the SDK sends
  // them as their own message types, which the chat backend used to drop.
  | { kind: 'notice'; level: 'info' | 'notice' | 'suggestion' | 'warning'; text: string }
  // Live turn counters for the working line — output tokens streamed so far and the
  // running thinking-token estimate, the terminal's "↓ 28.7k tokens · thinking".
  | { kind: 'usage'; outputTokens?: number; thinkingTokens?: number }
  | {
      kind: 'plan_update'
      explanation?: string
      plan: { step: string; status: 'pending' | 'inProgress' | 'completed' }[]
    }
  | { kind: 'session_title'; title: string }
  // A turn's git checkpoint diff summary, emitted when the turn settles.
  | { kind: 'turn_diff'; summary: TurnDiffSummary }
  | { kind: 'queue_changed' }
  | { kind: 'integrations_changed'; source: 'skills' | 'apps' }
  | { kind: 'done' }

// The permission_request event payload the main process retains for each blocked
// tool call, so a remounting pane can rehydrate the card it missed while unmounted.
export type PermissionRequestEvent = Extract<ChatEvent, { kind: 'permission_request' }>

// One AskUserQuestion clarification: a headed question with 2–4 choices.
export interface AskQuestion {
  id: string
  header: string
  question: string
  options: { label: string; description: string }[]
  multiSelect: boolean
}

// The renderer's answer to a permission_request, sent back to the agent.
export interface ChatPermissionDecision {
  behavior: 'allow' | 'deny'
  /** Native App Server decision. This distinguishes declining one action from
   *  cancelling the entire turn and supports session-scoped approvals. */
  approvalDecision?: 'accept' | 'acceptForSession' | 'decline' | 'cancel' | Record<string, unknown>
  scope?: 'turn' | 'session'
  /** AskUserQuestion only: { [questionText]: label } (multi-select comma-joined). */
  answers?: Record<string, string>
  /** ExitPlanMode only: which mode to continue in. The terminal offers the same
   *  choice on its plan prompt; without it, approving always meant acceptEdits. */
  mode?: 'auto' | 'acceptEdits' | 'default'
}

export interface CodexQueuedSubmission {
  id: string
  text: string
  clientUserMessageId: string
}

export type CodexReviewTarget =
  | { type: 'uncommittedChanges' }
  | { type: 'baseBranch'; branch: string }
  | { type: 'commit'; sha: string; title: string | null }
  | { type: 'custom'; instructions: string }

export interface ChatEventEnvelope {
  chatId: string
  event: ChatEvent
}

// Per-turn options from the composer controls, mapped to claude CLI flags.
export interface ChatSendOptions {
  providerId?: AgentProviderId
  /** --model alias/name (e.g. 'opus', 'sonnet'); omitted uses the session default. */
  model?: string
  /** Reasoning effort: '' = model default; 'off' disables thinking; 'low'|'medium'|
   *  'high'|'xhigh'|'max' enable adaptive thinking. Subscription-served, no API billing. */
  effort?: string
  /** Codex account/model service tier (for example fast); omitted uses its default. */
  serviceTier?: string
  /** --permission-mode (acceptEdits | bypassPermissions | plan | …). */
  permissionMode?: string
  /** Codex collaboration/plan mode; independent from permissionMode. */
  planMode?: boolean
  /** Renderer attachments preserved as typed Codex UserInput values where the
   *  App Server supports them. Claude continues to receive the folded prompt. */
  attachments?: Array<{
    kind: 'file' | 'image' | 'pr' | 'issue'
    path?: string
    repo?: string
    number?: number
    title?: string
    url?: string
  }>
  /** The reducer turnId this send creates (e.g. 'turn-3'); when set, the turn is
   *  checkpointed and a turn_diff is emitted on settle. Omitted for /compact,
   *  /clear and other non-file-changing commands. */
  turnId?: string
  /** Stable key for this session's checkpoint store — the pane's sessionId, which
   *  (unlike the SDK session_id captured mid-turn) is fixed for the pane's life,
   *  so the backend store and the card's lookups agree from turn 1. */
  checkpointKey?: string
  /** True on the FIRST turn of a not-yet-created session: pin the id via the SDK's
   *  sessionId (create) rather than `resume` (which errors — no conversation on
   *  disk yet). Established sessions resume normally. */
  newSession?: boolean
}

export interface AgentModelOption {
  catalogSource?: 'live' | 'bundled'
  value: string
  label: string
  description?: string
  efforts: string[]
  defaultEffort?: string
  isDefault?: boolean
  serviceTiers: { value: string; label: string; description?: string }[]
  defaultServiceTier?: string
  inputModalities?: string[]
  specialty?: string
  hidden?: boolean
  availabilityNote?: string
  supportsPersonality?: boolean
  multiAgentVersion?: string
  upgradeModel?: string
  retirementAt?: number
}

export interface AgentIntegrations {
  mcpServers: McpServerBrief[]
  skills: { name: string; description: string; path: string; enabled: boolean }[]
  apps: {
    id: string
    name: string
    description?: string
    iconUrl?: string
    iconUrlDark?: string
    enabled: boolean
    callable: boolean
  }[]
}

/** A native Codex App Server ThreadItem. Keep the complete protocol payload rather
 * than projecting it into WUPHFtree's smaller provider-neutral event union: new Codex
 * item fields then survive transcript persistence/replay even before WUPHFtree gives
 * them a specialized visual treatment. */
export type CodexThreadItem = { type: string; id: string; [key: string]: unknown }

// A session's prior conversation, read from its transcript so toggling an
// existing terminal session to chat shows its history (not just new turns).
export type TranscriptItem =
  | { role: 'user'; text: string }
  | { role: 'assistant'; text: string }
  | { role: 'artifact'; artifact: ChatArtifact }
  | { role: 'tool_use'; id: string; name: string; input: unknown }
  | { role: 'tool_result'; toolUseId: string; content: string; isError: boolean }
  | { role: 'codex_item'; item: CodexThreadItem }
  // An API error the CLI wrote into the transcript — replayed so a pane opened
  // after the fact shows the same failure the live stream would have.
  | { role: 'error'; text: string }
  | {
      role: 'api_retry'
      attempt: number
      maxRetries: number
      delayMs: number
      status: number | null
      error: string
    }

// ---- GitHub (gh CLI) ----

export interface GhLabel {
  name: string
  color: string
}

export interface GhIssue {
  number: number
  title: string
  state: string
  labels: GhLabel[]
  assignees: string[]
  updatedAt: string
  url: string
  milestone: string | null
}

// An issue assigned to the viewer, tagged with its Technology Pipeline board
// status (null when the issue isn't on the board). Powers the dock's "Mine" view.
export interface GhMyIssue {
  number: number
  title: string
  url: string
  state: string
  status: string | null
  labels: GhLabel[]
}

export interface GhMyIssues {
  /** Board Status option names in column order (e.g. Ready, In progress, …). */
  statusOrder: string[]
  issues: GhMyIssue[]
}

export interface GhIssueComment {
  author: string
  body: string
  createdAt: string
}

export interface GhIssueDetail {
  number: number
  title: string
  body: string
  state: string
  author: string
  labels: GhLabel[]
  assignees: string[]
  url: string
  createdAt: string
  milestone: string | null
  boardStatus: string | null
  comments: GhIssueComment[]
}

export interface GhIssueEdit {
  addLabels?: string[]
  removeLabels?: string[]
  addAssignees?: string[]
  removeAssignees?: string[]
  /** string = set milestone, null = remove, undefined = leave unchanged. */
  milestone?: string | null
}

export interface GhPullRequest {
  number: number
  title: string
  state: string
  isDraft: boolean
  headRefName: string
  reviewDecision: string | null
  /** Rolled-up CI state: SUCCESS | FAILURE | PENDING | null. */
  checksState: string | null
  /** The individual runs behind `checksState`, when the source fetched them.
   *  undefined = never asked (the review-requested search cannot return them);
   *  [] = asked, and this PR has no CI at all. */
  checks?: GitDockCheck[]
  author: string
  updatedAt: string
  url: string
  repo: string
  body?: string
  baseRefName?: string
  additions?: number
  deletions?: number
  commentsCount?: number
  comments?: GhIssueComment[]
  reviewers?: string[]
}

export interface GhProjectSummary {
  number: number
  title: string
  url: string
}

export interface GhProjectFieldOption {
  id: string
  name: string
}

export interface GhProjectField {
  id: string
  name: string
  options: GhProjectFieldOption[]
}

export interface GhProjectItem {
  /** ProjectV2 item node id (PVTI_…), used for field mutations. */
  id: string
  title: string
  type: 'Issue' | 'PullRequest' | 'DraftIssue'
  url: string | null
  repo: string | null
  assignees: string[]
  /** Single-select field values keyed by field display name (e.g. Status, Priority). */
  fieldValues: Record<string, string>
}

export interface GhProjectBoard {
  title: string
  number: number
  url: string
  projectId: string
  fields: GhProjectField[]
  items: GhProjectItem[]
}

export interface PrProjectStatus {
  projectId: string
  projectTitle: string
  itemId: string
  fieldId: string
  current: string | null
  currentOptionId: string | null
  options: { id: string; name: string }[]
}

export interface GreptileComment {
  author: string
  body: string
  path?: string
  line?: number
  url: string
}

export interface GreptileThread {
  /** GraphQL review-thread id (for resolve). */
  id: string
  isResolved: boolean
  /** databaseId of the first comment, for posting a reply (defer note). */
  replyToId: number | null
  comments: GreptileComment[]
}

export interface GreptileReview {
  /** Greptile's "Confidence Score: N/5" from the PR description, if present. */
  confidence: number | null
  /** The safe-to-merge summary following the score. */
  summary: string
  threads: GreptileThread[]
}

/** Lightweight "my activity" counters for the header bar (cached in main). */
export interface WeeklyStats {
  /** PRs I authored that merged since Monday. */
  merged: number
  /** My open PRs (org-wide). */
  open: number
  /** PRs awaiting my review. */
  toReview: number
}

// ---- Lifetime PR stats (right dock's Stats panel) ----

/** Replace this example owner with the GitHub organization used by your workspace. */
export const GH_STATS_OWNER = 'example-org'

/**
 * One week of commit activity on a repo's default branch, straight from GitHub's
 * contributor-stats API. `w` is the unix-**seconds** start of the week (Sunday, UTC).
 */
export interface GhCommitWeek {
  w: number
  /** Commits. */
  c: number
  /** Additions. */
  a: number
  /** Deletions. */
  d: number
}

/**
 * The user's commit history on one repo's default branch — the real history, after
 * squash. Distinct from anything derived from `GhStatPr`: a merged PR contributes
 * exactly one commit here however many it was written as, and direct pushes appear
 * here and nowhere else.
 */
export interface GhRepoCommitStats {
  /** owner/name. */
  repo: string
  /** Commits on the default branch. Equals the sum of `weeks[].c`. */
  commits: number
  additions: number
  deletions: number
  /** Weeks with any activity — all-zero weeks are dropped before this crosses IPC. */
  weeks: GhCommitWeek[]
}

/**
 * One authored PR, flattened for the stats panel. The whole history ships to the
 * renderer in one payload so the custom date range filters locally instead of
 * costing an API round-trip per adjustment.
 */
export interface GhStatPr {
  number: number
  /** Truncated — only ever shown for the single largest PR in a range. */
  title: string
  url: string
  /** owner/name. */
  repo: string
  bucket: 'merged' | 'closed' | 'open'
  additions: number
  deletions: number
  changedFiles: number
  commits: number
  createdAt: string
  /** The date this PR is counted by: merged→mergedAt, closed→closedAt, open→createdAt. */
  at: string
}

export interface GhStatsSnapshot {
  login: string
  prs: GhStatPr[]
  /** Per-repo commit history on the default branch, across every {@link GH_STATS_OWNER} repo. */
  commitStats: GhRepoCommitStats[]
  /**
   * Repos GitHub was still computing stats for, with no earlier figures to fall back
   * on — so they are missing from the commit totals entirely. The panel says so
   * rather than presenting a partial total as complete.
   */
  commitStatsPending: number
  /**
   * Repos GitHub was still computing, which are included using the *previous*
   * sweep's figures. Counted apart from `commitStatsPending` because "excluded" and
   * "included but stale" are opposite claims, and the panel makes both.
   */
  commitStatsStale: number
  /** Reviews left on other people's PRs. */
  reviewsGiven: number
  /** Epoch ms of the last successful fetch; 0 when nothing has ever been fetched. */
  fetchedAt: number
  /** A refresh is in flight — `prs` may be empty (cold) or stale (background refresh). */
  refreshing: boolean
  /** Pages fetched so far / expected, for the cold-load progress line. */
  progress: { done: number; total: number } | null
  /** Last refresh failure. A stale snapshot is still served alongside it. */
  error: string | null
}

export interface GhRateResource {
  remaining: number
  limit: number
  /** Reset time, unix epoch seconds. */
  reset: number
}

export interface GhRateLimit {
  graphql: GhRateResource
  core: GhRateResource
}

/** Thrown (as an Error message substring) when the gh token lacks read:project. */
export const GH_MISSING_PROJECT_SCOPE = 'GH_MISSING_PROJECT_SCOPE'

// ---- Agent state (pane-level, rolled up to tabs/sidebar) ----
/** What an agent pane is doing: waiting on you, running, finished, or idle. */
export type AgentState = 'idle' | 'working' | 'blocked' | 'done'

export interface TerminalStateEvent {
  id: string
  state: AgentState
}

/** A chat session's live agent state, pushed from main independent of any open
 *  pane — so the sidebar shows working/blocked even for a backgrounded session. */
export interface ChatStatusEvent {
  sessionId: string
  state: AgentState
  /** One line of what the session actually said or wants, for the sidebar row: the
   *  permission it's waiting on, or how the turn it just finished ended. A duration
   *  says a session has been blocked for 8 minutes; this says what it's blocked ON,
   *  which is the part that decides whether you open it now or later.
   *
   *  Only set on the transitions that have something to report. Undefined means "no
   *  change" — NOT "clear it" — so a note survives until the next thing to say. */
  note?: string
}

/** A provider-owned recurring task discovered from its on-disk schedule store. */
export interface ScheduledTask {
  id: string
  providerId: AgentProviderId
  name: string
  prompt: string
  status: 'active' | 'paused'
  /** Provider-native recurrence expression (currently RRULE or cron). */
  schedule: string
  /** Short, human-readable recurrence for the schedule page. */
  cadence: string
  cwd?: string
  source: 'codex' | 'claude' | 'wuphftree'
  updatedAt?: number
  nextRunAt?: number
  lastRunAt?: number
  model?: string
  reasoningEffort?: string
  notifications?: 'all' | 'failures' | 'none'
  /** Existing chat that owns this schedule and receives its results. */
  targetSessionId?: string
  /** True while WUPHFtree currently has an invocation of this task in flight. */
  running?: boolean
  runs: ScheduledRun[]
}

export interface ScheduledRun {
  id: string
  status: string
  title: string
  summary: string
  threadId?: string
  createdAt: number
  readAt?: number
}

export interface ScheduledTaskInput {
  providerId: AgentProviderId
  name: string
  prompt: string
  rrule: string
  cwd?: string
  model?: string
  reasoningEffort?: string
  notifications?: 'all' | 'failures' | 'none'
  targetSessionId?: string
}

/** A subagent spawned inside a session (claude's `Agent` tool). */
export interface SessionAgent {
  /** tool_use id — also the correlation key to its result. */
  id: string
  /** subagent_type, e.g. "Explore" | "general-purpose". */
  type: string
  description: string
  status: 'running' | 'done'
  /** The agent's returned output, once it finished. */
  result?: string
}

/** An element the user picked in a preview browser, to reference in chat. */
export interface PickedElement {
  selector: string
  text: string
  tag: string
  rect: { x: number; y: number; w: number; h: number }
  /** Inferred React source (dev builds only). */
  react: { fileName: string; line: number; column: number; component: string | null } | null
  url: string
  cancelled?: boolean
}

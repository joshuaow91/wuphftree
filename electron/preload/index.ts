import { homedir } from 'os'
import { contextBridge, ipcRenderer, webUtils } from 'electron'
// Exposes the `browserAction` bridge + registers the <browser-action-list> custom
// element (the extension toolbar). These use preload-context APIs (contextBridge/
// webFrame/ipcRenderer), so they MUST run here, not in the renderer.
import 'electron-chrome-extensions/preload'
import { injectBrowserAction } from 'electron-chrome-extensions/browser-action'
import { IPC } from '@shared/ipc'

try {
  injectBrowserAction()
} catch (e) {
  console.error('[extensions] toolbar inject failed:', (e as Error)?.message)
}
import type {
  AgentActivity,
  AgentInfo,
  AgentProviderId,
  AppSettings,
  AgentModelOption,
  AgentIntegrations,
  ChatEventEnvelope,
  ChatStatusEvent,
  ChatSendOptions,
  ChatPermissionDecision,
  ClaudeBackgroundTask,
  CodexQueuedSubmission,
  CodexReviewTarget,
  TranscriptItem,
  AutoUpdateStatus,
  BranchDeleteResult,
  BrowserHistoryEntry,
  BrowserDownloadEntry,
  PickedElement,
  BrowserViewState,
  BrowserFindResult,
  BrowserShortcut,
  RepoBranchStatus,
  ShellRunResult,
  ClaudeProject,
  GitChanges,
  GitDockStatus,
  GitDockResult,
  GitDockCheck,
  GitDockCommit,
  TurnDiffSummary,
  DevService,
  DevStackEntry,
  DatadogDashboard,
  GhIssue,
  GhIssueDetail,
  GhIssueEdit,
  GhRateLimit,
  GhStatsSnapshot,
  WeeklyStats,
  GreptileReview,
  PrInRange,
  PrProjectStatus,
  MongoDatabase,
  ObsidianNote,
  ObsidianTheme,
  PermissionRequestEvent,
  RepoKnowledge,
  SessionAgent,
  CleanupPreflight,
  SessionRef,
  SessionShipped,
  SessionTask,
  ScheduledTask,
  ScheduledTaskInput,
  SetupCheck,
  GhMyIssues,
  GhProjectBoard,
  GhProjectSummary,
  GhPullRequest,
  Repo,
  SessionBinding,
  StartBoundInput,
  StartBoundResult,
  TerminalDataEvent,
  TerminalExitEvent,
  TerminalStateEvent,
  TerminalSpawnOptions,
  Worktree,
  WorktreeCleanupResult,
  WorktreeCleanupStatus
} from '@shared/types'

/** Subscribe helper that returns an unsubscribe function. */
function on<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_e: Electron.IpcRendererEvent, payload: T): void => cb(payload)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const api = {
  claude: {
    getProjects: (): Promise<ClaudeProject[]> => ipcRenderer.invoke(IPC.claude.getProjects),
    deleteSession: (
      slug: string,
      sessionId: string,
      providerId?: string,
      discardLocalChanges = false
    ): Promise<void> =>
      ipcRenderer.invoke(
        IPC.claude.deleteSession,
        slug,
        sessionId,
        providerId,
        discardLocalChanges
      ),
    killSession: (sessionId: string): Promise<void> =>
      ipcRenderer.invoke(IPC.claude.killSession, sessionId),
    sessionTasks: (sessionId: string, providerId?: string): Promise<SessionTask[]> =>
      ipcRenderer.invoke(IPC.claude.sessionTasks, sessionId, providerId),
    sessionLinks: (sessionId: string, providerId?: string): Promise<SessionRef[]> =>
      ipcRenderer.invoke(IPC.claude.sessionLinks, sessionId, providerId),
    sessionShipped: (sessionId: string, providerId?: string): Promise<SessionShipped> =>
      ipcRenderer.invoke(IPC.claude.sessionShipped, sessionId, providerId),
    cleanupPreflight: (sessionId: string): Promise<CleanupPreflight> =>
      ipcRenderer.invoke(IPC.claude.cleanupPreflight, sessionId),
    sessionPlan: (sessionId: string, providerId?: string): Promise<string> =>
      ipcRenderer.invoke(IPC.claude.sessionPlan, sessionId, providerId),
    sessionPlanPath: (sessionId: string, providerId?: string): Promise<string | null> =>
      ipcRenderer.invoke(IPC.claude.sessionPlanPath, sessionId, providerId),
    sessionTranscript: (sessionId: string, providerId?: string): Promise<TranscriptItem[]> =>
      ipcRenderer.invoke(IPC.claude.sessionTranscript, sessionId, providerId),
    sessionAgents: (sessionId: string): Promise<SessionAgent[]> =>
      ipcRenderer.invoke(IPC.claude.sessionAgents, sessionId),
    sessionEditedFiles: (sessionId: string): Promise<string[]> =>
      ipcRenderer.invoke(IPC.claude.sessionEditedFiles, sessionId),
    onSidebarUpdate: (cb: (projects: ClaudeProject[]) => void) =>
      on<ClaudeProject[]>(IPC.claude.sidebarUpdate, cb)
  },
  sessionBinding: {
    get: (sessionId: string): Promise<SessionBinding | undefined> =>
      ipcRenderer.invoke(IPC.sessionBinding.get, sessionId),
    ensure: (sessionId: string, cwd: string): Promise<SessionBinding | undefined> =>
      ipcRenderer.invoke(IPC.sessionBinding.ensure, sessionId, cwd),
    all: (): Promise<SessionBinding[]> => ipcRenderer.invoke(IPC.sessionBinding.all),
    remove: (sessionId: string): Promise<void> =>
      ipcRenderer.invoke(IPC.sessionBinding.remove, sessionId),
    set: (binding: SessionBinding): Promise<SessionBinding> =>
      ipcRenderer.invoke(IPC.sessionBinding.set, binding),
    addWorktree: (
      sessionId: string,
      repo: string,
      worktreePath: string
    ): Promise<SessionBinding | undefined> =>
      ipcRenderer.invoke(IPC.sessionBinding.addWorktree, sessionId, repo, worktreePath)
  },
  session: {
    startBound: (input: StartBoundInput): Promise<StartBoundResult> =>
      ipcRenderer.invoke(IPC.session.startBound, input),
    addRepo: (
      sessionId: string,
      branch: string,
      repo: string,
      providerId?: AgentProviderId
    ): Promise<void> =>
      ipcRenderer.invoke(IPC.session.addRepo, sessionId, branch, repo, providerId),
    rekey: (fromSessionId: string, toSessionId: string): Promise<SessionBinding | undefined> =>
      ipcRenderer.invoke(IPC.session.rekey, fromSessionId, toSessionId)
  },
  shell: {
    run: (command: string, cwd: string): Promise<ShellRunResult> =>
      ipcRenderer.invoke(IPC.shell.run, command, cwd)
  },
  worktree: {
    listRepos: (): Promise<Repo[]> => ipcRenderer.invoke(IPC.worktree.listRepos),
    add: (repoPath: string, branch: string, fromRef?: string): Promise<Worktree> =>
      ipcRenderer.invoke(IPC.worktree.add, repoPath, branch, fromRef),
    remove: (repoPath: string, worktreePath: string, force?: boolean): Promise<void> =>
      ipcRenderer.invoke(IPC.worktree.remove, repoPath, worktreePath, force),
    branchOf: (cwd: string): Promise<string | null> =>
      ipcRenderer.invoke(IPC.worktree.branchOf, cwd),
    cleanupStatus: (): Promise<WorktreeCleanupStatus> =>
      ipcRenderer.invoke(IPC.worktree.cleanupStatus),
    cleanupRun: (): Promise<WorktreeCleanupResult[]> => ipcRenderer.invoke(IPC.worktree.cleanupRun),
    cleanupSession: (sessionId: string): Promise<WorktreeCleanupResult> =>
      ipcRenderer.invoke(IPC.worktree.cleanupSession, sessionId)
  },
  branch: {
    status: (repoPath: string, fetch?: boolean): Promise<RepoBranchStatus> =>
      ipcRenderer.invoke(IPC.branch.status, repoPath, fetch),
    pullDefault: (repoPath: string): Promise<void> =>
      ipcRenderer.invoke(IPC.branch.pullDefault, repoPath),
    checkout: (repoPath: string, branch: string): Promise<void> =>
      ipcRenderer.invoke(IPC.branch.checkout, repoPath, branch),
    delete: (repoPath: string, names: string[], force?: boolean): Promise<BranchDeleteResult> =>
      ipcRenderer.invoke(IPC.branch.delete, repoPath, names, force),
    behindCommits: (repoPath: string): Promise<GitDockCommit[]> =>
      ipcRenderer.invoke(IPC.branch.behindCommits, repoPath)
  },
  terminal: {
    create: (opts: TerminalSpawnOptions): Promise<string> =>
      ipcRenderer.invoke(IPC.terminal.create, opts),
    getBuffer: (id: string): Promise<string> => ipcRenderer.invoke(IPC.terminal.getBuffer, id),
    saveLayout: (json: string): Promise<void> => ipcRenderer.invoke(IPC.terminal.saveLayout, json),
    getLayout: (): Promise<string> => ipcRenderer.invoke(IPC.terminal.getLayout),
    sessionFor: (id: string): Promise<string | null> =>
      ipcRenderer.invoke(IPC.terminal.sessionFor, id),
    write: (id: string, data: string): void => {
      ipcRenderer.send(IPC.terminal.write, id, data)
    },
    resize: (id: string, cols: number, rows: number): void => {
      ipcRenderer.send(IPC.terminal.resize, id, cols, rows)
    },
    onState: (cb: (e: TerminalStateEvent) => void): (() => void) => {
      const h = (_e: unknown, ev: TerminalStateEvent): void => cb(ev)
      ipcRenderer.on(IPC.terminal.state, h)
      return () => ipcRenderer.removeListener(IPC.terminal.state, h)
    },
    kill: (id: string): void => {
      ipcRenderer.send(IPC.terminal.kill, id)
    },
    killAndWait: (id: string): Promise<void> => ipcRenderer.invoke(IPC.terminal.killAndWait, id),
    onData: (cb: (e: TerminalDataEvent) => void) => on<TerminalDataEvent>(IPC.terminal.data, cb),
    onExit: (cb: (e: TerminalExitEvent) => void) => on<TerminalExitEvent>(IPC.terminal.exit, cb)
  },
  chat: {
    send: (
      chatId: string,
      cwd: string,
      text: string,
      resumeId?: string,
      opts?: ChatSendOptions
    ): void => ipcRenderer.send(IPC.chat.send, chatId, cwd, text, resumeId, opts),
    interrupt: (chatId: string): void => ipcRenderer.send(IPC.chat.interrupt, chatId),
    /** Push into the RUNNING turn. false = no live session, so queue it instead. */
    steer: (chatId: string, text: string): Promise<boolean> =>
      ipcRenderer.invoke(IPC.chat.steer, chatId, text),
    end: (chatId: string): void => ipcRenderer.send(IPC.chat.end, chatId),
    handoff: (chatId: string): Promise<boolean> => ipcRenderer.invoke(IPC.chat.handoff, chatId),
    retryWriter: (chatId: string, threadId: string): Promise<void> =>
      ipcRenderer.invoke(IPC.chat.retryWriter, chatId, threadId),
    setModel: (chatId: string, model: string): void =>
      ipcRenderer.send(IPC.chat.setModel, chatId, model),
    setPermissionMode: (chatId: string, mode: string): void =>
      ipcRenderer.send(IPC.chat.setPermissionMode, chatId, mode),
    models: (providerId: AgentProviderId): Promise<AgentModelOption[]> =>
      ipcRenderer.invoke(IPC.chat.models, providerId),
    compact: (chatId: string, providerId: AgentProviderId, sessionId: string): Promise<void> =>
      ipcRenderer.invoke(IPC.chat.compact, chatId, providerId, sessionId),
    clear: (chatId: string, cwd: string, opts: ChatSendOptions): Promise<string> =>
      ipcRenderer.invoke(IPC.chat.clear, chatId, cwd, opts),
    integrations: (cwd: string, threadId?: string): Promise<AgentIntegrations> =>
      ipcRenderer.invoke(IPC.chat.integrations, cwd, threadId),
    respondPermission: (
      chatId: string,
      requestId: string,
      decision: ChatPermissionDecision
    ): void => ipcRenderer.send(IPC.chat.respondPermission, chatId, requestId, decision),
    outstandingPermissions: (chatId: string): Promise<PermissionRequestEvent[]> =>
      ipcRenderer.invoke(IPC.chat.outstandingPermissions, chatId),
    backgroundTasks: (chatId: string): Promise<ClaudeBackgroundTask[]> =>
      ipcRenderer.invoke(IPC.chat.backgroundTasks, chatId),
    queueList: (threadId: string): Promise<CodexQueuedSubmission[]> =>
      ipcRenderer.invoke(IPC.chat.queueList, threadId),
    queueAdd: (threadId: string, text: string): Promise<CodexQueuedSubmission> =>
      ipcRenderer.invoke(IPC.chat.queueAdd, threadId, text),
    queueUpdate: (threadId: string, id: string, text: string): Promise<void> =>
      ipcRenderer.invoke(IPC.chat.queueUpdate, threadId, id, text),
    queueDelete: (threadId: string, id: string): Promise<void> =>
      ipcRenderer.invoke(IPC.chat.queueDelete, threadId, id),
    queueReorder: (threadId: string, ids: string[]): Promise<void> =>
      ipcRenderer.invoke(IPC.chat.queueReorder, threadId, ids),
    queueStart: (chatId: string, threadId: string, id?: string): Promise<void> =>
      ipcRenderer.invoke(IPC.chat.queueStart, chatId, threadId, id),
    reviewStart: (chatId: string, threadId: string, target: CodexReviewTarget): Promise<string> =>
      ipcRenderer.invoke(IPC.chat.reviewStart, chatId, threadId, target),
    codexRequest: (method: string, params?: Record<string, unknown>): Promise<unknown> =>
      ipcRenderer.invoke(IPC.chat.codexRequest, method, params ?? {}),
    onEvent: (cb: (e: ChatEventEnvelope) => void) => on<ChatEventEnvelope>(IPC.chat.event, cb),
    onStatus: (cb: (e: ChatStatusEvent) => void) => on<ChatStatusEvent>(IPC.chat.status, cb),
    onOpenPane: (
      cb: (p: { sessionId: string; action: 'diff' | 'file' | 'browser'; file?: string }) => void
    ) => on(IPC.chat.openPane, cb)
  },
  github: {
    issues: (
      repo: string,
      state?: string,
      search?: string,
      limit?: number,
      assignee?: string
    ): Promise<GhIssue[]> =>
      ipcRenderer.invoke(IPC.github.issues, repo, state, search, limit, assignee),
    issueDetail: (repo: string, number: number): Promise<GhIssueDetail> =>
      ipcRenderer.invoke(IPC.github.issueDetail, repo, number),
    refTitle: (repo: string, number: number): Promise<string | null> =>
      ipcRenderer.invoke(IPC.github.refTitle, repo, number),
    addComment: (repo: string, number: number, body: string): Promise<void> =>
      ipcRenderer.invoke(IPC.github.addComment, repo, number, body),
    setIssueState: (repo: string, number: number, action: 'close' | 'reopen'): Promise<void> =>
      ipcRenderer.invoke(IPC.github.setIssueState, repo, number, action),
    fetchAsset: (url: string): Promise<string> => ipcRenderer.invoke(IPC.github.fetchAsset, url),
    rateLimit: (): Promise<GhRateLimit> => ipcRenderer.invoke(IPC.github.rateLimit),
    weeklyStats: (): Promise<WeeklyStats> => ipcRenderer.invoke(IPC.github.weeklyStats),
    stats: (force?: boolean): Promise<GhStatsSnapshot> =>
      ipcRenderer.invoke(IPC.github.stats, force),
    repoLabels: (repo: string): Promise<{ name: string; color: string }[]> =>
      ipcRenderer.invoke(IPC.github.repoLabels, repo),
    repoAssignees: (repo: string): Promise<string[]> =>
      ipcRenderer.invoke(IPC.github.repoAssignees, repo),
    repoMilestones: (repo: string): Promise<string[]> =>
      ipcRenderer.invoke(IPC.github.repoMilestones, repo),
    editIssue: (repo: string, number: number, patch: GhIssueEdit): Promise<void> =>
      ipcRenderer.invoke(IPC.github.editIssue, repo, number, patch),
    myPRs: (repo: string): Promise<GhPullRequest[]> => ipcRenderer.invoke(IPC.github.myPRs, repo),
    pr: (repo: string, number: number): Promise<GhPullRequest> =>
      ipcRenderer.invoke(IPC.github.pr, repo, number),
    myPRsAll: (force?: boolean): Promise<GhPullRequest[]> =>
      ipcRenderer.invoke(IPC.github.myPRsAll, force),
    mergedHeads: (): Promise<string[]> => ipcRenderer.invoke(IPC.github.mergedHeads),
    reviewPRs: (): Promise<GhPullRequest[]> => ipcRenderer.invoke(IPC.github.reviewPRs),
    myIssuesByStatus: (repo: string): Promise<GhMyIssues> =>
      ipcRenderer.invoke(IPC.github.myIssuesByStatus, repo),
    listProjects: (owner: string): Promise<GhProjectSummary[]> =>
      ipcRenderer.invoke(IPC.github.listProjects, owner),
    projectItems: (owner: string, number: number, force?: boolean): Promise<GhProjectBoard> =>
      ipcRenderer.invoke(IPC.github.projectItems, owner, number, force),
    setProjectField: (
      projectId: string,
      itemId: string,
      fieldId: string,
      optionId: string
    ): Promise<void> =>
      ipcRenderer.invoke(IPC.github.setProjectField, projectId, itemId, fieldId, optionId),
    enrichLinks: (refs: SessionRef[]): Promise<SessionRef[]> =>
      ipcRenderer.invoke(IPC.github.enrichLinks, refs),
    prStatus: (repo: string, number: number, kind: 'issue' | 'pr'): Promise<PrProjectStatus[]> =>
      ipcRenderer.invoke(IPC.github.prStatus, repo, number, kind),
    prGreptile: (repo: string, number: number): Promise<GreptileReview> =>
      ipcRenderer.invoke(IPC.github.prGreptile, repo, number),
    prDiff: (repo: string, number: number): Promise<string> =>
      ipcRenderer.invoke(IPC.github.prDiff, repo, number),
    editPr: (
      repo: string,
      number: number,
      patch: { title?: string; body?: string; addReviewer?: string; removeReviewer?: string }
    ): Promise<void> => ipcRenderer.invoke(IPC.github.editPr, repo, number, patch),
    setPrState: (
      repo: string,
      number: number,
      state: 'draft' | 'ready' | 'closed' | 'open'
    ): Promise<void> => ipcRenderer.invoke(IPC.github.setPrState, repo, number, state),
    resolveThread: (threadId: string): Promise<void> =>
      ipcRenderer.invoke(IPC.github.resolveThread, threadId),
    deferThread: (
      repo: string,
      prNumber: number,
      threadId: string,
      replyToId: number | null
    ): Promise<void> =>
      ipcRenderer.invoke(IPC.github.deferThread, repo, prNumber, threadId, replyToId),
    prsInRange: (repo: string, base: string, head: string): Promise<PrInRange[]> =>
      ipcRenderer.invoke(IPC.github.prsInRange, repo, base, head),
    prFiles: (repo: string, number: number): Promise<string[]> =>
      ipcRenderer.invoke(IPC.github.prFiles, repo, number)
  },
  browser: {
    onOpenTab: (cb: (payload: { url: string; sourceId: number }) => void) =>
      on<{ url: string; sourceId: number }>(IPC.browser.openTab, cb),
    recordVisit: (url: string, title: string): void => {
      ipcRenderer.send(IPC.browser.recordVisit, url, title)
    },
    suggest: (query: string): Promise<BrowserHistoryEntry[]> =>
      ipcRenderer.invoke(IPC.browser.suggest, query),
    history: (query = ''): Promise<BrowserHistoryEntry[]> =>
      ipcRenderer.invoke(IPC.browser.history, query),
    removeHistory: (url: string): Promise<void> =>
      ipcRenderer.invoke(IPC.browser.removeHistory, url),
    clearData: (
      types: Array<'cookies' | 'siteData' | 'cache' | 'downloads' | 'history'>
    ): Promise<void> => ipcRenderer.invoke(IPC.browser.clearData, types),
    downloads: (): Promise<BrowserDownloadEntry[]> => ipcRenderer.invoke(IPC.browser.downloads),
    showDownloads: (): Promise<void> => ipcRenderer.invoke(IPC.browser.showDownloads),
    showDownload: (path: string): Promise<void> =>
      ipcRenderer.invoke(IPC.browser.showDownload, path),
    importSession: (
      source: 'brave' | 'chrome',
      currentUrl?: string
    ): Promise<{ set: number; hosts: string[]; authCookies: string[] }> =>
      ipcRenderer.invoke(IPC.browser.importSession, source, currentUrl)
  },
  browserView: {
    create: (id: string, url: string, partition: string): Promise<number> =>
      ipcRenderer.invoke(IPC.browserView.create, id, url, partition),
    destroy: (id: string): Promise<void> => ipcRenderer.invoke(IPC.browserView.destroy, id),
    destroyPrefix: (prefix: string): Promise<void> =>
      ipcRenderer.invoke(IPC.browserView.destroyPrefix, prefix),
    setBounds: (
      id: string,
      bounds: { x: number; y: number; width: number; height: number }
    ): Promise<void> => ipcRenderer.invoke(IPC.browserView.setBounds, id, bounds),
    setVisible: (id: string, visible: boolean): Promise<void> =>
      ipcRenderer.invoke(IPC.browserView.setVisible, id, visible),
    loadURL: (id: string, url: string): Promise<void> =>
      ipcRenderer.invoke(IPC.browserView.loadURL, id, url),
    goBack: (id: string): Promise<void> => ipcRenderer.invoke(IPC.browserView.goBack, id),
    goForward: (id: string): Promise<void> => ipcRenderer.invoke(IPC.browserView.goForward, id),
    reload: (id: string): Promise<void> => ipcRenderer.invoke(IPC.browserView.reload, id),
    pickElement: (id: string): Promise<PickedElement | null> =>
      ipcRenderer.invoke(IPC.browserView.pickElement, id),
    stop: (id: string): Promise<void> => ipcRenderer.invoke(IPC.browserView.stop, id),
    find: (id: string, text: string, forward: boolean, findNext: boolean): Promise<void> =>
      ipcRenderer.invoke(IPC.browserView.find, id, text, forward, findNext),
    stopFind: (id: string): Promise<void> => ipcRenderer.invoke(IPC.browserView.stopFind, id),
    print: (id: string): Promise<void> => ipcRenderer.invoke(IPC.browserView.print, id),
    capture: (id: string): Promise<string | null> =>
      ipcRenderer.invoke(IPC.browserView.capture, id),
    snapshot: (id: string): Promise<string | null> =>
      ipcRenderer.invoke(IPC.browserView.snapshot, id),
    zoom: (id: string, action: 'in' | 'out' | 'reset'): Promise<number> =>
      ipcRenderer.invoke(IPC.browserView.zoom, id, action),
    zoomTo: (id: string, percent: number): Promise<number> =>
      ipcRenderer.invoke(IPC.browserView.zoomTo, id, percent),
    device: (
      id: string,
      options: { enabled: boolean; width: number; height: number; scale: number }
    ): Promise<void> => ipcRenderer.invoke(IPC.browserView.device, id, options),
    deviceState: (
      id: string
    ): Promise<{ enabled: boolean; width: number; height: number; scale: number }> =>
      ipcRenderer.invoke(IPC.browserView.deviceState, id),
    openDevTools: (id: string): Promise<void> =>
      ipcRenderer.invoke(IPC.browserView.openDevTools, id),
    onState: (cb: (s: BrowserViewState) => void): (() => void) => on(IPC.browserView.state, cb),
    onFindResult: (cb: (r: BrowserFindResult) => void): (() => void) =>
      on(IPC.browserView.findResult, cb),
    onShortcut: (cb: (s: BrowserShortcut) => void): (() => void) => on(IPC.browserView.shortcut, cb)
  },
  agent: {
    setTarget: (webContentsId: number | null): Promise<void> =>
      ipcRenderer.invoke(IPC.agent.setTarget, webContentsId),
    connectClaude: (): Promise<{ ok: boolean; message: string }> =>
      ipcRenderer.invoke(IPC.agent.connectClaude),
    checkConnected: (): Promise<boolean> => ipcRenderer.invoke(IPC.agent.checkConnected),
    info: (): Promise<AgentInfo> => ipcRenderer.invoke(IPC.agent.info),
    list: (): Promise<(AgentInfo & { installed: boolean })[]> => ipcRenderer.invoke(IPC.agent.list),
    command: (opts: {
      providerId?: string
      resumeId?: string
      sessionId?: string
      mapFile?: string
      prompt?: string
      plan?: boolean
    }): Promise<string> => ipcRenderer.invoke(IPC.agent.command, opts),
    createSession: (providerId: string, cwd: string): Promise<string> =>
      ipcRenderer.invoke(IPC.agent.createSession, providerId, cwd),
    configurePlaywright: (
      browser: 'auto' | 'chrome' | 'brave'
    ): Promise<{ ok: boolean; message: string }> =>
      ipcRenderer.invoke(IPC.agent.configurePlaywright, browser),
    loginMcp: (name: string): Promise<{ ok: boolean; message: string }> =>
      ipcRenderer.invoke(IPC.agent.loginMcp, name),
    authStatus: (): Promise<import('@shared/types').ProviderAuthStatus[]> =>
      ipcRenderer.invoke(IPC.agent.authStatus),
    usage: (
      providerId: import('@shared/types').AgentProviderId
    ): Promise<import('@shared/types').ProviderUsage> =>
      ipcRenderer.invoke(IPC.agent.usage, providerId),
    consumeCodexReset: (): Promise<string> => ipcRenderer.invoke(IPC.agent.consumeCodexReset),
    checkUpdate: (
      providerId: import('@shared/types').AgentProviderId,
      force = false
    ): Promise<import('@shared/types').ProviderUpdateStatus> =>
      ipcRenderer.invoke(IPC.agent.checkUpdate, providerId, force),
    installUpdate: (
      providerId: import('@shared/types').AgentProviderId
    ): Promise<import('@shared/types').ProviderUpdateStatus> =>
      ipcRenderer.invoke(IPC.agent.installUpdate, providerId),
    reauthenticate: (
      providerId: import('@shared/types').AgentProviderId
    ): Promise<{ ok: boolean; message: string }> =>
      ipcRenderer.invoke(IPC.agent.reauthenticate, providerId),
    onActivity: (cb: (a: AgentActivity) => void) => on<AgentActivity>(IPC.agent.activity, cb)
  },
  devtools: {
    attach: (targetId: number, devtoolsId: number): Promise<void> =>
      ipcRenderer.invoke(IPC.devtools.attach, targetId, devtoolsId),
    detach: (targetId: number): Promise<void> => ipcRenderer.invoke(IPC.devtools.detach, targetId)
  },
  settings: {
    get: (): Promise<AppSettings> => ipcRenderer.invoke(IPC.settings.get),
    set: (patch: Partial<AppSettings>): Promise<AppSettings> =>
      ipcRenderer.invoke(IPC.settings.set, patch)
  },
  scheduled: {
    list: (): Promise<ScheduledTask[]> => ipcRenderer.invoke(IPC.scheduled.list),
    create: (input: ScheduledTaskInput): Promise<ScheduledTask> =>
      ipcRenderer.invoke(IPC.scheduled.create, input),
    setStatus: (
      providerId: AgentProviderId,
      id: string,
      status: 'active' | 'paused'
    ): Promise<void> => ipcRenderer.invoke(IPC.scheduled.setStatus, providerId, id, status),
    runNow: (providerId: AgentProviderId, id: string): Promise<void> =>
      ipcRenderer.invoke(IPC.scheduled.runNow, providerId, id),
    delete: (providerId: AgentProviderId, id: string): Promise<void> =>
      ipcRenderer.invoke(IPC.scheduled.delete, providerId, id)
  },
  datadog: {
    listDashboards: (): Promise<DatadogDashboard[]> =>
      ipcRenderer.invoke(IPC.datadog.listDashboards)
  },
  obsidian: {
    toggleWindow: (): Promise<void> => ipcRenderer.invoke(IPC.obsidian.toggleWindow),
    hideWindow: (): Promise<void> => ipcRenderer.invoke(IPC.obsidian.hideWindow),
    windowOpen: (): Promise<boolean> => ipcRenderer.invoke(IPC.obsidian.windowOpen),
    onWindowChanged: (cb: (open: boolean) => void) => on<boolean>(IPC.obsidian.windowChanged, cb),
    listNotes: (): Promise<ObsidianNote[]> => ipcRenderer.invoke(IPC.obsidian.listNotes),
    readNote: (path: string): Promise<string> => ipcRenderer.invoke(IPC.obsidian.readNote, path),
    saveNote: (path: string, content: string): Promise<void> =>
      ipcRenderer.invoke(IPC.obsidian.saveNote, path, content),
    createNote: (name: string): Promise<string> =>
      ipcRenderer.invoke(IPC.obsidian.createNote, name),
    deleteNote: (path: string): Promise<void> => ipcRenderer.invoke(IPC.obsidian.deleteNote, path),
    renameNote: (path: string, newName: string): Promise<string> =>
      ipcRenderer.invoke(IPC.obsidian.renameNote, path, newName),
    theme: (): Promise<ObsidianTheme> => ipcRenderer.invoke(IPC.obsidian.theme)
  },
  mermaid: {
    onRender: (cb: (code: string) => void) => on<string>(IPC.mermaid.render, cb),
    generate: (prompt: string): Promise<string> => ipcRenderer.invoke(IPC.mermaid.generate, prompt)
  },
  mongo: {
    listDatabases: (conn?: string): Promise<MongoDatabase[]> =>
      ipcRenderer.invoke(IPC.mongo.listDatabases, conn),
    listCollections: (conn: string | undefined, db: string): Promise<string[]> =>
      ipcRenderer.invoke(IPC.mongo.listCollections, conn, db),
    run: (
      conn: string | undefined,
      db: string,
      coll: string,
      operation: 'find' | 'aggregate',
      query: string,
      limit: number
    ): Promise<unknown[]> =>
      ipcRenderer.invoke(IPC.mongo.run, conn, db, coll, operation, query, limit),
    aiQuery: (conn: string | undefined, db: string, prompt: string): Promise<string> =>
      ipcRenderer.invoke(IPC.mongo.aiQuery, conn, db, prompt)
  },
  autoUpdate: {
    status: (): Promise<AutoUpdateStatus> => ipcRenderer.invoke(IPC.autoUpdate.status),
    runNow: (): Promise<unknown> => ipcRenderer.invoke(IPC.autoUpdate.runNow)
  },
  diff: {
    changes: (path: string, branchMode: boolean, ref?: string): Promise<GitChanges> =>
      ipcRenderer.invoke(IPC.diff.changes, path, branchMode, ref),
    fileDiff: (
      path: string,
      file: string,
      branchMode: boolean,
      ref?: string,
      ignoreWs?: boolean,
      fullFiles?: boolean
    ): Promise<string> =>
      ipcRenderer.invoke(IPC.diff.fileDiff, path, file, branchMode, ref, ignoreWs, fullFiles),
    // Per-turn checkpoint diff: `key` is the session id, `turnId` the reducer's
    // turn (e.g. 'turn-3'); `file` is an absolute path.
    latestTurnChanges: (key: string): Promise<TurnDiffSummary | null> =>
      ipcRenderer.invoke(IPC.diff.latestTurnChanges, key),
    turnChanges: (key: string, turnId: string): Promise<TurnDiffSummary> =>
      ipcRenderer.invoke(IPC.diff.turnChanges, key, turnId),
    turnFileDiff: (
      key: string,
      turnId: string,
      file: string,
      fullFiles?: boolean
    ): Promise<string> => ipcRenderer.invoke(IPC.diff.turnFileDiff, key, turnId, file, fullFiles),
    revertTurn: (key: string, turnId: string): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke(IPC.diff.revertTurn, key, turnId)
  },
  gitdock: {
    status: (repo: string | null): Promise<GitDockStatus> =>
      ipcRenderer.invoke(IPC.gitdock.status, repo),
    commit: (repo: string, message: string, files?: string[]): Promise<GitDockResult> =>
      ipcRenderer.invoke(IPC.gitdock.commit, repo, message, files),
    push: (repo: string): Promise<GitDockResult> => ipcRenderer.invoke(IPC.gitdock.push, repo),
    pull: (repo: string): Promise<GitDockResult> => ipcRenderer.invoke(IPC.gitdock.pull, repo),
    createPr: (repo: string, title: string, body: string): Promise<GitDockResult> =>
      ipcRenderer.invoke(IPC.gitdock.createPr, repo, title, body),
    merge: (
      repo: string,
      number: number,
      method?: 'squash' | 'merge' | 'rebase'
    ): Promise<GitDockResult> => ipcRenderer.invoke(IPC.gitdock.merge, repo, number, method),
    createBranch: (repo: string, name: string): Promise<GitDockResult> =>
      ipcRenderer.invoke(IPC.gitdock.createBranch, repo, name),
    aiMessage: (repo: string, kind: 'commit' | 'pr'): Promise<string> =>
      ipcRenderer.invoke(IPC.gitdock.aiMessage, repo, kind),
    checks: (repo: string): Promise<GitDockCheck[]> => ipcRenderer.invoke(IPC.gitdock.checks, repo),
    commits: (repo: string): Promise<GitDockCommit[]> =>
      ipcRenderer.invoke(IPC.gitdock.commits, repo),
    sessionRepos: (sessionId: string): Promise<string[]> =>
      ipcRenderer.invoke(IPC.gitdock.sessionRepos, sessionId),
    dirtyRepos: (cwd: string): Promise<string[]> => ipcRenderer.invoke(IPC.gitdock.dirtyRepos, cwd)
  },
  devstack: {
    services: (): Promise<DevService[]> => ipcRenderer.invoke(IPC.devstack.services),
    configured: (cwd: string): Promise<boolean> => ipcRenderer.invoke(IPC.devstack.configured, cwd),
    state: (): Promise<DevStackEntry[]> => ipcRenderer.invoke(IPC.devstack.state),
    activate: (
      repo: string,
      cwd: string,
      env?: { profile?: 'dev' | 'prod'; workos?: 'dev' | 'prod'; mongo?: 'dev' | 'prod' }
    ): Promise<DevStackEntry[]> => ipcRenderer.invoke(IPC.devstack.activate, repo, cwd, env),
    stop: (cwd: string): Promise<DevStackEntry[]> => ipcRenderer.invoke(IPC.devstack.stop, cwd),
    logs: (cwd: string): Promise<string> => ipcRenderer.invoke(IPC.devstack.logs, cwd),
    onStatus: (cb: (state: DevStackEntry[]) => void): (() => void) => {
      const h = (_e: unknown, state: DevStackEntry[]): void => cb(state)
      ipcRenderer.on(IPC.devstack.status, h)
      return () => ipcRenderer.removeListener(IPC.devstack.status, h)
    }
  },
  knowledge: {
    get: (): Promise<RepoKnowledge[]> => ipcRenderer.invoke(IPC.knowledge.get),
    setRelated: (repoPath: string, related: string[]): Promise<RepoKnowledge[]> =>
      ipcRenderer.invoke(IPC.knowledge.setRelated, repoPath, related),
    detectConnections: (): Promise<RepoKnowledge[]> =>
      ipcRenderer.invoke(IPC.knowledge.detectConnections),
    generate: (repoPath: string): Promise<RepoKnowledge> =>
      ipcRenderer.invoke(IPC.knowledge.generate, repoPath),
    mapInfo: (): Promise<{ path: string; available: boolean }> =>
      ipcRenderer.invoke(IPC.knowledge.mapInfo)
  },
  system: {
    homeDir: homedir(),
    writeClipboard: (text: string): Promise<void> =>
      ipcRenderer.invoke(IPC.system.writeClipboard, text),
    openExternal: (url: string): Promise<void> => ipcRenderer.invoke(IPC.system.openExternal, url),
    openInEditor: (repoPath: string): Promise<void> =>
      ipcRenderer.invoke(IPC.system.openInEditor, repoPath),
    openPathWith: (path: string, app: string): Promise<void> =>
      ipcRenderer.invoke(IPC.system.openPathWith, path, app),
    openPathDefault: (path: string): Promise<void> =>
      ipcRenderer.invoke(IPC.system.openPathDefault, path),
    appIcon: (app: string): Promise<string | null> => ipcRenderer.invoke(IPC.system.appIcon, app),
    openFileOnGitHub: (path: string): Promise<void> =>
      ipcRenderer.invoke(IPC.system.openFileOnGitHub, path),
    saveFileAs: (path: string): Promise<string | null> =>
      ipcRenderer.invoke(IPC.system.saveFileAs, path),
    revealPath: (path: string): Promise<void> => ipcRenderer.invoke(IPC.system.revealPath, path),
    openInBrave: (url: string): Promise<void> => ipcRenderer.invoke(IPC.system.openInBrave, url),
    openInChrome: (url: string): Promise<void> => ipcRenderer.invoke(IPC.system.openInChrome, url),
    pickDirectory: (defaultPath?: string): Promise<string | null> =>
      ipcRenderer.invoke(IPC.system.pickDirectory, defaultPath),
    pickFiles: (imagesOnly?: boolean): Promise<string[]> =>
      ipcRenderer.invoke(IPC.system.pickFiles, imagesOnly),
    saveTempImage: (dataUrl: string): Promise<string | null> =>
      ipcRenderer.invoke(IPC.system.saveTempImage, dataUrl),
    listFiles: (cwd: string): Promise<string[]> => ipcRenderer.invoke(IPC.system.listFiles, cwd),
    readTextFile: (root: string, path: string): Promise<string | null> =>
      ipcRenderer.invoke(IPC.system.readTextFile, root, path),
    readFileDataUrl: (path: string): Promise<string | null> =>
      ipcRenderer.invoke(IPC.system.readFileDataUrl, path),
    readPreviewDataUrl: (path: string): Promise<string | null> =>
      ipcRenderer.invoke(IPC.system.readPreviewDataUrl, path),
    checkSetup: (): Promise<SetupCheck[]> => ipcRenderer.invoke(IPC.system.checkSetup),
    notify: (title: string, body: string): Promise<void> =>
      ipcRenderer.invoke(IPC.system.notify, title, body),
    playNotifySound: (): Promise<void> => ipcRenderer.invoke(IPC.system.playNotifySound),
    setAppearance: (dark: boolean): Promise<void> =>
      ipcRenderer.invoke(IPC.system.setAppearance, dark),
    // Electron 33 removed File.path; webUtils returns the on-disk path of a
    // dropped file (empty for blobs with no backing file).
    getDroppedPath: (file: File): string => webUtils.getPathForFile(file)
  },
  menu: {
    // A native menu item was clicked — the payload is a shortcut-registry id.
    onAction: (cb: (id: string) => void): (() => void) => on<string>(IPC.menu.action, cb)
  }
}

export type HarnessApi = typeof api

contextBridge.exposeInMainWorld('api', api)

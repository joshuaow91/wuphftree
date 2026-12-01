import { useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import {
  useSessionPaneState,
  workspaceStorageKey,
  workspaceView,
  workspaceTab,
  browserTabs
} from './useSessionPaneState'
import type { TerminalSpawnOptions, DevStackEntry, Repo, ChatArtifact } from '@shared/types'
import { IconButton } from '../components/Button'
import { sessionAlerts, useSessionAlerts } from '../lib/sessionAlerts'
import { useAgentStates } from '../lib/agentStates'
import { focusTerminal } from '../lib/terminalFocus'
import { TerminalPane } from './TerminalPane'
import { TermSidebar } from './TermSidebar'
import { BrowserView } from './BrowserView'
import { LogsPanel } from './LogsPanel'
import { LogsRepoTabs } from './LogsRepoTabs'
import { ChatPane } from '../chat/ChatPane'
import { GitDock } from './GitDock'
import { settingsStore, useSettings } from '../lib/settingsStore'
import { useFlatSessions } from '../sidebar/useFlatSessions'
import { useRepos } from '../sidebar/useRepos'
import { Icon } from '../components/Icon'
import { Tooltip } from '../components/Tooltip'
import { AgentLogo } from '../app/BrandLogos'
import { pickBus } from '../lib/pickBus'
import { resolveSessionContext } from '../lib/resolveSessionContext'
import { startDragResize } from '../lib/dragResize'
import { diffBus } from '../lib/diffBus'
import { previewBus } from '../lib/previewBus'
import { waitForReadyDevStack } from '../lib/devStackReadiness'
import { artifactBus } from '../lib/artifactBus'
import { DiffPanel } from '../diff/DiffPanel'
import { DiffRepoTabs } from '../diff/DiffRepoTabs'
import { ChatMarkdown } from '../chat/ChatMarkdown'
import { workspaceBus } from '../lib/workspaceBus'
import { summaryBus } from '../lib/summaryBus'
import { NotesToggle } from '../obsidian/NotesToggle'
import { fileBus } from '../lib/fileBus'
import { sourceBus } from '../lib/sourceBus'
import { FilesWorkspace, type FilesWorkspaceRoot } from './FilesWorkspace'
import { BrowserWorkspace, type BrowserTab } from './BrowserWorkspace'
import { ContextMenu, type ContextMenuItem } from '../components/ContextMenu'
import { normalizeInput } from '../lib/url'
import { useTabSlideAnimation } from '../lib/useTabSlideAnimation'
import { WorkspaceTab } from '../components/WorkspaceTab'
import { Dropdown } from '../components/Dropdown'
import {
  ArtifactPreview,
  artifactFilePath,
  destroyArtifactPreviews,
  hideArtifactPreviews,
  updateArtifactSessionOwner
} from './ArtifactPreview'
import { BrowserTabStore } from './BrowserTabStore'
import { alertDialog } from '../components/Confirm'
import { SideTerminalStore } from './SideTerminalStore'
import { subagentBus } from '../lib/subagentBus'
import { SubagentsWorkspace } from './SubagentsWorkspace'

export type Layout = 'cols' | 'rows' | 'grid' | 'mainGrid'

export interface Pane {
  paneId: number
  terminalId: string
  opts: TerminalSpawnOptions
  providerId?: 'claude' | 'codex'
  sessionId?: string
  /** When set, this pane is a browser rather than a terminal. */
  browserUrl?: string
  /** When set, this pane is a standalone diff view for this repo path (split out of a
   *  session's Diff tab) rather than a terminal. */
  diffPath?: string
  /** The session a split-out Diff came FROM. Lookup only — a companion pane still
   *  owns no agent; this just lets the diff know which repos the work spans. */
  diffSessionId?: string
  /** When set, this pane is a standalone dev-logs view (split out of a session's Logs
   *  tab), scoped to this session's stack(s) — rather than a terminal. */
  logsSessionId?: string
  /** When set, this pane is a standalone Git view (split out of a session's Git tab)
   *  for that session's repos — rather than a terminal. */
  gitSessionId?: string
}

function SessionFilesWorkspace({
  sessionId,
  cwd,
  selectedPath,
  selectedLine,
  persistenceKey
}: {
  sessionId?: string
  cwd: string
  selectedPath?: string
  selectedLine?: number
  persistenceKey?: string
}) {
  const [boundRoots, setBoundRoots] = useState<FilesWorkspaceRoot[]>([])
  useEffect(() => {
    let active = true
    if (!sessionId) {
      setBoundRoots([])
      return
    }
    void window.api.sessionBinding
      .ensure(sessionId, cwd)
      .then((binding) => {
        if (!active) return
        setBoundRoots(
          binding ? Object.entries(binding.worktrees).map(([name, path]) => ({ name, path })) : []
        )
      })
      .catch((error) => {
        console.warn(`Could not resolve bound repositories for ${sessionId}`, error)
        if (active) setBoundRoots([])
      })
    return () => {
      active = false
    }
  }, [cwd, sessionId])
  return (
    <FilesWorkspace
      key={persistenceKey ?? sessionId ?? cwd}
      persistenceKey={persistenceKey}
      cwd={cwd}
      roots={boundRoots.length ? boundRoots : undefined}
      selectedPath={selectedPath}
      selectedLine={selectedLine}
    />
  )
}

function basename(p: string): string {
  return p.split('/').filter(Boolean).pop() ?? p
}

function targetProvider(pane: Pane): 'claude' | 'codex' {
  return (pane.providerId ?? pane.opts.providerId) === 'codex' ? 'claude' : 'codex'
}

function ArtifactWorkspaceView({
  artifact,
  isPlan,
  active,
  pane,
  artifacts,
  onArtifactSelect,
  copiedArtifactId,
  setCopiedArtifactId
}: {
  artifact: ChatArtifact
  isPlan: boolean
  active: boolean
  pane: Pane
  artifacts?: ChatArtifact[]
  onArtifactSelect?: (id: string) => void
  copiedArtifactId: string | null
  setCopiedArtifactId: (id: string | null) => void
}): JSX.Element {
  return (
    <div
      className={`pane-side-workspace-view pane-artifact-workspace${active ? ' is-active' : ''}`}
    >
      {artifacts && artifacts.length > 1 && onArtifactSelect && (
        <div className="pane-artifact-switcher">
          <Dropdown
            value={artifact.id}
            options={artifacts.map((item) => ({
              value: item.id,
              label: item.title,
              sublabel: item.description
            }))}
            onChange={onArtifactSelect}
            minWidth={230}
          />
        </div>
      )}
      {artifact.content ? (
        <div className="pane-artifact-document">
          <div className="pane-artifact-document-inner">
            <div className="pane-artifact-actions">
              {isPlan && (
                <button
                  className="pane-artifact-review"
                  title={`Open a new ${targetProvider(pane) === 'codex' ? 'Codex' : 'Claude'} session to review this plan`}
                  onClick={() => {
                    workspaceBus
                      .act()
                      ?.reviewPlan(targetProvider(pane), pane.opts.cwd, artifact.content ?? '')
                  }}
                >
                  <AgentLogo providerId={targetProvider(pane)} size={14} />
                  <span>Review with {targetProvider(pane) === 'codex' ? 'Codex' : 'Claude'}</span>
                </button>
              )}
              <button
                className="pane-artifact-action"
                title="Copy as Markdown"
                aria-label="Copy as Markdown"
                onClick={() => {
                  void window.api.system.writeClipboard(artifact.content ?? '').then(() => {
                    setCopiedArtifactId(artifact.id)
                    setTimeout(() => setCopiedArtifactId(null), 1200)
                  })
                }}
              >
                <Icon name={copiedArtifactId === artifact.id ? 'check' : 'copy'} size={15} />
              </button>
              <button
                className="pane-artifact-action"
                title="Reveal source in Finder"
                aria-label="Reveal source in Finder"
                onClick={() => {
                  const directPath = artifactFilePath(artifact.uri)
                  if (directPath) {
                    void window.api.system.revealPath(directPath)
                    return
                  }
                  if (pane.sessionId && isPlan) {
                    void window.api.claude
                      .sessionPlanPath(pane.sessionId, pane.providerId ?? pane.opts.providerId)
                      .then((path) => {
                        if (path) return window.api.system.revealPath(path)
                      })
                  }
                }}
              >
                <Icon name="folder" size={15} />
              </button>
            </div>
            <ChatMarkdown text={artifact.content} />
          </div>
        </div>
      ) : (
        <ArtifactPreview artifact={artifact} paneId={pane.paneId} active={active} />
      )}
    </div>
  )
}

function HeaderOverflowLabel({ children }: { children: string }): JSX.Element {
  const viewportRef = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    const viewport = viewportRef.current
    const text = viewport?.firstElementChild as HTMLElement | null
    if (!viewport || !text) return
    const measure = (): void => {
      const distance = Math.max(0, text.scrollWidth - viewport.clientWidth)
      viewport.classList.toggle('is-overflowing', distance > 1)
      viewport.style.setProperty('--pane-name-distance', `${-distance}px`)
      viewport.style.setProperty('--pane-name-duration', `${Math.max(1800, distance * 34)}ms`)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(viewport)
    observer.observe(text)
    measure()
    return () => observer.disconnect()
  }, [children])

  return (
    <span ref={viewportRef} className="pane-tab-label">
      <span className="pane-tab-label-text">{children}</span>
    </span>
  )
}

// Column shares of a horizontal split, in grid `fr` units, persisted per
// window+layout+pane-count. One localStorage blob for every split, same shape as
// `harness:sideCollapsed` below. The pane count is part of the key on purpose:
// opening or closing a pane changes what the fractions mean, so the split starts
// even again instead of restoring a stale share to the wrong neighbour.
const SPLIT_STORE = 'harness:paneSplit'
// Below this a pane is no longer a workspace — xterm loses a usable column count and
// the header has long since collapsed to icons. It's the floor for BOTH neighbours,
// so a drag stops rather than swallowing the pane it's dragged over.
const MIN_PANE_PX = 160

function readSplits(): Record<string, number[]> {
  try {
    return JSON.parse(localStorage.getItem(SPLIT_STORE) ?? '{}')
  } catch {
    return {}
  }
}

// A session's dev-stack logs, resolved the SAME deterministic way as its Diff and
// Browser tabs (resolveSessionContext: binding → transcript branch → resolved repo),
// then filtered to that branch's running stacks. This fixes the old bug where the Log
// tab keyed off branchOf(pane.opts.cwd) alone — null at the umbrella cwd → "no stacks"
// even though the session's dashboard + server were running on its feature branch.
// The Logs pane's tabs, for its HEADER. Resolves the branch the same way SessionLogs
// does — the two are rendered in different parts of the tree, so the alternative is
// threading a resolved branch through PaneGrid, which has no other reason to know about
// dev stacks. The resolver is cached and the poll behind it is a 3s IPC read.
function SessionLogsTabs({
  sessionId,
  cwd,
  repos,
  gitBranch,
  value,
  onChange,
  drag,
  fallback
}: {
  sessionId?: string
  cwd: string
  repos: Repo[]
  gitBranch?: string | null
  value?: string
  onChange: (cwd: string) => void
  drag?: { draggable: boolean; onDragStart: () => void; onDragEnd: () => void }
  fallback?: React.ReactNode
}): JSX.Element | null {
  const [branch, setBranch] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    void resolveSessionContext(sessionId, cwd, repos, { gitBranch }).then(
      (ctx) => alive && setBranch(ctx.branch)
    )
    return () => {
      alive = false
    }
  }, [sessionId, cwd, repos, gitBranch])
  return (
    <LogsRepoTabs
      filterBranch={branch}
      value={value}
      onChange={onChange}
      drag={drag}
      fallback={fallback}
    />
  )
}

function SessionLogs({
  sessionId,
  cwd,
  repos,
  gitBranch,
  sel,
  onSel,
  hideTabs
}: {
  sessionId?: string
  cwd: string
  repos: Repo[]
  gitBranch?: string | null
  /** Set when the tabs live in the pane header instead of the panel. */
  sel?: string
  onSel?: (cwd: string) => void
  hideTabs?: boolean
}): JSX.Element {
  const [branch, setBranch] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    void resolveSessionContext(sessionId, cwd, repos, { gitBranch }).then(
      (ctx) => alive && setBranch(ctx.branch)
    )
    return () => {
      alive = false
    }
  }, [sessionId, cwd, repos, gitBranch])
  return <LogsPanel filterBranch={branch} sel={sel} onSel={onSel} hideTabs={hideTabs} />
}

export function PaneGrid({
  panes,
  layout,
  splitKey,
  focusedId,
  onClose,
  onReorder,
  onFocus,
  onRename,
  onSplitPane
}: {
  panes: Pane[]
  layout: Layout
  /** Identifies the owning window so its dragged split is remembered per layout. */
  splitKey: string
  focusedId: number | null
  onClose: (paneId: number) => void
  onReorder: (fromId: number, toId: number) => void
  onExtract: (paneId: number) => void
  onFocus: (paneId: number) => void
  onRename: (paneId: number, name: string) => void
  onSplitPane: (pane: Pane) => void
}) {
  const [drag, setDrag] = useState<number | null>(null)
  const [over, setOver] = useState<number | null>(null)
  const [editing, setEditing] = useState<number | null>(null)
  const settings = useSettings()
  const titles = settings?.sessionTitles ?? {}
  const browserTargets = useRef(new Map<number, number>())

  const registerBrowserTarget = (paneId: number, webContentsId: number): void => {
    browserTargets.current.set(paneId, webContentsId)
    if (focusedId === paneId) void window.api.agent.setTarget(webContentsId)
  }

  // Every chat session owns a persistent browser, including while its Chat tab is
  // visible. Point the MCP bridge at the focused pane's browser so parallel sessions
  // cannot accidentally drive each other's authenticated page.
  useEffect(() => {
    if (focusedId == null) return
    const target = browserTargets.current.get(focusedId)
    if (target != null) void window.api.agent.setTarget(target)
  }, [focusedId])

  // Session panes publish headless chat state under `chat:<sessionId>`; standalone
  // shells keep publishing under their terminal id.
  const stateOf = (pane: Pane): string | undefined =>
    pane.sessionId ? agentStates[`chat:${pane.sessionId}`] : agentStates[pane.terminalId]
  // Collapse is per pane, keyed by session id so it survives a relaunch — pane
  // ids are recycled, session ids aren't.
  const [collapsed, setCollapsed] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem('harness:sideCollapsed') ?? '[]'))
    } catch {
      return new Set()
    }
  })
  const toggleSide = (sessionId: string): void =>
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(sessionId)) next.delete(sessionId)
      else next.add(sessionId)
      localStorage.setItem('harness:sideCollapsed', JSON.stringify([...next]))
      return next
    })
  const sessions = useFlatSessions()
  const [draft, setDraft] = useState('')
  const alerts = useSessionAlerts()
  const agentStates = useAgentStates()
  const { repos } = useRepos()

  // Per-session-pane view: each session pane flips between its Chat, its Browser
  // (the dev-server preview), and its Diff. The companion browser's URL is resolved
  // from the pane's cwd on first open; BrowserView keeps its native view alive
  // across flips, so hiding it (not unmounting) preserves its state.
  type PaneView =
    | 'session'
    | 'browser'
    | 'files'
    | 'plan'
    | 'artifact'
    | 'diff'
    | 'logs'
    | 'git'
    | 'subagents'
    | 'terminal'
  type WorkspaceView = Exclude<PaneView, 'session' | 'browser'>
  type WorkspaceTabKey = WorkspaceView | `browser:${number}`
  const browserTabKey = (id: number): WorkspaceTabKey => `browser:${id}`
  const isBrowserTabKey = (key: WorkspaceTabKey): key is `browser:${number}` =>
    key.startsWith('browser:')
  const browserTabId = (key: WorkspaceTabKey): number | null =>
    isBrowserTabKey(key) ? Number(key.slice('browser:'.length)) : null
  const [paneView, setPaneView] = useSessionPaneState<PaneView>(panes, 'view', workspaceView)
  const [workspaceTabs, setWorkspaceTabs] = useSessionPaneState<WorkspaceTabKey[]>(
    panes,
    'tabs',
    z.array(workspaceTab) as z.ZodType<WorkspaceTabKey[]>
  )
  const [paneBrowserTabs, setPaneBrowserTabs] = useSessionPaneState<BrowserTab[]>(
    panes,
    'browsers',
    browserTabs
  )
  const [paneBrowserActiveId, setPaneBrowserActiveId] = useSessionPaneState(
    panes,
    'activeBrowser',
    z.number().int().nonnegative()
  )
  const browserTabStore = useRef(new BrowserTabStore())
  for (const pane of panes)
    browserTabStore.current.restore(
      pane.paneId,
      paneBrowserTabs[pane.paneId] ?? [],
      paneBrowserActiveId[pane.paneId]
    )
  const [paneUrl, setPaneUrl] = useSessionPaneState(panes, 'url', z.string())
  const [paneArtifacts, setPaneArtifacts] = useSessionPaneState<ChatArtifact[]>(
    panes,
    'artifacts',
    z.array(
      z.object({
        id: z.string(),
        title: z.string(),
        uri: z.string(),
        kind: z.enum([
          'image',
          'document',
          'spreadsheet',
          'presentation',
          'html',
          'text',
          'file',
          'url'
        ]),
        description: z.string().optional(),
        mimeType: z.string().optional(),
        content: z.string().optional()
      })
    )
  )
  const paneArtifactsRef = useRef(paneArtifacts)
  const [paneArtifactId, setPaneArtifactId] = useSessionPaneState(
    panes,
    'activeArtifact',
    z.string()
  )
  const [paneSideTerminalId, setPaneSideTerminalId] = useState<Record<number, string>>({})
  const sideTerminalStore = useRef(new SideTerminalStore())
  const artifactSessionOwners = useRef(new Map<number, string | undefined>())
  const [copiedArtifactId, setCopiedArtifactId] = useState<string | null>(null)
  // What the Diff tab shows: a chat card's "View diff" sets a file / turn checkpoint;
  // the Diff tab button clears it back to the session's live working diff.
  // Which repo each diff pane is showing, when its session spans more than one.
  const [diffRepo, setDiffRepo] = useState<Record<string, string>>({})
  // Which dev stack each Logs pane is showing. Lifted here because a split-out Logs
  // pane renders its tabs in the header and its body further down the tree.
  const [logsSel, setLogsSel] = useState<Record<string, string>>({})
  const [paneDiff, setPaneDiff] = useSessionPaneState(
    panes,
    'diff',
    z.object({
      path: z.string().optional(),
      file: z.string().optional(),
      turnSource: z
        .object({ key: z.string(), turnId: z.string(), cwd: z.string().optional() })
        .optional()
    })
  )
  const [paneFile, setPaneFile] = useSessionPaneState(
    panes,
    'file',
    z.object({ path: z.string().optional(), line: z.number().optional() })
  )
  const [workspaceWidth, setWorkspaceWidth] = useSessionPaneState(
    panes,
    'width',
    z.number().positive()
  )
  const [expandedWorkspaces, setExpandedWorkspaces] = useSessionPaneState(
    panes,
    'expanded',
    z.boolean()
  )
  const [workspaceMenu, setWorkspaceMenu] = useState<{
    paneId: number
    x: number
    y: number
    upY: number
  } | null>(null)

  // Pane ids survive session switches. Native artifact views must not: they paint
  // above React and otherwise leave the previous session's gallery over the next
  // session even though its Artifact tab is no longer active.
  useEffect(() => {
    const livePaneIds = new Set(panes.map((pane) => pane.paneId))
    for (const pane of panes) {
      if (updateArtifactSessionOwner(artifactSessionOwners.current, pane.paneId, pane.sessionId)) {
        destroyArtifactPreviews(pane.paneId, paneArtifactsRef.current[pane.paneId] ?? [])
        // The new session's saved state is already selected by useSessionPaneState.
      }
    }
    for (const [paneId] of artifactSessionOwners.current) {
      if (livePaneIds.has(paneId)) continue
      destroyArtifactPreviews(paneId, paneArtifactsRef.current[paneId] ?? [])
      artifactSessionOwners.current.delete(paneId)
    }
    paneArtifactsRef.current = paneArtifacts
  }, [panes, paneArtifacts])

  useEffect(
    () => () => {
      for (const [paneId] of artifactSessionOwners.current) {
        destroyArtifactPreviews(paneId, paneArtifactsRef.current[paneId] ?? [])
      }
      artifactSessionOwners.current.clear()
    },
    []
  )
  const [draggedWorkspaceView, setDraggedWorkspaceView] = useState<{
    paneId: number
    view: WorkspaceTabKey
  } | null>(null)
  const workspaceTabOrder = panes.flatMap((pane) =>
    (workspaceTabs[pane.paneId] ?? []).map((view) => `${pane.paneId}:${view}`)
  )
  const workspaceTabSlide = useTabSlideAnimation(workspaceTabOrder)
  const dragHoverWorkspaceView = useRef<string | null>(null)
  const viewFor = (paneId: number): PaneView => paneView[paneId] ?? 'session'
  const syncBrowserTabs = (paneId: number): void => {
    const tabs = browserTabStore.current.getTabs(paneId)
    const activeId = browserTabStore.current.getActive(paneId)
    setPaneBrowserTabs((current) => ({ ...current, [paneId]: tabs }))
    if (activeId != null) {
      setPaneBrowserActiveId((current) => ({ ...current, [paneId]: activeId }))
    }
  }
  const addBrowserTab = (paneId: number, url = 'about:blank'): number => {
    const id = browserTabStore.current.add(paneId, url)
    syncBrowserTabs(paneId)
    setWorkspaceTabs((current) => ({
      ...current,
      [paneId]: [...(current[paneId] ?? []), browserTabKey(id)]
    }))
    setPaneBrowserActiveId((current) => ({ ...current, [paneId]: id }))
    setPaneUrl((current) => ({ ...current, [paneId]: url }))
    setPaneView((current) => ({ ...current, [paneId]: 'browser' }))
    return id
  }
  const ensureBrowserTab = (paneId: number, url = 'about:blank'): number => {
    const existingCount = browserTabStore.current.getTabs(paneId).length
    const id = browserTabStore.current.ensure(paneId, url)
    syncBrowserTabs(paneId)
    if (existingCount === 0) {
      setWorkspaceTabs((current) => ({
        ...current,
        [paneId]: [...(current[paneId] ?? []), browserTabKey(id)]
      }))
      setPaneUrl((current) => ({ ...current, [paneId]: url }))
    }
    setPaneView((current) => ({ ...current, [paneId]: 'browser' }))
    return id
  }
  const updateBrowserTab = (
    paneId: number,
    id: number,
    patch: Partial<Omit<BrowserTab, 'id'>>
  ): void => {
    browserTabStore.current.update(paneId, id, patch)
    syncBrowserTabs(paneId)
  }
  const setView = (paneId: number, v: PaneView): void => {
    if (v === 'session') hideArtifactPreviews(paneId, paneArtifacts[paneId] ?? [])
    if (v === 'browser') {
      ensureBrowserTab(paneId)
    } else if (v !== 'session') {
      const current = viewFor(paneId)
      setWorkspaceTabs((tabs) => {
        const opened = tabs[paneId] ?? []
        const next = [...opened]
        if (current !== 'session' && current !== 'browser' && !next.includes(current)) {
          next.push(current)
        }
        if (!next.includes(v)) next.push(v)
        return { ...tabs, [paneId]: next }
      })
    }
    setPaneView((m) => ({ ...m, [paneId]: v }))
  }
  const openSideTerminal = async (pane: Pane): Promise<void> => {
    const existing = sideTerminalStore.current.get(pane.paneId)
    if (existing) {
      setView(pane.paneId, 'terminal')
      return
    }
    try {
      const id = await sideTerminalStore.current.open(
        pane.paneId,
        () => window.api.terminal.create({ cwd: pane.opts.cwd, label: 'Terminal' }),
        (terminalId) => window.api.terminal.kill(terminalId)
      )
      if (!id) return
      setPaneSideTerminalId((current) => ({ ...current, [pane.paneId]: id }))
      setView(pane.paneId, 'terminal')
    } catch (error) {
      void alertDialog(
        'Could not open terminal',
        error instanceof Error ? error.message : String(error)
      )
    }
  }
  const selectWorkspaceTab = (paneId: number, key: WorkspaceTabKey): void => {
    const id = browserTabId(key)
    if (id != null) {
      browserTabStore.current.select(paneId, id)
      syncBrowserTabs(paneId)
      setPaneView((current) => ({ ...current, [paneId]: 'browser' }))
    } else setView(paneId, key as WorkspaceView)
  }
  const selectFallbackWorkspaceTab = (paneId: number, opened: WorkspaceTabKey[]): void => {
    const next = opened.at(-1)
    if (next) selectWorkspaceTab(paneId, next)
    else {
      setPaneView((views) => ({ ...views, [paneId]: 'session' }))
      setExpandedWorkspaces((current) => ({ ...current, [paneId]: false }))
    }
  }
  const closeWorkspaceView = (paneId: number, view: WorkspaceView): void => {
    if (view === 'terminal') {
      sideTerminalStore.current.close(paneId, (id) => window.api.terminal.kill(id))
      setPaneSideTerminalId((current) => {
        const next = { ...current }
        delete next[paneId]
        return next
      })
    }
    const opened = (workspaceTabs[paneId] ?? []).filter((candidate) => candidate !== view)
    setWorkspaceTabs((tabs) => ({ ...tabs, [paneId]: opened }))
    if (viewFor(paneId) === view) {
      selectFallbackWorkspaceTab(paneId, opened)
    }
  }
  useEffect(
    () => () => {
      sideTerminalStore.current.disposeAll((id) => window.api.terminal.kill(id))
    },
    []
  )
  useEffect(() => {
    const livePaneIds = new Set(panes.map((pane) => pane.paneId))
    sideTerminalStore.current.disposeMissing(livePaneIds, (id) => window.api.terminal.kill(id))
  }, [panes])
  const closeBrowserTab = (paneId: number, id: number): void => {
    const key = browserTabKey(id)
    const opened = (workspaceTabs[paneId] ?? []).filter((candidate) => candidate !== key)
    void window.api.browserView.destroy(`pane-${paneId}-b-${id}`)
    void window.api.browserView.destroy(`pane-${paneId}-b-${id}-compare`)
    setWorkspaceTabs((current) => ({ ...current, [paneId]: opened }))
    const wasActive = browserTabStore.current.getActive(paneId) === id
    browserTabStore.current.remove(paneId, id)
    syncBrowserTabs(paneId)
    if (wasActive) {
      selectFallbackWorkspaceTab(paneId, opened)
    }
  }
  const moveWorkspaceView = (paneId: number, target: WorkspaceTabKey): void => {
    if (!draggedWorkspaceView || draggedWorkspaceView.paneId !== paneId) return
    if (draggedWorkspaceView.view === target) {
      dragHoverWorkspaceView.current = null
      return
    }
    const targetKey = `${paneId}:${target}`
    if (dragHoverWorkspaceView.current === targetKey) return
    dragHoverWorkspaceView.current = targetKey
    workspaceTabSlide.capture()
    setWorkspaceTabs((current) => {
      const opened = current[paneId] ?? []
      const from = opened.indexOf(draggedWorkspaceView.view)
      const to = opened.indexOf(target)
      if (from < 0 || to < 0) return current
      const next = [...opened]
      const [moved] = next.splice(from, 1)
      next.splice(to, 0, moved)
      return { ...current, [paneId]: next }
    })
  }
  const toggleWorkspaceExpanded = (paneId: number): void =>
    setExpandedWorkspaces((current) => ({ ...current, [paneId]: !current[paneId] }))

  // Route a chat card's "View diff" into the owning session's Diff tab instead of the
  // app-level dock: match the pane by its session (turn checkpoints) or by cwd (a file
  // path under the session). Unmatched requests fall back to the dock (returns false).
  useEffect(
    () =>
      diffBus.setPaneRouter((path, file, turnSource) => {
        // Prefer the exact session (turn checkpoints). Otherwise match by cwd, and
        // when several panes' cwds contain the path (an umbrella cwd and a sub-repo
        // pane), pick the deepest one so the file lands in its own repo's pane.
        const byCwd = panes
          .filter(
            (p) =>
              p.sessionId &&
              p.opts.cwd &&
              (path === p.opts.cwd || path.startsWith(p.opts.cwd + '/'))
          )
          .sort((a, b) => b.opts.cwd.length - a.opts.cwd.length)[0]
        const target =
          (turnSource && panes.find((p) => p.sessionId && p.sessionId === turnSource.key)) ||
          (turnSource?.cwd && panes.find((p) => p.opts.cwd === turnSource.cwd)) ||
          byCwd
        if (!target) return false
        // A non-empty path targets a specific repo (a sub-repo of the session's
        // umbrella cwd, or a file's repo) — honor it so the Diff tab diffs that
        // repo, not the umbrella root. Empty path (turn diffs) falls back to cwd.
        setPaneDiff((m) => ({
          ...m,
          [target.paneId]: { path: path || undefined, file, turnSource }
        }))
        setView(target.paneId, 'diff')
        onFocus(target.paneId)
        return true
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [panes]
  )

  useEffect(
    () =>
      fileBus.setRouter((location) => {
        const target =
          panes.find((p) => location.sessionId && p.sessionId === location.sessionId) ??
          panes
            .filter(
              (p) =>
                p.sessionId &&
                (location.cwd === p.opts.cwd ||
                  location.path.startsWith(p.opts.cwd + '/') ||
                  location.path === p.opts.cwd)
            )
            .sort((a, b) => b.opts.cwd.length - a.opts.cwd.length)[0]
        if (!target) return false
        setPaneFile((current) => ({
          ...current,
          [target.paneId]: { path: location.path, line: location.line }
        }))
        setView(target.paneId, 'files')
        onFocus(target.paneId)
        return true
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [panes]
  )

  useEffect(
    () =>
      sourceBus.setRouter(({ sessionId, cwd, value }) => {
        const target =
          panes.find((pane) => pane.sessionId === sessionId) ??
          panes.find((pane) => cwd && pane.opts.cwd === cwd)
        if (!target) return false
        const url = normalizeInput(value)
        setPaneUrl((current) => ({ ...current, [target.paneId]: url }))
        const activeId = browserTabStore.current.getActive(target.paneId)
        const hasActive = browserTabStore.current
          .getTabs(target.paneId)
          .some((tab) => tab.id === activeId)
        if (hasActive && activeId != null) {
          updateBrowserTab(target.paneId, activeId, { url, title: url, error: undefined })
        } else addBrowserTab(target.paneId, url)
        setPaneView((current) => ({ ...current, [target.paneId]: 'browser' }))
        onFocus(target.paneId)
        return true
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [panes]
  )

  useEffect(
    () =>
      subagentBus.setRouter((sessionId) => {
        const target = panes.find((pane) => pane.sessionId === sessionId)
        if (!target) return false
        setView(target.paneId, 'subagents')
        onFocus(target.paneId)
        return true
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [panes]
  )

  const startWorkspaceResize = (pane: Pane, e: React.MouseEvent): void => {
    const host = e.currentTarget.parentElement?.parentElement
    if (!host) return
    startDragResize(e, {
      axis: 'x',
      from: workspaceWidth[pane.paneId] ?? Math.min(640, host.clientWidth * 0.48),
      dir: -1,
      min: 320,
      max: () => Math.max(320, host.clientWidth - 380),
      onChange: (value) => setWorkspaceWidth((current) => ({ ...current, [pane.paneId]: value }))
    })
  }

  useEffect(
    () =>
      artifactBus.subscribe((sessionId, artifact) => {
        const pane = panes.find((candidate) => candidate.sessionId === sessionId)
        if (!pane) return
        setPaneArtifacts((current) => {
          const existing = current[pane.paneId] ?? []
          return {
            ...current,
            [pane.paneId]: existing.some((item) => item.id === artifact.id)
              ? existing.map((item) => (item.id === artifact.id ? artifact : item))
              : [...existing, artifact]
          }
        })
        setPaneArtifactId((current) => ({ ...current, [pane.paneId]: artifact.id }))
        setView(
          pane.paneId,
          artifact.uri.startsWith('wuphftree-plan://') || artifact.title.toLowerCase() === 'plan.md'
            ? 'plan'
            : 'artifact'
        )
        onFocus(pane.paneId)
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [panes]
  )
  useEffect(
    () =>
      artifactBus.subscribeAvailable((sessionId, artifacts) => {
        const pane = panes.find((candidate) => candidate.sessionId === sessionId)
        if (!pane) return
        const availableIds = new Set(artifacts.map((artifact) => artifact.id))
        destroyArtifactPreviews(
          pane.paneId,
          (paneArtifactsRef.current[pane.paneId] ?? []).filter(
            (artifact) => !availableIds.has(artifact.id)
          )
        )
        setPaneArtifacts((current) => ({ ...current, [pane.paneId]: artifacts }))
        setPaneArtifactId((current) => {
          const selected = current[pane.paneId]
          return {
            ...current,
            [pane.paneId]: artifacts.some((artifact) => artifact.id === selected)
              ? selected
              : (artifacts[0]?.id ?? '')
          }
        })
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [panes]
  )
  // The Diff tab shows the session's changes exactly like the old right-sidebar
  // "Review changes" did: resolve the session's repo from its linked PR (else
  // issue) mapped to a local checkout, falling back to the cwd's own repo. This is
  // what makes it work for an umbrella cwd, where the session's real repo (e.g.
  // example_dashboard) is only known via its linked PR/issue, not the cwd path.
  const openPaneDiff = async (pane: Pane): Promise<void> => {
    setView(pane.paneId, 'diff')
    const [ctx, latestTurn] = await Promise.all([
      resolveSessionContext(pane.sessionId, pane.opts.cwd, repos, {
        gitBranch: sessions.find((s) => s.sessionId === pane.sessionId)?.gitBranch
      }),
      pane.sessionId ? window.api.diff.latestTurnChanges(pane.sessionId) : Promise.resolve(null)
    ])
    setPaneDiff((m) => ({
      ...m,
      [pane.paneId]: {
        path: ctx.repoPaths[0] ?? pane.opts.cwd,
        turnSource:
          pane.sessionId && latestTurn
            ? { key: pane.sessionId, turnId: latestTurn.turnId }
            : undefined
      }
    }))
  }
  // Resolve the dev-server preview URL for a session's cwd, starting THIS worktree's
  // own instance if it isn't up. Dev stacks are per-worktree (keyed by cwd), so each
  // session previews its own running stack. Returns an http URL, or an 'x:hint'.
  const resolveDevUrl = async (cwd: string, sessionId?: string): Promise<string> => {
    const waitReady = (match: (entry: DevStackEntry) => boolean): Promise<DevStackEntry> =>
      waitForReadyDevStack(
        () => window.api.devstack.state(),
        (listener) => window.api.devstack.onStatus?.(listener),
        match
      )
    // Strongest signal: a running web stack whose BRANCH matches the session's branch
    // is that session's assigned preview — the browser tab lands on its proxy origin
    // (wt-N.localhost:7420) with no binding needed. Match a dashboard/form stack first,
    // else any running stack on that branch.
    if (sessionId) {
      let st: DevStackEntry[] = []
      let branch: string | null = null
      try {
        st = await window.api.devstack.state()
        branch = (
          await resolveSessionContext(sessionId, cwd, repos, {
            gitBranch: sessions.find((x) => x.sessionId === sessionId)?.gitBranch
          })
        ).branch
      } catch {
        /* devstack/sessions unavailable — fall through to binding/cwd */
      }
      if (branch) {
        const onBranch = st.filter((entry) => entry.running && entry.branch === branch)
        const isWeb = (entry: DevStackEntry): boolean =>
          entry.repo === 'example_dashboard' || entry.repo === 'example_form'
        const preferred =
          onBranch.find((entry) => isWeb(entry) && entry.ready) ??
          onBranch.find(isWeb) ??
          onBranch.find((entry) => entry.ready) ??
          onBranch[0]
        if (preferred) {
          const ready = preferred.ready
            ? preferred
            : await waitReady((entry) => entry.cwd === preferred.cwd)
          return ready.browserUrl ?? `http://localhost:${ready.port}`
        }
      }
    }
    // Prefer the session's bound worktree over cwd inference: a bound session previews
    // its own branch's stack even when its cwd is the umbrella. Pick a web worktree
    // (dashboard/form) for the preview; else any worktree it works in.
    if (sessionId) {
      try {
        const b = await window.api.sessionBinding.ensure(sessionId, cwd)
        if (b) {
          const web = b.worktrees['example_dashboard'] ?? b.worktrees['example_form']
          cwd = web ?? Object.values(b.worktrees)[0] ?? cwd
        }
      } catch {
        /* binding unavailable — use cwd */
      }
    }
    const segs = cwd.split('/').filter(Boolean)
    // Match the main checkout (path prefix), a worktree (a path segment named
    // `<repo>-…`), or a subdirectory of either.
    const repo = repos.find(
      (r) =>
        cwd === r.path ||
        cwd.startsWith(r.path + '/') ||
        segs.some((s) => s === r.name || s.startsWith(r.name + '-'))
    )
    const svcs = await window.api.devstack.services()
    let state = await window.api.devstack.state()
    const instAt = (c: string): DevStackEntry | undefined =>
      state.find((s) => s.cwd === c && s.running && s.ready)
    const runningAt = (c: string): DevStackEntry | undefined =>
      state.find((s) => s.cwd === c && s.running)
    const svc = repo && svcs.find((s) => s.repo === repo.name)
    if (repo && svc) {
      let inst = instAt(cwd)
      if (!inst) {
        const starting = runningAt(cwd)
        if (!starting) state = await window.api.devstack.activate(repo.name, cwd, {})
        inst = state.find((s) => s.cwd === cwd && s.running && s.ready)
        if (!inst) inst = await waitReady((entry) => entry.cwd === cwd)
      }
      return inst?.browserUrl ?? `http://localhost:${svc.port}`
    }
    const dashSvc = svcs.find((s) => s.repo === 'example_dashboard')
    const dashPath = repos.find((r) => r.name === 'example_dashboard')?.path
    if (dashSvc && dashPath) {
      let inst = instAt(dashPath)
      if (!inst) {
        const starting = runningAt(dashPath)
        if (!starting) state = await window.api.devstack.activate('example_dashboard', dashPath, {})
        inst = state.find((s) => s.cwd === dashPath && s.running && s.ready)
        if (!inst) inst = await waitReady((entry) => entry.cwd === dashPath)
      }
      return inst?.browserUrl ?? `http://localhost:${dashSvc.port}`
    }
    const pick = state.find((s) => s.running && s.ready)
    if (pick) return pick.browserUrl ?? `http://localhost:${pick.port}`
    return 'x:No dev server running. Start one from the header run-widget, then click Browser.'
  }
  const openPaneBrowser = async (pane: Pane, requestedUrl?: string): Promise<void> => {
    // Preview is an explicit navigation action: retain the active page identity, but
    // always resolve and load this session's dev URL even if that page currently shows
    // another HTTP site. Selecting a browser tab itself never calls this function.
    // The native view persists by viewId across Chat↔Browser flips (cookies in the
    // `persist:harness` partition), so a login survives — only (re)resolve when needed.
    const activeId = ensureBrowserTab(pane.paneId)
    let u: string
    try {
      u = requestedUrl ?? (await resolveDevUrl(pane.opts.cwd, pane.sessionId))
    } catch (error) {
      updateBrowserTab(pane.paneId, activeId, {
        error: error instanceof Error ? error.message : 'Preview failed to load.'
      })
      return
    }
    setPaneUrl((m) => ({ ...m, [pane.paneId]: u }))
    if (u.startsWith('http')) {
      updateBrowserTab(pane.paneId, activeId, { url: u, title: u, error: undefined })
    } else {
      updateBrowserTab(pane.paneId, activeId, {
        error: u.startsWith('x:') ? u.slice(2) : 'Preview failed to load.'
      })
    }
  }
  const openNewPaneBrowserTab = (pane: Pane): void => {
    addBrowserTab(pane.paneId)
  }

  // wuphftree tools (open_diff/open_file/open_preview) push a request to flip a session's
  // pane to a view; route it to the matching pane.
  useEffect(
    () =>
      window.api.chat.onOpenPane(({ sessionId, action, file }) => {
        const pane = panes.find((p) => p.sessionId === sessionId)
        if (!pane) return
        if (action === 'browser') void openPaneBrowser(pane)
        else if (action === 'file' && file) fileBus.open({ path: file, sessionId })
        else void openPaneDiff(pane)
        onFocus(pane.paneId)
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [panes]
  )

  // Active Work "open in session tab" → flip this session's pane to its Browser view.
  useEffect(
    () =>
      previewBus.subscribe(({ sessionId, url }) => {
        const pane = panes.find((p) => p.sessionId === sessionId)
        if (!pane) return
        void openPaneBrowser(pane, url)
        onFocus(pane.paneId)
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [panes]
  )

  // How many columns this layout puts side by side. 'rows' stacks, so it has none to
  // drag; 'mainGrid' is always the main pane plus the stack beside it.
  const colCount = Math.max(
    1,
    layout === 'cols'
      ? panes.length
      : layout === 'grid'
        ? Math.ceil(Math.sqrt(panes.length))
        : layout === 'mainGrid'
          ? Math.min(2, panes.length)
          : 1
  )
  const [splits, setSplits] = useState<Record<string, number[]>>(readSplits)
  const splitId = `${splitKey}|${layout}|${panes.length}`
  const fracs = Array.from({ length: colCount }, (_, i) => splits[splitId]?.[i] ?? 1)
  // null resets this split to even (the double-click on a divider) by dropping the
  // entry entirely, so it falls back to the 1fr-each default above.
  const saveFracs = (next: number[] | null): void =>
    setSplits((prev) => {
      const m = { ...prev }
      if (next) m[splitId] = next
      else delete m[splitId]
      localStorage.setItem(SPLIT_STORE, JSON.stringify(m))
      return m
    })

  // Drag the divider that sits left of column `col`. Only that pair of columns trades
  // width — their combined share is fixed for the drag, so every other column stays
  // exactly where the user put it. The listener/cursor/clamp mechanics are
  // startDragResize's, shared with the composer's panels and the Git pane's rail.
  const startColResize = (col: number, e: React.MouseEvent): void => {
    const grid = e.currentTarget.parentElement
    if (!grid) return
    // Used track sizes resolve to pixels, and alternate content/divider — so content
    // column i is track 2i. Measuring here rather than from the pane elements keeps
    // this right for 'grid', where one column holds several panes.
    const tracks = getComputedStyle(grid).gridTemplateColumns.split(' ').map(parseFloat)
    const left = tracks[2 * (col - 1)]
    const right = tracks[2 * col]
    if (!Number.isFinite(left) || !Number.isFinite(right)) return
    const total = left + right
    const pairFr = fracs[col - 1] + fracs[col]
    // Never let the clamp invert on a split too narrow to honour both floors.
    const floor = Math.min(MIN_PANE_PX, total / 2)
    startDragResize(e, {
      axis: 'x',
      from: left,
      min: floor,
      max: () => total - floor,
      onChange: (w) => {
        const next = [...fracs]
        next[col - 1] = (pairFr * w) / total
        next[col] = pairFr - next[col - 1]
        saveFracs(next)
      },
      // Backstop for anything that only re-measures on a window resize. The panes'
      // own ResizeObservers (xterm's fit, LegendList) already saw the width change
      // frame by frame; this matches what switching layout does once it settles.
      onEnd: () => window.dispatchEvent(new Event('resize'))
    })
  }

  const gridStyle = (): React.CSSProperties => {
    const n = panes.length
    if (layout === 'rows') return { display: 'flex', flexDirection: 'column' }
    // Every horizontal layout is a grid whose content columns are separated by an
    // explicit 1px divider track. That track replaces the container's column gap —
    // same width, same colour showing through — so a split nobody has dragged looks
    // exactly as it did, except the hairline is now an element you can grab.
    const gridTemplateColumns = fracs.map((f) => `${f}fr`).join(' 1px ')
    if (layout === 'cols')
      return { display: 'grid', gridTemplateColumns, gridTemplateRows: '1fr', columnGap: 0 }
    if (layout === 'grid')
      return {
        display: 'grid',
        gridTemplateColumns,
        gridTemplateRows: `repeat(${Math.ceil(n / colCount)}, 1fr)`,
        columnGap: 0
      }
    return {
      display: 'grid',
      gridTemplateColumns,
      gridTemplateRows: `repeat(${Math.max(1, n - 1)}, 1fr)`,
      columnGap: 0
    }
  }

  // Panes are placed explicitly: the divider tracks are real cells, so auto-flow
  // would drop panes into them.
  const paneStyle = (i: number): React.CSSProperties => {
    const base = { minWidth: 0, minHeight: 0 }
    if (layout === 'rows') return { flex: 1, ...base }
    if (layout === 'cols') return { gridColumn: 2 * i + 1, gridRow: 1, ...base }
    if (layout === 'grid')
      return { gridColumn: 2 * (i % colCount) + 1, gridRow: Math.floor(i / colCount) + 1, ...base }
    return i === 0
      ? { gridColumn: 1, gridRow: '1 / -1', ...base }
      : { gridColumn: 2 * colCount - 1, gridRow: i, ...base }
  }

  const nameOf = (pane: Pane): string => {
    if (pane.sessionId) {
      const custom = titles[pane.sessionId]
      if (custom) return custom
      const s = sessions.find((x) => x.sessionId === pane.sessionId)
      if (s?.title) return s.title
    }
    return pane.opts.label ?? basename(pane.opts.cwd)
  }
  const startRename = (pane: Pane): void => {
    setDraft(nameOf(pane))
    setEditing(pane.paneId)
  }
  const saveRename = (paneId: number): void => {
    const n = draft.trim()
    const pane = panes.find((p) => p.paneId === paneId)
    if (n) {
      // Renaming a session anywhere renames it everywhere.
      if (pane?.sessionId)
        void settingsStore.update({ sessionTitles: { ...titles, [pane.sessionId]: n } })
      else onRename(paneId, n)
    }
    setEditing(null)
  }

  const focusPane = (pane: Pane): void => {
    onFocus(pane.paneId)
    if (pane.sessionId) sessionAlerts.clear(pane.sessionId)
  }

  return (
    <div className="terminals-grid" style={gridStyle()}>
      {panes.map((pane, i) => {
        const activeWorkspace = viewFor(pane.paneId)
        const workspaceOpen =
          !!pane.sessionId && pane.browserUrl == null && activeWorkspace !== 'session'
        const workspaceExpanded = workspaceOpen && !!expandedWorkspaces[pane.paneId]
        const openedWorkspaceTabs = (() => {
          const opened = workspaceTabs[pane.paneId] ?? []
          if (
            activeWorkspace === 'session' ||
            activeWorkspace === 'browser' ||
            opened.includes(activeWorkspace)
          )
            return opened
          return [...opened, activeWorkspace]
        })()
        const openedWorkspaceViews = new Set<Exclude<PaneView, 'session'>>(
          openedWorkspaceTabs.map((key) => (isBrowserTabKey(key) ? 'browser' : key))
        )
        const sideWidth = workspaceExpanded ? '100%' : `${workspaceWidth[pane.paneId] ?? 640}px`
        const alerted = !!pane.sessionId && alerts.has(pane.sessionId)
        const allArtifacts = paneArtifacts[pane.paneId] ?? []
        const planArtifact = allArtifacts.find(
          (artifact) =>
            artifact.uri.startsWith('wuphftree-plan://') || artifact.title.toLowerCase() === 'plan.md'
        )
        const artifacts = allArtifacts.filter((artifact) => artifact !== planArtifact)
        const selectedArtifact =
          artifacts.find((artifact) => artifact.id === paneArtifactId[pane.paneId]) ?? artifacts[0]
        return (
          <div
            key={pane.paneId}
            data-pane-id={pane.paneId}
            data-agent-state={stateOf(pane) ?? undefined}
            className={`term-panel${i === panes.length - 1 ? ' pane-last' : ''}${over === pane.paneId && drag !== pane.paneId ? ' drag-over' : ''}${drag === pane.paneId ? ' dragging' : ''}${focusedId === pane.paneId ? ' focused' : ''}${alerted ? ' needs-response' : ''}${workspaceOpen ? ' has-side-workspace' : ''}${workspaceExpanded ? ' workspace-expanded' : ''}`}
            style={
              {
                ...paneStyle(i),
                '--side-workspace-width': sideWidth
              } as React.CSSProperties
            }
            // Capture phase: xterm swallows mousedown in the terminal body, so a
            // bubble-phase handler wouldn't fire when you click into a pane.
            onMouseDownCapture={() => focusPane(pane)}
            onDragOver={(e) => {
              e.preventDefault()
              if (over !== pane.paneId) setOver(pane.paneId)
            }}
            onDragLeave={() => setOver((o) => (o === pane.paneId ? null : o))}
            onDrop={(e) => {
              e.preventDefault()
              // Files dropped from Finder (e.g. a screenshot): insert their paths
              // into this pane's terminal so the agent can read them.
              const files = Array.from(e.dataTransfer.files)
              if (files.length > 0) {
                const paths = files.map((f) => window.api.system.getDroppedPath(f)).filter(Boolean)
                if (paths.length) {
                  window.api.terminal.write(pane.terminalId, paths.map((p) => `'${p}' `).join(''))
                  focusTerminal(pane.terminalId)
                }
                setDrag(null)
                setOver(null)
                return
              }
              if (drag != null && drag !== pane.paneId) onReorder(drag, pane.paneId)
              setDrag(null)
              setOver(null)
            }}
          >
            {/* The header doubles as the window's title bar (drag region) — see the
                -webkit-app-region rules in styles.css. It is NOT HTML5-draggable: that
                would start a pane-drag ("pops out") instead of moving the window. Pane
                reordering lives on the pop-out button. */}
            <div className="term-panel-header">
              {pane.sessionId && pane.browserUrl == null ? (
                <div className="pane-session-heading" title={`${nameOf(pane)}\n${pane.opts.cwd}`}>
                  <span
                    className="pane-provider-logo shrink-0 text-sx-faint"
                    title={pane.opts.providerId === 'codex' ? 'Codex' : 'Claude Code'}
                  >
                    <AgentLogo providerId={pane.opts.providerId ?? 'claude'} size={16} />
                  </span>
                  <HeaderOverflowLabel>{nameOf(pane)}</HeaderOverflowLabel>
                </div>
              ) : editing === pane.paneId ? (
                <input
                  autoFocus
                  className="term-tab-rename"
                  value={draft}
                  onMouseDown={(e) => e.stopPropagation()}
                  onChange={(e) => setDraft(e.target.value)}
                  onBlur={() => saveRename(pane.paneId)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') saveRename(pane.paneId)
                    if (e.key === 'Escape') setEditing(null)
                  }}
                />
              ) : (
                <>
                  {/* A split-out Diff header IS its repo picker — the tabs replace the
                      "± Diff" title and run full height, the same as a session pane's
                      own tab row. Falls back to the title when there's one repo. */}
                  {pane.logsSessionId != null ? (
                    // Same move as the diff pane: the header IS the stack picker. The
                    // title only comes back when there's fewer than two stacks to
                    // choose between.
                    // sessionId comes from logsSessionId, NOT pane.sessionId: a companion
                    // pane owns no agent, so its own sessionId is always undefined and
                    // the picker would resolve against nothing.
                    <SessionLogsTabs
                      sessionId={pane.logsSessionId}
                      cwd={pane.opts.cwd}
                      repos={repos}
                      gitBranch={
                        sessions.find((x) => x.sessionId === pane.logsSessionId)?.gitBranch
                      }
                      value={logsSel[pane.paneId]}
                      onChange={(cwd) => setLogsSel((m) => ({ ...m, [pane.paneId]: cwd }))}
                      drag={{
                        draggable: editing !== pane.paneId,
                        onDragStart: () => setDrag(pane.paneId),
                        onDragEnd: () => {
                          setDrag(null)
                          setOver(null)
                        }
                      }}
                      fallback={<span className="term-panel-title">{nameOf(pane)}</span>}
                    />
                  ) : pane.diffPath != null ? (
                    <DiffRepoTabs
                      sessionId={pane.diffSessionId}
                      value={diffRepo[pane.paneId] ?? pane.diffPath}
                      onChange={(path) => setDiffRepo((m) => ({ ...m, [pane.paneId]: path }))}
                      // The strip stands in for the pane title, which was the reorder
                      // handle — same drag wiring, or taking over the header quietly
                      // costs you drag-to-reorder on that pane.
                      drag={{
                        draggable: editing !== pane.paneId,
                        onDragStart: () => setDrag(pane.paneId),
                        onDragEnd: () => {
                          setDrag(null)
                          setOver(null)
                        }
                      }}
                      fallback={<span className="term-panel-title">{`± ${nameOf(pane)}`}</span>}
                    />
                  ) : (
                    <span
                      className="term-panel-title"
                      title={`${nameOf(pane)}\n${pane.opts.cwd}\nDouble-click to rename · drag to reorder`}
                      draggable={editing !== pane.paneId}
                      onDragStart={() => setDrag(pane.paneId)}
                      onDragEnd={() => {
                        setDrag(null)
                        setOver(null)
                      }}
                      onDoubleClick={() => startRename(pane)}
                    >
                      {pane.diffPath != null
                        ? '± '
                        : pane.browserUrl != null
                          ? '🌐 '
                          : pane.logsSessionId != null
                            ? ''
                            : // A companion Git pane runs no shell, so the terminal '$ '
                              // prefix would read as "$ Git".
                              pane.gitSessionId != null
                              ? ''
                              : pane.opts.initialCommand
                                ? ''
                                : '$ '}
                      {nameOf(pane)}
                    </span>
                  )}
                </>
              )}
              <div className="pane-drag-handle" title="Drag to move window" />
              <div className="term-panel-actions">
                {pane.sessionId && pane.browserUrl == null && <NotesToggle />}
                {pane.sessionId && (pane.providerId ?? pane.opts.providerId) === 'codex' && (
                  <Tooltip tip="Toggle pinned summary">
                    <IconButton
                      icon="summary"
                      size="sm"
                      variant="ghost"
                      aria-label="Toggle pinned summary"
                      onClick={() => summaryBus.toggle(pane.sessionId!)}
                    />
                  </Tooltip>
                )}
                {pane.sessionId && pane.browserUrl == null && activeWorkspace === 'session' && (
                  <Tooltip tip="Open side workspace">
                    <IconButton
                      icon="sidePanel"
                      size="sm"
                      variant="ghost"
                      aria-label="Open side workspace"
                      onClick={() => {
                        const lastWorkspace = workspaceTabs[pane.paneId]?.at(-1) ?? 'files'
                        selectWorkspaceTab(pane.paneId, lastWorkspace)
                      }}
                    />
                  </Tooltip>
                )}
                {/* "Open in editor" now lives per-repo on the Active Work branch rows
                    (RepoTree), so it can open the specific worktree in the right editor. */}
                {/* A normal session keeps only Summary and Terminal here. Companion
                    panes still need a local dismissal action because they have no
                    session tab to return to. */}
                {(pane.browserUrl != null ||
                  pane.diffPath != null ||
                  pane.logsSessionId != null ||
                  pane.gitSessionId != null) && (
                  <Tooltip tip="Close pane">
                    <IconButton
                      icon="close"
                      size="sm"
                      variant="ghost"
                      aria-label="Close pane"
                      onClick={() => onClose(pane.paneId)}
                    />
                  </Tooltip>
                )}
              </div>
            </div>
            <div className="term-panel-body">
              {pane.sessionId && pane.browserUrl == null && viewFor(pane.paneId) !== 'browser' && (
                <div style={{ display: 'none' }} aria-hidden="true">
                  <BrowserView
                    viewId={`pane-${pane.paneId}-b`}
                    src={
                      paneUrl[pane.paneId]?.startsWith('http')
                        ? paneUrl[pane.paneId]
                        : 'about:blank'
                    }
                    editableAddress
                    onActivate={(id) => registerBrowserTarget(pane.paneId, id)}
                    onPick={(picked) => pickBus.emit(pane.sessionId as string, picked)}
                  />
                </div>
              )}
              <div className="pane-main">
                {pane.diffPath != null ? (
                  // A standalone diff pane, split out of a session's Diff tab. DiffPanel
                  // is a fragment (header + horizontal split) that needs a flex-COLUMN
                  // parent, else its header lays out beside the split instead of on top.
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      width: '100%',
                      height: '100%',
                      minWidth: 0,
                      minHeight: 0,
                      background: 'var(--bg)'
                    }}
                  >
                    <DiffPanel path={diffRepo[pane.paneId] ?? pane.diffPath} />
                  </div>
                ) : pane.browserUrl != null ? (
                  // A dedicated browser pane. onActivate registers this frame as the
                  // agent target so a Claude session in the same tab can drive it.
                  <BrowserView
                    viewId={`pane-${pane.paneId}`}
                    src={pane.browserUrl}
                    editableAddress
                    onActivate={(id) => registerBrowserTarget(pane.paneId, id)}
                  />
                ) : pane.logsSessionId != null ? (
                  // A standalone logs pane, split out of a session's Logs tab — scoped to
                  // that session's branch. Only an X to close (like the diff/browser splits).
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      width: '100%',
                      height: '100%',
                      minWidth: 0,
                      minHeight: 0,
                      background: 'var(--bg)'
                    }}
                  >
                    {/* logsSessionId, not pane.sessionId: splitCompanionBeside never sets
                      a companion pane's sessionId, so it is always undefined here and
                      the panel would fall back to the cwd's stacks. */}
                    <SessionLogs
                      sessionId={pane.logsSessionId}
                      cwd={pane.opts.cwd}
                      repos={repos}
                      gitBranch={
                        sessions.find((s) => s.sessionId === pane.logsSessionId)?.gitBranch
                      }
                      sel={logsSel[pane.paneId]}
                      onSel={(cwd) => setLogsSel((m) => ({ ...m, [pane.paneId]: cwd }))}
                      hideTabs
                    />
                  </div>
                ) : pane.gitSessionId != null ? (
                  // A standalone Git pane, split out of a session's Git tab. `sessionId`
                  // comes from gitSessionId, not pane.sessionId — a companion pane owns no
                  // agent, so its own sessionId is undefined and the dock would lose the
                  // review threads and the linked PR/issue refs that hang off the session.
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      width: '100%',
                      height: '100%',
                      minWidth: 0,
                      minHeight: 0,
                      background: 'var(--bg)'
                    }}
                  >
                    <GitDock sessionId={pane.gitSessionId} cwd={pane.opts.cwd} />
                  </div>
                ) : (
                  <div className="pane-session-workspace-layout">
                    <div className="pane-session-content">
                      {pane.sessionId ? (
                        <ChatPane
                          key={pane.sessionId}
                          sessionId={pane.sessionId}
                          cwd={pane.opts.cwd}
                          providerId={pane.providerId ?? pane.opts.providerId}
                          initialDraft={pane.opts.initialDraft}
                        />
                      ) : (
                        <div className="term-pane-row">
                          <div className="term-pane-term">
                            <TerminalPane id={pane.terminalId} />
                          </div>
                          {pane.sessionId && (
                            <TermSidebar
                              sessionId={pane.sessionId}
                              terminalId={pane.terminalId}
                              collapsed={collapsed.has(pane.sessionId)}
                              onToggle={() => toggleSide(pane.sessionId as string)}
                            />
                          )}
                        </div>
                      )}
                    </div>
                    <aside
                      className={`pane-side-workspace${activeWorkspace === 'session' ? ' is-closed' : ''}${workspaceExpanded ? ' is-expanded' : ''}`}
                      style={{
                        width: activeWorkspace === 'session' ? 0 : sideWidth
                      }}
                      aria-hidden={activeWorkspace === 'session'}
                    >
                      <div
                        className="pane-side-workspace-resizer"
                        title="Drag to resize side workspace"
                        onMouseDown={(e) => startWorkspaceResize(pane, e)}
                      />
                      <div className="pane-side-workspace-header">
                        {(() => {
                          const meta: Record<Exclude<PaneView, 'session'>, [string, string]> = {
                            files: ['folder', 'Files'],
                            browser: ['globe', 'Browser'],
                            diff: ['diff', 'Review'],
                            git: ['branch', 'Git'],
                            subagents: ['bot', 'Subagents'],
                            logs: ['logs', 'Logs'],
                            plan: ['notebook', 'Plan'],
                            artifact: [
                              'sparkles',
                              `Artifacts${artifacts.length > 1 ? ` ${artifacts.length}` : ''}`
                            ],
                            terminal: ['terminalSquare', 'Terminal']
                          }
                          return (
                            <div className="pane-side-workspace-tabs">
                              {openedWorkspaceTabs.map((key) => {
                                const browserId = browserTabId(key)
                                const browserTab =
                                  browserId == null
                                    ? undefined
                                    : (paneBrowserTabs[pane.paneId] ?? []).find(
                                        (tab) => tab.id === browserId
                                      )
                                const view: Exclude<PaneView, 'session'> =
                                  browserId == null ? (key as WorkspaceView) : 'browser'
                                const [icon, label] =
                                  browserTab == null
                                    ? meta[key as WorkspaceView]
                                    : ['globe', browserTab.title || 'Browser']
                                return (
                                  <WorkspaceTab
                                    key={key}
                                    tabRef={(node) =>
                                      workspaceTabSlide.register(`${pane.paneId}:${key}`, node)
                                    }
                                    className={
                                      browserTab
                                        ? 'workspace-browser-tab'
                                        : 'pane-side-workspace-document-tab'
                                    }
                                    labelClassName={browserTab ? 'browser-tab-label' : undefined}
                                    active={
                                      activeWorkspace === view &&
                                      (browserId == null ||
                                        paneBrowserActiveId[pane.paneId] === browserId)
                                    }
                                    title={label}
                                    closeLabel={`Close ${label}`}
                                    draggable
                                    onDragStart={(event) => {
                                      dragHoverWorkspaceView.current = null
                                      setDraggedWorkspaceView({ paneId: pane.paneId, view: key })
                                      event.dataTransfer.effectAllowed = 'move'
                                    }}
                                    onDragOver={(event) => {
                                      event.preventDefault()
                                      moveWorkspaceView(pane.paneId, key)
                                    }}
                                    onDragEnd={() => {
                                      dragHoverWorkspaceView.current = null
                                      setDraggedWorkspaceView(null)
                                    }}
                                    onDrop={(event) => {
                                      event.preventDefault()
                                      dragHoverWorkspaceView.current = null
                                      setDraggedWorkspaceView(null)
                                    }}
                                    onSelect={() => selectWorkspaceTab(pane.paneId, key)}
                                    onClose={() =>
                                      browserId == null
                                        ? closeWorkspaceView(pane.paneId, key as WorkspaceView)
                                        : closeBrowserTab(pane.paneId, browserId)
                                    }
                                    icon={
                                      browserTab?.favicon && browserId != null ? (
                                        <img
                                          src={browserTab.favicon}
                                          alt=""
                                          onError={() =>
                                            updateBrowserTab(pane.paneId, browserId, {
                                              favicon: undefined
                                            })
                                          }
                                        />
                                      ) : (
                                        <Icon name={icon} size={14} />
                                      )
                                    }
                                  >
                                    {label}
                                  </WorkspaceTab>
                                )
                              })}
                              <button
                                className="pane-side-workspace-add"
                                title="Add workspace tab"
                                aria-label="Add workspace tab"
                                onMouseDown={(event) => {
                                  // ContextMenu closes on document mousedown. Keep that
                                  // listener from clearing this menu before the button's
                                  // click can toggle the same menu closed.
                                  if (workspaceMenu?.paneId === pane.paneId) {
                                    event.stopPropagation()
                                  }
                                }}
                                onClick={(event) => {
                                  if (workspaceMenu?.paneId === pane.paneId) {
                                    setWorkspaceMenu(null)
                                    return
                                  }
                                  const rect = event.currentTarget.getBoundingClientRect()
                                  setWorkspaceMenu({
                                    paneId: pane.paneId,
                                    x: rect.left,
                                    y: rect.bottom + 5,
                                    upY: rect.top - 5
                                  })
                                }}
                              >
                                <Icon name="plus" size={15} />
                              </button>
                            </div>
                          )
                        })()}
                        <div className="pane-side-workspace-spacer" />
                        <button
                          className="pane-side-workspace-expand"
                          title={workspaceExpanded ? 'Restore split view' : 'Expand workspace'}
                          aria-label={workspaceExpanded ? 'Restore split view' : 'Expand workspace'}
                          onClick={() => toggleWorkspaceExpanded(pane.paneId)}
                        >
                          <Icon name={workspaceExpanded ? 'contract' : 'expand'} size={15} />
                        </button>
                        <button
                          className="pane-side-workspace-close"
                          title="Collapse side workspace"
                          aria-label="Collapse side workspace"
                          onClick={() => setView(pane.paneId, 'session')}
                        >
                          <Icon name="sidePanel" size={16} />
                        </button>
                      </div>
                      <div className="pane-side-workspace-body">
                        {openedWorkspaceViews.has('files') && (
                          <div
                            className={`pane-side-workspace-view${activeWorkspace === 'files' ? ' is-active' : ''}`}
                          >
                            <SessionFilesWorkspace
                              sessionId={pane.sessionId}
                              cwd={pane.opts.cwd}
                              selectedPath={paneFile[pane.paneId]?.path}
                              persistenceKey={workspaceStorageKey(pane, 'files')}
                              selectedLine={paneFile[pane.paneId]?.line}
                            />
                          </div>
                        )}
                        {/* Keep the session browser mounted so history, forms, and
                        authenticated state survive workspace tab changes. The outer
                        active flag hides its native WebContentsView while another
                        workspace tab is selected. */}
                        {openedWorkspaceViews.has('browser') && (
                          <div
                            className={`pane-side-workspace-view${activeWorkspace === 'browser' ? ' is-active' : ''}`}
                          >
                            <BrowserWorkspace
                              viewId={`pane-${pane.paneId}-b`}
                              tabs={paneBrowserTabs[pane.paneId] ?? []}
                              activeTabId={browserTabStore.current.getActive(pane.paneId) ?? -1}
                              active={activeWorkspace === 'browser'}
                              onAddTab={(url) => addBrowserTab(pane.paneId, url)}
                              onCloseTab={(id) => closeBrowserTab(pane.paneId, id)}
                              onUpdateTab={(id, patch) => updateBrowserTab(pane.paneId, id, patch)}
                              onActivate={(id) => registerBrowserTarget(pane.paneId, id)}
                              onPick={
                                pane.sessionId
                                  ? (p) => pickBus.emit(pane.sessionId as string, p)
                                  : undefined
                              }
                            />
                          </div>
                        )}
                        {openedWorkspaceViews.has('plan') && planArtifact && (
                          <ArtifactWorkspaceView
                            artifact={planArtifact}
                            isPlan
                            active={activeWorkspace === 'plan'}
                            pane={pane}
                            copiedArtifactId={copiedArtifactId}
                            setCopiedArtifactId={setCopiedArtifactId}
                          />
                        )}
                        {openedWorkspaceViews.has('artifact') && selectedArtifact && (
                          <ArtifactWorkspaceView
                            artifact={selectedArtifact}
                            isPlan={false}
                            active={activeWorkspace === 'artifact'}
                            pane={pane}
                            artifacts={artifacts}
                            onArtifactSelect={(id) =>
                              setPaneArtifactId((current) => ({
                                ...current,
                                [pane.paneId]: id
                              }))
                            }
                            copiedArtifactId={copiedArtifactId}
                            setCopiedArtifactId={setCopiedArtifactId}
                          />
                        )}
                        {openedWorkspaceViews.has('diff') && (
                          <div
                            className={`pane-side-workspace-view${activeWorkspace === 'diff' ? ' is-active' : ''}`}
                          >
                            <div
                              style={{
                                display: 'flex',
                                flexDirection: 'column',
                                width: '100%',
                                height: '100%',
                                minWidth: 0,
                                minHeight: 0,
                                background: 'var(--bg)'
                              }}
                            >
                              <DiffPanel
                                // An explicit repo pick wins over the routed path, which wins
                                // over the session's cwd. Keyed by pane so two panes on the
                                // same session can sit on different repos.
                                path={
                                  diffRepo[pane.paneId] ??
                                  paneDiff[pane.paneId]?.path ??
                                  pane.opts.cwd
                                }
                                initialFile={paneDiff[pane.paneId]?.file}
                                turnSource={paneDiff[pane.paneId]?.turnSource}
                                workspaceMode
                                headerLeft={
                                  <DiffRepoTabs
                                    sessionId={pane.sessionId}
                                    value={
                                      diffRepo[pane.paneId] ??
                                      paneDiff[pane.paneId]?.path ??
                                      pane.opts.cwd
                                    }
                                    onChange={(path) =>
                                      setDiffRepo((m) => ({ ...m, [pane.paneId]: path }))
                                    }
                                  />
                                }
                              />
                            </div>
                          </div>
                        )}
                        {/* This session's own dev-server logs — LogsPanel scoped to the
                      session's branch, so it shows only this session's stack(s). */}
                        {openedWorkspaceViews.has('logs') && (
                          <div
                            className={`pane-side-workspace-view${activeWorkspace === 'logs' ? ' is-active' : ''}`}
                          >
                            <div
                              style={{
                                display: 'flex',
                                flexDirection: 'column',
                                width: '100%',
                                height: '100%',
                                minWidth: 0,
                                minHeight: 0,
                                background: 'var(--bg)'
                              }}
                            >
                              <SessionLogs
                                sessionId={pane.sessionId}
                                cwd={pane.opts.cwd}
                                repos={repos}
                                gitBranch={
                                  sessions.find((s) => s.sessionId === pane.sessionId)?.gitBranch
                                }
                              />
                            </div>
                          </div>
                        )}
                        {/* This session's source control — its changes, its PRs and the
                      review threads on them. */}
                        {openedWorkspaceViews.has('git') && (
                          <div
                            className={`pane-side-workspace-view${activeWorkspace === 'git' ? ' is-active' : ''}`}
                          >
                            <div
                              style={{
                                display: 'flex',
                                flexDirection: 'column',
                                width: '100%',
                                height: '100%',
                                minWidth: 0,
                                minHeight: 0,
                                background: 'var(--bg)'
                              }}
                            >
                              <GitDock sessionId={pane.sessionId} cwd={pane.opts.cwd} />
                            </div>
                          </div>
                        )}
                        {openedWorkspaceViews.has('subagents') && (
                          <div
                            className={`pane-side-workspace-view${activeWorkspace === 'subagents' ? ' is-active' : ''}`}
                          >
                            <SubagentsWorkspace
                              agents={
                                sessions.find((session) => session.sessionId === pane.sessionId)
                                  ?.subagents ?? []
                              }
                            />
                          </div>
                        )}
                        {openedWorkspaceViews.has('terminal') &&
                          paneSideTerminalId[pane.paneId] && (
                            <div
                              className={`pane-side-workspace-view${activeWorkspace === 'terminal' ? ' is-active' : ''}`}
                            >
                              <TerminalPane id={paneSideTerminalId[pane.paneId]} />
                            </div>
                          )}
                        {openedWorkspaceViews.has('terminal') &&
                          !paneSideTerminalId[pane.paneId] && (
                            <div
                              className={`pane-side-workspace-view${activeWorkspace === 'terminal' ? ' is-active' : ''}`}
                            >
                              <p>The previous terminal is no longer running.</p>
                              <button type="button" onClick={() => void openSideTerminal(pane)}>
                                Start terminal
                              </button>
                            </div>
                          )}
                      </div>
                    </aside>
                  </div>
                )}
              </div>
            </div>
          </div>
        )
      })}
      {workspaceMenu &&
        (() => {
          const pane = panes.find((candidate) => candidate.paneId === workspaceMenu.paneId)
          if (!pane) return null
          const items: ContextMenuItem[] = [
            { label: 'Files', icon: 'folder', onClick: () => setView(pane.paneId, 'files') },
            { label: 'Side chat', icon: 'sideChat', onClick: () => onSplitPane(pane) },
            { label: 'Browser', icon: 'globe', onClick: () => void openNewPaneBrowserTab(pane) },
            { label: 'Review', icon: 'diff', onClick: () => void openPaneDiff(pane) },
            { label: 'Git', icon: 'branch', onClick: () => setView(pane.paneId, 'git') },
            { label: 'Logs', icon: 'logs', onClick: () => setView(pane.paneId, 'logs') },
            ...(paneArtifacts[pane.paneId]?.some(
              (artifact) =>
                artifact.uri.startsWith('wuphftree-plan://') ||
                artifact.title.toLowerCase() === 'plan.md'
            )
              ? [
                  {
                    label: 'Plan',
                    icon: 'notebook',
                    onClick: () => {
                      const plan = paneArtifacts[pane.paneId]?.find(
                        (artifact) =>
                          artifact.uri.startsWith('wuphftree-plan://') ||
                          artifact.title.toLowerCase() === 'plan.md'
                      )
                      if (plan) {
                        setPaneArtifactId((current) => ({
                          ...current,
                          [pane.paneId]: plan.id
                        }))
                      }
                      setView(pane.paneId, 'plan')
                    }
                  } satisfies ContextMenuItem
                ]
              : []),
            ...((paneArtifacts[pane.paneId]?.length ?? 0) > 0
              ? [
                  {
                    label: 'Artifacts',
                    icon: 'sparkles',
                    onClick: () => setView(pane.paneId, 'artifact')
                  } satisfies ContextMenuItem
                ]
              : []),
            {
              label: 'Terminal',
              icon: 'terminalSquare',
              onClick: () => void openSideTerminal(pane)
            }
          ]
          return (
            <ContextMenu
              x={workspaceMenu.x}
              y={workspaceMenu.y}
              upY={workspaceMenu.upY}
              alignLeft
              items={items}
              onClose={() => setWorkspaceMenu(null)}
            />
          )
        })()}
      {/* One per boundary between content columns, spanning every row so a 'grid'
          layout resizes the whole column rather than a single cell. Rendered after
          the panes so its widened grab strip sits over their edges. */}
      {Array.from({ length: colCount - 1 }, (_, k) => k + 1).map((col) => (
        <div
          key={`divider-${col}`}
          className="pane-divider"
          style={{ gridColumn: 2 * col, gridRow: '1 / -1' }}
          title="Drag to resize · double-click for an even split"
          onMouseDown={(e) => startColResize(col, e)}
          onDoubleClick={() => saveFracs(null)}
        />
      ))}
    </div>
  )
}

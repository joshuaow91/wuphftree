import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { Sidebar } from '../sidebar/Sidebar'
import { TerminalsTab } from '../panes/TerminalsTab'
import { DiffRepoTabs } from '../diff/DiffRepoTabs'
import { DiffModal } from '../diff/DiffModal'
import { diffBus, type DiffTurnSource } from '../lib/diffBus'
import { prBus } from '../lib/prBus'
import { CommandPalette } from './CommandPalette'
import { ShortcutsModal } from './ShortcutsModal'
import { themeStore } from '../themes/themeStore'
import { IconButton } from '../components/Button'
import { useSettings } from '../lib/settingsStore'
import { terminalBus } from '../lib/terminalBus'
import { useWorkspaceFocused, workspaceBus } from '../lib/workspaceBus'
import { paletteBus } from '../lib/paletteBus'
import { WaitingJump } from './WaitingJump'
import { RocketFx } from './RocketFx'
import { SHORTCUTS, shortcuts, matchesChord, useShortcut } from '../lib/shortcuts'
import { browserRouter } from '../lib/browserRouter'
import { alertDialog, ConfirmHost } from '../components/Confirm'
import { PetOverlay } from '../pet/PetOverlay'
import { Icon } from '../components/Icon'
import { AppFooter } from './AppFooter'
// Deliberately outside src/: the main process reads this same file from disk to
// play notification sounds (app.getAppPath() + build/sounds, like build/icon.png),
// so keeping one canonical copy stops the footer button and notifications drifting
// onto different recordings.
import wuphftreeSound from '../../build/sounds/wuphftree.mp3'

const GitHubTab = lazy(() => import('../github/GitHubTab').then((m) => ({ default: m.GitHubTab })))
const ScheduledTab = lazy(() =>
  import('../scheduled/ScheduledTab').then((m) => ({ default: m.ScheduledTab }))
)
const DatadogTab = lazy(() =>
  import('../datadog/DatadogTab').then((m) => ({ default: m.DatadogTab }))
)
const MongoTab = lazy(() => import('../mongo/MongoTab').then((m) => ({ default: m.MongoTab })))
const KnowledgeTab = lazy(() =>
  import('../knowledge/KnowledgeTab').then((m) => ({ default: m.KnowledgeTab }))
)
const SettingsTab = lazy(() =>
  import('../settings/SettingsTab').then((m) => ({ default: m.SettingsTab }))
)
const DiffPanel = lazy(() => import('../diff/DiffPanel').then((m) => ({ default: m.DiffPanel })))
const ThemeDockPanel = lazy(() =>
  import('../themes/ThemePicker').then((m) => ({ default: m.ThemeDockPanel }))
)

function LazySurface({ children }: { children: React.ReactNode }): JSX.Element {
  return <Suspense fallback={<div className="view-loading">Loading…</div>}>{children}</Suspense>
}

type TabId =
  'terminals' | 'github' | 'scheduled' | 'datadog' | 'mongo' | 'knowledge' | 'notes' | 'settings'

interface HistoryTarget {
  tab: TabId
  sessionId?: string
}

interface TabDef {
  id: TabId
  label: string
}

interface GroupDef {
  id: string
  label: string
  icon: string
  views: TabDef[]
}

// Nine flat destinations were too many to scan, so they're grouped by what you're
// doing. `activeTab` stays the concrete view id, so routing (diffBus, terminalBus,
// persistence) is unchanged — only the navigation is restructured.
const GROUPS: GroupDef[] = [
  {
    id: 'agents',
    label: 'Agents',
    icon: 'terminal',
    views: [
      { id: 'terminals', label: 'Sessions' },
      { id: 'github', label: 'GitHub' },
      { id: 'scheduled', label: 'Scheduled' }
    ]
  },
  {
    id: 'ops',
    label: 'Ops',
    icon: 'gauge',
    views: [{ id: 'datadog', label: 'Datadog' }]
  },
  {
    id: 'data',
    label: 'Data',
    icon: 'database',
    views: [
      { id: 'mongo', label: 'Mongo' },
      { id: 'knowledge', label: 'Knowledge' }
    ]
  }
]

const ALL_VIEWS: TabDef[] = GROUPS.flatMap((g) => g.views)

// The nav flattened to one icon per view, for the sidebar footer. `group` marks the
// boundaries so the footer can separate Agents · Ops · Data.
export interface NavView {
  id: TabId
  label: string
  icon: string
  group: string
}
const NAV_VIEWS: NavView[] = [
  { id: 'github', label: 'GitHub', icon: 'pr', group: 'agents' },
  { id: 'scheduled', label: 'Scheduled', icon: 'scheduled', group: 'agents' },
  { id: 'datadog', label: 'Datadog', icon: 'dog', group: 'ops' },
  { id: 'mongo', label: 'Mongo', icon: 'database', group: 'data' },
  { id: 'knowledge', label: 'Knowledge', icon: 'brain', group: 'data' }
]

// A single reused Audio instance for the footer's play-sound button. Resetting
// currentTime before play lets rapid clicks replay from the start.
const wuphftreeAudio = new Audio(wuphftreeSound)
function playWuphftree(): void {
  wuphftreeAudio.currentTime = 0
  void wuphftreeAudio.play()
}

// A persistent tab layer (kept mounted so PTYs/page state survive) that animates
// in when it becomes active and out when you switch away. On exit it pops to an
// absolute overlay so the outgoing layer fades over the incoming one instead of
// briefly stacking below it in normal flow, then hides once the animation ends.
function TabLayer({ active, children }: { active: boolean; children: React.ReactNode }) {
  const [phase, setPhase] = useState<'in' | 'out' | 'off'>(active ? 'in' : 'off')
  const was = useRef(active)
  useEffect(() => {
    if (active) setPhase('in')
    else if (was.current) {
      setPhase('out')
      const t = setTimeout(() => setPhase('off'), 320)
      was.current = active
      return () => clearTimeout(t)
    }
    was.current = active
  }, [active])
  const cls =
    phase === 'in' ? 'tab-layer tab-in' : phase === 'out' ? 'tab-layer tab-out' : 'tab-layer'
  return (
    <div className={cls} style={phase === 'off' ? { display: 'none' } : undefined}>
      {children}
    </div>
  )
}

function TabPanel({ tab }: { tab: Exclude<TabId, 'terminals'> }) {
  let content: React.ReactNode
  switch (tab) {
    case 'github':
      content = <GitHubTab />
      break
    case 'scheduled':
      content = <ScheduledTab />
      break
    case 'datadog':
      content = <DatadogTab />
      break
    case 'mongo':
      content = <MongoTab />
      break
    case 'knowledge':
      content = <KnowledgeTab />
      break
    case 'notes':
      content = null
      break
    case 'settings':
      content = <SettingsTab />
      break
  }
  return <LazySurface>{content}</LazySurface>
}

export function AppShell() {
  const _settings = useSettings()
  // One opacity for the whole app: drives the chrome glass (--app-opacity) and
  // the terminal alpha (--term-opacity) together.
  const _appOpacity = _settings?.appOpacity ?? 0.9
  useEffect(() => {
    const r = document.documentElement.style
    r.setProperty('--app-opacity', String(_appOpacity))
    r.setProperty('--term-opacity', String(_appOpacity))
    window.dispatchEvent(new Event('term-opacity'))
  }, [_appOpacity])
  const [activeTab, setActiveTab] = useState<TabId>(() => {
    const saved = localStorage.getItem('harness:activeTab')
    // Some ids are no longer tabs — don't restore them.
    const gone = [
      'memory',
      'artifacts',
      'changes',
      'browser',
      'deploys',
      'issues',
      'myprs',
      'sprint',
      'notes'
    ]
    return saved && !gone.includes(saved) ? (saved as TabId) : 'terminals'
  })
  const [sidebarOpen, setSidebarOpen] = useState(
    () => localStorage.getItem('harness:sidebarOpen') !== '0'
  )
  const toggleNotes = (): void => {
    // Renderer updates can arrive before the new preload is loaded on restart.
    if (window.api.obsidian.toggleWindow)
      void window.api.obsidian
        .toggleWindow()
        .catch((error) => alertDialog('Could not open Notes', String(error)))
    else
      void alertDialog(
        'Restart WUPHFtree to enable floating Notes',
        'The running app has the older Notes integration. Your session will stay open; Notes will not replace it.'
      )
  }
  const history = useRef<HistoryTarget[]>([{ tab: activeTab }])
  const historyIndex = useRef(0)
  const replayingHistory = useRef(false)
  const [historyVersion, setHistoryVersion] = useState(0)
  const focusedSessionId = useWorkspaceFocused()
  const navigate = (next: TabId): void => {
    const current = history.current[historyIndex.current]
    if (next === activeTab && current.tab === next && !current.sessionId) return
    history.current = [...history.current.slice(0, historyIndex.current + 1), { tab: next }]
    historyIndex.current = history.current.length - 1
    setHistoryVersion((v) => v + 1)
    setActiveTab(next)
  }
  const moveHistory = (delta: -1 | 1): void => {
    const next = historyIndex.current + delta
    if (next < 0 || next >= history.current.length) return
    historyIndex.current = next
    setHistoryVersion((v) => v + 1)
    const target = history.current[next]
    replayingHistory.current = true
    setActiveTab(target.tab)
    if (target.sessionId)
      window.setTimeout(() => workspaceBus.act()?.focus(target.sessionId as string), 0)
    window.setTimeout(() => {
      replayingHistory.current = false
    }, 50)
  }
  useEffect(() => {
    localStorage.setItem('harness:sidebarOpen', sidebarOpen ? '1' : '0')
  }, [sidebarOpen])
  useEffect(() => {
    // Navigation can also come from shortcuts, menus and deep links. Fold those into
    // the same history unless back/forward already positioned us on that entry.
    if (history.current[historyIndex.current].tab !== activeTab) {
      history.current = [...history.current.slice(0, historyIndex.current + 1), { tab: activeTab }]
      historyIndex.current = history.current.length - 1
      setHistoryVersion((v) => v + 1)
    }
    localStorage.setItem('harness:activeTab', activeTab)
    // The Terminals tab stays mounted but display:none when hidden; returning to
    // it leaves xterm un-painted (blank). Nudge a refit/repaint on the way back.
    if (activeTab === 'terminals') {
      const t = setTimeout(() => window.dispatchEvent(new Event('resize')), 50)
      return () => clearTimeout(t)
    }
  }, [activeTab])
  useEffect(() => {
    if (replayingHistory.current || activeTab !== 'terminals' || !focusedSessionId) return
    const current = history.current[historyIndex.current]
    if (current.tab === 'terminals' && current.sessionId === focusedSessionId) return
    history.current = [
      ...history.current.slice(0, historyIndex.current + 1),
      { tab: 'terminals', sessionId: focusedSessionId }
    ]
    historyIndex.current = history.current.length - 1
    setHistoryVersion((v) => v + 1)
  }, [activeTab, focusedSessionId])

  // Which group the current view belongs to (undefined while Settings is open).
  const activeGroup = GROUPS.find((g) => g.views.some((v) => v.id === activeTab))
  // Returning to a group reopens the view you left it on, not always the first.
  const lastView = useRef<Record<string, TabId>>({})
  useEffect(() => {
    if (activeGroup) lastView.current[activeGroup.id] = activeTab
  }, [activeTab, activeGroup])
  // Guard against an out-of-range nav-group key (e.g. a stale ⌘N binding) so a missing
  // group is a no-op, never a crash.
  const openGroup = (g: GroupDef | undefined): void => {
    if (g) setActiveTab(lastView.current[g.id] ?? g.views[0].id)
  }

  // The right dock is reserved for contextual views such as diffs and theme preview.
  // Notes floats independently of the contextual dock and session layout.
  const [diffPath, setDiffPath] = useState<string>('')
  const [diffFile, setDiffFile] = useState<string>('')
  const [diffTurn, setDiffTurn] = useState<DiffTurnSource | undefined>(undefined)
  // An explicit repo pick for a multi-repo session; cleared whenever a new diff is
  // routed in, so the incoming path always wins over a stale selection.
  const [diffRepo, setDiffRepo] = useState<string | null>(null)
  const [dock, setDock] = useState<'theme' | 'diff' | null>(null)

  // Open/close animates the contextual dock column, so the main content is
  // pushed smoothly and the panel grows out from under the
  // right edge. Keep the panel mounted (dockVisible) and its content (shownDock) while
  // the column eases back to 0 on close.
  const [dockClosing, setDockClosing] = useState(false)
  const lastDock = useRef(dock)
  useEffect(() => {
    if (dock) {
      lastDock.current = dock
      setDockClosing(false)
    } else if (lastDock.current) {
      setDockClosing(true)
      const t = setTimeout(() => {
        setDockClosing(false)
        lastDock.current = null
      }, 340)
      return () => clearTimeout(t)
    }
  }, [dock])
  const dockVisible = !!dock || dockClosing
  const shownDock = dock ?? (dockClosing ? lastDock.current : null)
  useEffect(() => prBus.subscribe(() => setActiveTab('github')), [])
  const RIGHT_PANEL_MIN = 340
  const [dockWidth, setDockWidth] = useState(() =>
    Math.max(
      Number(
        localStorage.getItem('harness:dockWidth') ?? localStorage.getItem('harness:notesWidth')
      ) || 460,
      RIGHT_PANEL_MIN
    )
  )
  useEffect(() => {
    localStorage.setItem('harness:dockWidth', String(dockWidth))
  }, [dockWidth])

  // Drag the contextual dock's left edge to resize (it is pinned to the right).
  // While dragging the divider, suppress the column transition so the panel
  // tracks the pointer 1:1 instead of easing behind it.
  const [dockResizing, setDockResizing] = useState(false)
  const startDockResize = (e: React.MouseEvent): void => {
    e.preventDefault()
    setDockResizing(true)
    const onMove = (ev: MouseEvent): void =>
      setDockWidth(
        Math.max(
          RIGHT_PANEL_MIN,
          Math.min(
            Math.max(window.innerWidth - ev.clientX, RIGHT_PANEL_MIN),
            Math.round(window.innerWidth * 0.7)
          )
        )
      )
    const onUp = (): void => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
      setDockResizing(false)
    }
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }
  const [diffModal, setDiffModal] = useState<{ path: string; title: string } | null>(null)
  const [palette, setPalette] = useState<null | 'all' | 'sessions'>(null)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const settings = useSettings()

  // One central listener matches every registered shortcut chord and invokes the
  // handler its owning component bound via shortcuts.register(). Capture phase so
  // xterm doesn't swallow the combo first. `sessions`-scoped shortcuts only fire
  // while the Sessions tab is the active view.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      for (const def of SHORTCUTS) {
        if (!matchesChord(e, def.keys)) continue
        if (def.scope === 'sessions' && activeTab !== 'terminals') return
        if (!shortcuts.has(def.id)) return
        e.preventDefault()
        e.stopPropagation()
        shortcuts.run(def.id)
        return
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [activeTab])

  // App-level shortcut handlers. Component-owned actions (split/close/focus…)
  // register themselves in TerminalsTab; these are the global ones.
  useShortcut('palette', () => setPalette((p) => (p ? null : 'all')), [])
  useShortcut('jump-to-session', () => setPalette('sessions'), [])
  useShortcut('shortcuts', () => setShortcutsOpen((v) => !v), [])
  useShortcut('open-issues', () => setActiveTab('github'), [])
  useShortcut('settings', () => setActiveTab('settings'), [])
  useShortcut('toggle-notes', toggleNotes, [])
  useShortcut('theme', () => setDock((d) => (d === 'theme' ? null : 'theme')), [])
  useShortcut('nav-group-1', () => openGroup(GROUPS[0]), [])
  useShortcut('nav-group-2', () => openGroup(GROUPS[1]), [])
  useShortcut('nav-group-3', () => openGroup(GROUPS[2]), [])
  // ⌘J / ⌘⇧J are owned by <WaitingJump/> (mounted below) so its live-data
  // subscription doesn't re-render the whole shell.

  // The sidebar's launcher row opens the same palette as ⌘K.
  useEffect(() => paletteBus.subscribe(() => setPalette('all')), [])

  // Native menu clicks route through the same shortcut registry as the keys.
  // `goto:<view>` items navigate directly; everything else is a registry action.
  // Guarded: the preload only gains `menu` on an app restart, so until then
  // (renderer HMR ran but preload didn't) it's absent — don't crash the render.
  useEffect(
    () =>
      window.api.menu?.onAction?.((id) => {
        if (id === 'goto:notes') toggleNotes()
        else if (id.startsWith('goto:')) setActiveTab(id.slice(5) as TabId)
        else shortcuts.run(id)
      }),
    []
  )

  // Sidebar diff shortcuts: focus the Changes tab, or pop a quick diff modal.
  useEffect(
    () =>
      diffBus.onTab((path, file, turnSource) => {
        setDiffPath(path)
        setDiffRepo(null)
        setDiffFile(file ?? '')
        setDiffTurn(turnSource)
        setDock('diff')
      }),
    []
  )
  useEffect(() => diffBus.onModal((path, title) => setDiffModal({ path, title })), [])

  // Jump to the Terminals tab whenever something requests a new terminal.
  useEffect(
    () =>
      terminalBus.subscribe((opts) => {
        const target: HistoryTarget = { tab: 'terminals', sessionId: opts.sessionId }
        const current = history.current[historyIndex.current]
        if (current.tab !== target.tab || current.sessionId !== target.sessionId) {
          history.current = [...history.current.slice(0, historyIndex.current + 1), target]
          historyIndex.current = history.current.length - 1
          setHistoryVersion((v) => v + 1)
        }
        setActiveTab('terminals')
      }),
    []
  )

  // Embedded webviews asking to open a link in a new tab -> route to the view it
  // came from (e.g. the Issues tab opens it in its own tab strip), else fall back
  // to the Browser workspace. Never yanks you off the current app tab.
  useEffect(
    () =>
      window.api.browser.onOpenTab(({ url, sourceId }) => browserRouter.dispatch(url, sourceId)),
    []
  )

  // Apply the saved theme once settings load (and whenever it changes).
  useEffect(() => {
    if (settings?.themeName) themeStore.apply(settings.themeName)
  }, [settings?.themeName])

  useEffect(() => {
    const root = document.documentElement
    root.style.setProperty('--ui-font-size', `${settings?.uiFontSize ?? 13}px`)
    root.style.setProperty('--code-font-size', `${settings?.codeFontSize ?? 12}px`)
    root.dataset.fontSmoothing = settings?.fontSmoothing === false ? 'off' : 'on'
  }, [settings?.codeFontSize, settings?.fontSmoothing, settings?.uiFontSize])

  return (
    <div
      className={`shell${sidebarOpen ? '' : ' sidebar-closed'}${dock ? ' context-dock-open' : ''}${dockResizing ? ' resizing' : ''}`}
      style={{ ['--context-dock-w']: `${dockWidth}px` } as React.CSSProperties}
    >
      {diffModal && (
        <DiffModal
          path={diffModal.path}
          title={diffModal.title}
          onClose={() => setDiffModal(null)}
        />
      )}
      {palette && (
        <CommandPalette
          tabs={ALL_VIEWS.map((t) => ({ id: t.id, label: t.label }))}
          navigate={(t) => setActiveTab(t as TabId)}
          scope={palette}
          onClose={() => setPalette(null)}
        />
      )}
      {shortcutsOpen && <ShortcutsModal onClose={() => setShortcutsOpen(false)} />}

      <div className="app-history-controls" data-history-version={historyVersion}>
        <button
          type="button"
          title={sidebarOpen ? 'Collapse sidebar' : 'Expand sidebar'}
          onClick={() => setSidebarOpen((v) => !v)}
        >
          <Icon name="sidebar" size={16} />
        </button>
        <button
          type="button"
          title="Back"
          disabled={historyIndex.current === 0}
          onClick={() => moveHistory(-1)}
        >
          <Icon name="back" size={17} />
        </button>
        <button
          type="button"
          title="Forward"
          disabled={historyIndex.current >= history.current.length - 1}
          onClick={() => moveHistory(1)}
        >
          <Icon name="forward" size={17} />
        </button>
        {!sidebarOpen && (
          <button
            type="button"
            title="New chat"
            aria-label="New chat"
            onClick={() => workspaceBus.act()?.openNewSession('tab')}
          >
            <Icon name="edit" size={17} />
          </button>
        )}
      </div>
      {sidebarOpen && (
        <button
          type="button"
          className="app-sidebar-search"
          title="Search · Command palette (⌘K)"
          aria-label="Open command palette"
          onClick={() => paletteBus.open()}
        >
          <Icon name="search" size={16} />
        </button>
      )}
      {!sidebarOpen && <div className="app-sidebar-hover-edge" aria-hidden="true" />}
      <Sidebar
        navViews={NAV_VIEWS}
        activeTab={activeTab}
        onNavigate={(id) => navigate(id as TabId)}
        themeOpen={dock === 'theme'}
        shortcutsOpen={shortcutsOpen}
        onToggleTheme={() => setDock((current) => (current === 'theme' ? null : 'theme'))}
        onToggleShortcuts={() => setShortcutsOpen((current) => !current)}
        onPlaySound={playWuphftree}
      />

      <div className="main">
        <div className="tab-content">
          {/* Terminals + browser stay mounted so PTYs and page state survive tab switches. */}
          <TabLayer active={activeTab === 'terminals'}>
            <TerminalsTab />
          </TabLayer>
          {activeTab !== 'terminals' && (
            // Keyed by the view so switching sub-tabs re-mounts and plays swap-in.
            <div key={activeTab} className="tab-layer view-swap">
              <TabPanel tab={activeTab} />
            </div>
          )}
        </div>
      </div>

      <aside className="context-dock" style={{ display: dockVisible ? 'flex' : 'none' }}>
        <div className="context-dock-resize" onMouseDown={startDockResize} title="Drag to resize" />
        {shownDock === 'diff' && (
          <div className="dock-item">
            <LazySurface>
              <DiffPanel
                path={diffRepo ?? diffPath}
                initialFile={diffFile}
                turnSource={diffTurn}
                initialBranchMode
                headerLeft={
                  <>
                    <IconButton
                      icon="close"
                      size="sm"
                      variant="ghost"
                      title="Close diff"
                      onClick={() => setDock(null)}
                    />
                    <DiffRepoTabs
                      sessionId={diffTurn?.key}
                      value={diffRepo ?? diffPath}
                      onChange={setDiffRepo}
                    />
                  </>
                }
              />
            </LazySurface>
          </div>
        )}
        {shownDock === 'theme' && (
          <div className="dock-item">
            <LazySurface>
              <ThemeDockPanel onClose={() => setDock(null)} />
            </LazySurface>
          </div>
        )}
      </aside>

      <WaitingJump />
      <RocketFx />
      <ConfirmHost />
      {settings?.petEnabled && <PetOverlay avatarId={settings.petAvatar || 'cocker'} />}
      <AppFooter sessionId={activeTab === 'terminals' ? focusedSessionId : null} />
    </div>
  )
}

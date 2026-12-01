import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import type { TerminalSpawnOptions } from '@shared/types'
import { terminalBus } from '../lib/terminalBus'
import { workspaceBus, type NewSessionMode } from '../lib/workspaceBus'
import { settingsStore, useDefaultSessionDir } from '../lib/settingsStore'
import { agentCommand } from '../lib/launchClaude'
import { sessionAlerts } from '../lib/sessionAlerts'
import { focusTerminal, focusChat, clearTerminal } from '../lib/terminalFocus'
import { useShortcut } from '../lib/shortcuts'
import { diffBus } from '../lib/diffBus'
import { confirmDialog } from '../components/Confirm'
import { Icon } from '../components/Icon'
import { OpenSessionsSync } from '../lib/openSessions'
import { PaneGrid, type Layout, type Pane } from './PaneGrid'
import { NewSessionPicker } from '../sidebar/NewSessionPicker'

interface Tab {
  id: number
  name: string
  panes: Pane[]
  layout: Layout
}

function basename(p: string): string {
  return p.split('/').filter(Boolean).pop() ?? p
}

const LAYOUTS: { key: Layout; title: string }[] = [
  { key: 'cols', title: 'Columns (side by side)' },
  { key: 'rows', title: 'Rows (stacked)' },
  { key: 'grid', title: 'Grid' },
  { key: 'mainGrid', title: 'Main + grid' }
]

export function TerminalsTab() {
  const terminalsRef = useRef<HTMLDivElement>(null)
  const [tabs, setTabs] = useState<Tab[]>([])
  const [activeId, setActiveId] = useState<number | null>(null)
  const [focusedPaneId, setFocusedPaneId] = useState<number | null>(null)
  const [layoutPalette, setLayoutPalette] = useState<{ x: number; y: number }>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('harness:layoutPalette') ?? '') as {
        x?: number
        y?: number
      }
      if (Number.isFinite(saved.x) && Number.isFinite(saved.y))
        return { x: saved.x as number, y: saved.y as number }
    } catch {
      /* use the default placement */
    }
    return { x: 12, y: 54 }
  })

  const startLayoutPaletteDrag = (e: ReactPointerEvent<HTMLButtonElement>): void => {
    const host = terminalsRef.current
    const palette = e.currentTarget.parentElement
    if (!host || !palette) return
    e.preventDefault()
    e.stopPropagation()
    const hostRect = host.getBoundingClientRect()
    const paletteRect = palette.getBoundingClientRect()
    const pointerStart = { x: e.clientX, y: e.clientY }
    const positionStart = layoutPalette
    let latest = layoutPalette
    const move = (event: PointerEvent): void => {
      latest = {
        x: Math.max(
          6,
          Math.min(
            hostRect.width - paletteRect.width - 6,
            positionStart.x + event.clientX - pointerStart.x
          )
        ),
        y: Math.max(
          6,
          Math.min(
            hostRect.height - paletteRect.height - 6,
            positionStart.y + event.clientY - pointerStart.y
          )
        )
      }
      setLayoutPalette(latest)
    }
    const stop = (): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', stop)
      localStorage.setItem('harness:layoutPalette', JSON.stringify(latest))
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', stop, { once: true })
  }

  // Rename a pane: relabel it, and persist the session title when it's a session.
  const renamePane = (paneId: number, name: string): void => {
    let sessionId: string | undefined
    setTabs((t) =>
      t.map((tab) => ({
        ...tab,
        panes: tab.panes.map((p) => {
          if (p.paneId !== paneId) return p
          if (p.sessionId) sessionId = p.sessionId
          return { ...p, opts: { ...p.opts, label: name } }
        })
      }))
    )
    if (sessionId) {
      const titles = settingsStore.get()?.sessionTitles ?? {}
      void settingsStore.update({
        sessionTitles: { ...titles, [sessionId]: name }
      })
    }
  }
  const tabCounter = useRef(1)
  const paneCounter = useRef(1)
  const defaultDir = useDefaultSessionDir()
  // Which mode the open New-session picker will place its result in (null = closed).
  const [newSessionMode, setNewSessionMode] = useState<NewSessionMode | null>(null)

  const active = tabs.find((t) => t.id === activeId) ?? null

  // Keep-alive: the last 10 visited windows stay MOUNTED (hidden at display:none) so
  // switching back is instant — no xterm rebuild, and chat panes keep their in-memory
  // transcript (the ChatTimeline re-renders on show, see its visibility remount). Beyond
  // 10, windows mount on demand. The active id is front-loaded so a brand-new window
  // renders before the LRU effect runs; since-closed windows drop out.
  const [keepAlive, setKeepAlive] = useState<number[]>([])
  useEffect(() => {
    if (activeId == null) return
    setKeepAlive((prev) => [activeId, ...prev.filter((id) => id !== activeId)].slice(0, 10))
  }, [activeId])
  const renderWindows = (
    activeId != null ? [activeId, ...keepAlive.filter((id) => id !== activeId)] : keepAlive
  )
    .slice(0, 10)
    .map((id) => tabs.find((t) => t.id === id))
    .filter((t): t is Tab => !!t)
  // Only a genuinely-new session animates in; a switch back to an already-mounted window
  // is instant (no swap animation).
  const seen = useRef<Set<number>>(new Set())
  useEffect(() => {
    for (const w of renderWindows) seen.current.add(w.id)
  })

  // Move focus to the adjacent pane in a direction (Cmd+Option+Arrow), picking the
  // nearest pane that way by its on-screen rectangle.
  const movePaneFocus = (dir: 'left' | 'right' | 'up' | 'down'): void => {
    if (!active || active.panes.length < 2) return
    const els = Array.from(
      document.querySelectorAll<HTMLElement>('.terminals-grid > .term-panel[data-pane-id]')
    )
    const rects = els.map((el) => ({
      id: Number(el.dataset.paneId),
      r: el.getBoundingClientRect()
    }))
    const curId = focusedPaneId ?? active.panes[0].paneId
    const cur = rects.find((x) => x.id === curId)
    if (!cur) return
    const cx = cur.r.left + cur.r.width / 2
    const cy = cur.r.top + cur.r.height / 2
    let best: number | null = null
    let bestScore = Infinity
    for (const cand of rects) {
      if (cand.id === curId) continue
      const dx = cand.r.left + cand.r.width / 2 - cx
      const dy = cand.r.top + cand.r.height / 2 - cy
      let inDir = false
      let primary = 0
      let secondary = 0
      if (dir === 'left') ((inDir = dx < -5), (primary = -dx), (secondary = Math.abs(dy)))
      if (dir === 'right') ((inDir = dx > 5), (primary = dx), (secondary = Math.abs(dy)))
      if (dir === 'up') ((inDir = dy < -5), (primary = -dy), (secondary = Math.abs(dx)))
      if (dir === 'down') ((inDir = dy > 5), (primary = dy), (secondary = Math.abs(dx)))
      if (!inDir) continue
      const score = primary + secondary * 2 // favor panes aligned on the axis
      if (score < bestScore) {
        bestScore = score
        best = cand.id
      }
    }
    if (best == null) return
    setFocusedPaneId(best)
    const pane = active.panes.find((p) => p.paneId === best)
    if (pane) {
      focusTerminal(pane.terminalId)
      if (pane.sessionId) {
        focusChat(pane.sessionId)
        sessionAlerts.clear(pane.sessionId)
      }
    }
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (!(e.metaKey && e.altKey) || e.ctrlKey) return
      const dir = (
        {
          ArrowLeft: 'left',
          ArrowRight: 'right',
          ArrowUp: 'up',
          ArrowDown: 'down'
        } as const
      )[e.key]
      if (!dir) return
      e.preventDefault()
      e.stopPropagation()
      movePaneFocus(dir)
    }
    // Capture phase so xterm doesn't consume the combo first.
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, focusedPaneId])

  // The focus ring is driven by :focus-within, but clicking non-focusable chrome
  // (the drag-region titlebar, empty rail) doesn't blur the terminal, so the ring
  // would linger. Blur the focused pane when a click lands outside any pane.
  useEffect(() => {
    const onDown = (e: MouseEvent): void => {
      const t = e.target as HTMLElement | null
      if (t?.closest('.term-panel')) return // clicking into a pane keeps focus
      const active = document.activeElement as HTMLElement | null
      if (active?.closest('.term-panel')) active.blur()
    }
    document.addEventListener('mousedown', onDown, true)
    return () => document.removeEventListener('mousedown', onDown, true)
  }, [])

  const sessionIdOf = (opts: TerminalSpawnOptions): string | undefined =>
    opts.sessionId ??
    opts.initialCommand?.match(
      /(?:--(?:resume|session-id)\s+|\bcodex\s+resume\s+)([a-f0-9-]{8,})/i
    )?.[1]

  const makePane = async (opts: TerminalSpawnOptions): Promise<Pane> => {
    const sessionId = sessionIdOf(opts)
    const terminalId = sessionId ? '' : await window.api.terminal.create(opts)
    return {
      paneId: paneCounter.current++,
      terminalId,
      opts,
      providerId: opts.providerId,
      sessionId
    }
  }

  // `tabs` read inside the bus subscription would be the mount-time closure, so
  // keep a ref for the already-open lookup below.
  const tabsRef = useRef<Tab[]>([])
  tabsRef.current = tabs

  // Each opened session becomes its own tab — unless it's already open, in which
  // case go to it. Resuming a session you already have open should switch to it,
  // not stack a duplicate tab on the same conversation.
  const openTab = async (opts: TerminalSpawnOptions): Promise<void> => {
    const rid = sessionIdOf(opts)
    if (rid) {
      for (const t of tabsRef.current) {
        const pane = t.panes.find((p) => p.sessionId === rid)
        if (pane) {
          setActiveId(t.id)
          setFocusedPaneId(pane.paneId)
          focusTerminal(pane.terminalId)
          if (pane.sessionId) focusChat(pane.sessionId)
          return
        }
      }
    }
    const pane = await makePane(opts)
    const id = tabCounter.current++
    setTabs((t) => [
      ...t,
      {
        id,
        name: opts.label ?? basename(opts.cwd),
        panes: [pane],
        layout: 'cols'
      }
    ])
    setActiveId(id)
  }
  useEffect(() => terminalBus.subscribe((opts) => void openTab(opts)), [])

  // Publish the window/session structure for the sidebar switcher.
  useEffect(() => {
    workspaceBus.publish(
      tabs.map((t) => ({
        id: t.id,
        name: t.name,
        sessionIds: t.panes.map((p) => p.sessionId).filter((x): x is string => !!x),
        active: t.id === activeId
      }))
    )
    // The focused pane's session in the active window = what's centred on screen.
    const focusedSid = active?.panes.find((p) => p.paneId === focusedPaneId)?.sessionId ?? null
    workspaceBus.publishFocused(focusedSid)
  })

  {
    const findPane = (sid: string): { tab: Tab; pane: Pane } | null => {
      for (const t of tabsRef.current) {
        const pane = t.panes.find((p) => p.sessionId === sid)
        if (pane) return { tab: t, pane }
      }
      return null
    }
    workspaceBus.register({
      focus: (sid) => {
        const hit = findPane(sid)
        if (!hit) return
        setActiveId(hit.tab.id)
        setFocusedPaneId(hit.pane.paneId)
        focusTerminal(hit.pane.terminalId)
      },
      close: (sid) => {
        const hit = findPane(sid)
        if (!hit) return
        if (hit.tab.panes.length === 1) closeTab(hit.tab.id)
        else closePane(hit.tab.id, hit.pane.paneId)
      },
      rekey: (oldSessionId, newSessionId) => {
        setTabs((current) =>
          current.map((tab) => ({
            ...tab,
            panes: tab.panes.map((pane) =>
              pane.sessionId === oldSessionId
                ? {
                    ...pane,
                    sessionId: newSessionId,
                    opts: { ...pane.opts, sessionId: newSessionId }
                  }
                : pane
            )
          }))
        )
      },
      mergeMany: (sessionIds) => {
        // One functional update: merging N sessions with repeated mergeSessions
        // calls would read stale tab state between them.
        if (sessionIds.length < 2) return
        let target: number | null = null
        setTabs((t) => {
          const owning = (sid: string): Tab | undefined =>
            t.find((x) => x.panes.some((p) => p.sessionId === sid))
          const tabs0 = sessionIds.map(owning).filter((x): x is Tab => !!x)
          if (tabs0.length < 2) return t
          const keep = tabs0[0]
          target = keep.id
          const absorbed = new Set(tabs0.slice(1).map((x) => x.id))
          const panes = [...keep.panes, ...tabs0.slice(1).flatMap((x) => x.panes)]
          return t
            .map((x) => (x.id === keep.id ? { ...x, panes, layout: 'grid' as Layout } : x))
            .filter((x) => !absorbed.has(x.id))
        })
        if (target != null) setActiveId(target)
      },
      rename: (windowId, name) => {
        const n = name.trim()
        if (n) setTabs((t) => t.map((x) => (x.id === windowId ? { ...x, name: n } : x)))
      },
      openNewSession: (mode) => openNewSession(mode),
      quickChat: (providerId) => {
        void handleNewSession({ name: '', repos: [], providerId }, 'tab')
      },
      scheduleWithChat: (providerId) => {
        void (async () => {
          const sessionId =
            providerId === 'codex'
              ? await window.api.agent.createSession('codex', defaultDir)
              : crypto.randomUUID()
          const initialDraft = `Help me create a recurring scheduled task. Ask what it should do and when it should run, then confirm the details with me. After I approve, create ~/.wuphftree/schedules/${providerId}-<uuid>.json. Use the same generated value for the JSON id and filename. Include providerId \"${providerId}\", targetSessionId \"${sessionId}\", name, prompt, status \"active\", an RRULE schedule, a readable cadence, numeric updatedAt and nextRunAt timestamps, notifications, source \"wuphftree\", and an empty runs array. This chat owns the schedule and will display its future results.`
          await settingsStore.update({
            scheduledSessionIds: [
              ...new Set([...(settingsStore.get()?.scheduledSessionIds ?? []), sessionId])
            ]
          })
          const opts: TerminalSpawnOptions = {
            cwd: defaultDir,
            providerId,
            sessionId,
            label: 'Set up scheduled task',
            initialDraft,
            initialCommand:
              providerId === 'codex'
                ? await agentCommand(providerId, sessionId)
                : await agentCommand(providerId, undefined, sessionId)
          }
          terminalBus.open(opts)
        })()
      },
      reviewPlan: (providerId, cwd, plan) => {
        void (async () => {
          const sessionId =
            providerId === 'codex'
              ? await window.api.agent.createSession('codex', cwd)
              : crypto.randomUUID()
          const reviewer = providerId === 'codex' ? 'Codex' : 'Claude'
          const initialDraft = `Review the implementation plan below as an independent senior engineer. Check its assumptions against the repository, identify correctness or scope gaps, call out unnecessary complexity, and explain what you would do differently. Do not implement anything yet. End with a revised plan only if changes are warranted.\n\n---\n\n${plan}`
          await settingsStore.update({
            sessionTitles: {
              ...(settingsStore.get()?.sessionTitles ?? {}),
              [sessionId]: `${reviewer} plan review`
            }
          })
          terminalBus.open({
            cwd,
            providerId,
            sessionId,
            label: `${reviewer} plan review`,
            initialDraft,
            initialCommand:
              providerId === 'codex'
                ? await agentCommand(providerId, sessionId)
                : await agentCommand(providerId, undefined, sessionId)
          })
        })()
      },
      openCodexFork: (sessionId, cwd) => {
        void (async () => {
          await settingsStore.update({
            sessionTitles: {
              ...(settingsStore.get()?.sessionTitles ?? {}),
              [sessionId]: 'Forked conversation'
            }
          })
          terminalBus.open({
            cwd,
            providerId: 'codex',
            sessionId,
            label: 'Forked conversation',
            initialCommand: await agentCommand('codex', sessionId)
          })
        })()
      }
    })
  }

  type SavedPane = TerminalSpawnOptions & { _b?: string }
  type SavedLayout = {
    activeIndex?: number
    tabs?: { name: string; layout: Layout; panes: SavedPane[] }[]
  }

  const [restoreErr, setRestoreErr] = useState<string | null>(null)

  // Rebuild tabs/panes from a saved layout. Sessions mount the chat renderer;
  // only standalone shells need a new pty.
  const restoreLayout = async (saved: SavedLayout | null): Promise<void> => {
    if (!saved?.tabs?.length) return
    const rebuilt: Tab[] = []
    for (const st of saved.tabs) {
      const panes: Pane[] = []
      for (const raw of st.panes) {
        const { _b, ...opts } = raw
        if (_b) {
          panes.push({
            paneId: paneCounter.current++,
            terminalId: '',
            opts,
            browserUrl: _b
          })
          continue
        }
        const id =
          opts.sessionId ??
          opts.initialCommand?.match(
            /(?:--(?:session-id|resume)\s+|\bcodex\s+resume\s+)([a-f0-9-]{8,})/i
          )?.[1]
        // Sessions always use the chat renderer and drive themselves via the provider
        // SDK. Shells are independent side-workspace tabs, never session renderers.
        if (id) {
          panes.push({
            paneId: paneCounter.current++,
            terminalId: '',
            opts,
            providerId:
              opts.providerId ?? (opts.initialCommand?.startsWith('codex') ? 'codex' : 'claude'),
            sessionId: id
          })
          continue
        }
        panes.push(await makePane(opts))
      }
      rebuilt.push({
        id: tabCounter.current++,
        name: st.name,
        layout: st.layout,
        panes
      })
    }
    if (rebuilt.length) {
      setTabs(rebuilt)
      setActiveId(rebuilt[Math.min(saved.activeIndex ?? 0, rebuilt.length - 1)].id)
    }
  }

  // Manual recovery: prefer the disk backup (survives an HMR/localStorage wipe),
  // fall back to localStorage. Surfaced via "Restore last layout" in the empty state.
  const restoreLast = async (): Promise<void> => {
    setRestoreErr(null)
    try {
      const json =
        (await window.api.terminal.getLayout()) || localStorage.getItem('harness:terminals') || ''
      const saved = json ? (JSON.parse(json) as SavedLayout) : null
      if (!saved?.tabs?.length) {
        setRestoreErr('No saved layout found.')
        return
      }
      await restoreLayout(saved)
    } catch (e) {
      setRestoreErr((e as Error).message)
    }
  }

  // Restore the saved tab/pane/layout on first mount. Read BOTH mirrors and use
  // whichever has more tabs: the on-disk backup survives a localStorage clobber
  // (e.g. two app instances racing on the same storage), so it's the safer source.
  const hydrated = useRef(false)
  useEffect(() => {
    if (hydrated.current) return
    hydrated.current = true
    const parse = (s: string | null): SavedLayout | null => {
      try {
        return s ? (JSON.parse(s) as SavedLayout) : null
      } catch {
        return null
      }
    }
    void (async () => {
      const local = parse(localStorage.getItem('harness:terminals'))
      let disk: SavedLayout | null = null
      try {
        disk = parse(await window.api.terminal.getLayout())
      } catch {
        /* ignore */
      }
      const pick =
        (disk?.tabs?.length ?? 0) >= (local?.tabs?.length ?? 0) ? (disk ?? local) : (local ?? disk)
      void restoreLayout(pick)
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Persist the layout (without runtime ids).
  useEffect(() => {
    // Never persist an empty layout: a Fast-Refresh remount (HMR) momentarily
    // resets `tabs` to [], and saving that would wipe the real saved layout.
    // Closing the last tab simply leaves the prior layout saved — acceptable.
    if (tabs.length === 0) return
    try {
      const json = JSON.stringify({
        activeIndex: tabs.findIndex((t) => t.id === activeId),
        tabs: tabs.map((t) => ({
          name: t.name,
          layout: t.layout,
          // Standalone diff/logs/git panes are transient split-outs (no persistable
          // resource) — skip them so they don't restore as an empty terminal. Missing
          // one of these kinds is not cosmetic: restoreLayout spawns a real shell pty
          // for anything it finds here and re-persists it as a terminal, so the pane
          // comes back as `$ Git` forever.
          panes: t.panes
            .filter((p) => p.diffPath == null && p.logsSessionId == null && p.gitSessionId == null)
            .map((p) => (p.browserUrl ? { ...p.opts, _b: p.browserUrl } : p.opts))
        }))
      })
      localStorage.setItem('harness:terminals', json)
      // Mirror to a durable disk backup so an HMR/localStorage wipe is recoverable.
      void window.api.terminal.saveLayout(json)
    } catch {
      /* ignore */
    }
  }, [tabs, activeId])

  // Refit terminals when the active tab / its layout / pane count changes.
  useEffect(() => {
    const t = setTimeout(() => window.dispatchEvent(new Event('resize')), 60)
    return () => clearTimeout(t)
  }, [activeId, active?.layout, active?.panes.length])

  const splitWith = async (opts: TerminalSpawnOptions): Promise<void> => {
    if (!active) return openTab(opts)
    const pane = await makePane(opts)
    setTabs((t) => t.map((x) => (x.id === active.id ? { ...x, panes: [...x.panes, pane] } : x)))
  }

  // Free a pane's backing resource when it's truly closed: a browser pane owns a
  // persistent native view (destroyed explicitly, not on unmount), a terminal
  // pane owns a pty.
  const disposePane = (p: Pane): void => {
    if (p.browserUrl != null) void window.api.browserView.destroy(`pane-${p.paneId}`)
    else {
      if (p.terminalId) window.api.terminal.kill(p.terminalId)
      // A chat session has no pty — end its streaming query so it doesn't leak or
      // linger in the sidebar as live. chatId matches ChatPane's `pane-${sessionId}`.
      // No-op if this session never ran a chat turn.
      if (p.sessionId) window.api.chat.end(`pane-${p.sessionId}`)
    }
    // A session pane may have opened a companion browser view (its dev-server
    // preview); destroy it too. No-op if it never opened one.
    void window.api.browserView.destroyPrefix(`pane-${p.paneId}-b-`)
  }

  const closePane = (tabId: number, paneId: number): void =>
    setTabs((t) => {
      const tab = t.find((x) => x.id === tabId)
      const pane = tab?.panes.find((p) => p.paneId === paneId)
      if (pane) disposePane(pane)
      const panes = (tab?.panes ?? []).filter((p) => p.paneId !== paneId)
      if (panes.length === 0) {
        const remaining = t.filter((x) => x.id !== tabId)
        if (tabId === activeId)
          setActiveId(remaining.length ? remaining[remaining.length - 1].id : null)
        return remaining
      }
      return t.map((x) => (x.id === tabId ? { ...x, panes } : x))
    })

  const reorder = (tabId: number, fromId: number, toId: number): void =>
    setTabs((t) =>
      t.map((x) => {
        if (x.id !== tabId) return x
        const ids = x.panes.map((p) => p.paneId)
        const from = ids.indexOf(fromId)
        const to = ids.indexOf(toId)
        if (from < 0 || to < 0) return x
        const panes = [...x.panes]
        const [moved] = panes.splice(from, 1)
        panes.splice(to, 0, moved)
        return { ...x, panes }
      })
    )

  const closeTab = (tabId: number): void =>
    setTabs((t) => {
      t.find((x) => x.id === tabId)?.panes.forEach(disposePane)
      const remaining = t.filter((x) => x.id !== tabId)
      if (tabId === activeId)
        setActiveId(remaining.length ? remaining[remaining.length - 1].id : null)
      return remaining
    })

  const setLayout = (tabId: number, layout: Layout): void =>
    setTabs((t) => t.map((x) => (x.id === tabId ? { ...x, layout } : x)))

  // ---- Keyboard shortcuts (registered via the central shortcuts registry) ----
  // Create a session from the New-session picker and place it per `mode`: its own window
  // (tab) or a split of the current one. Repos → a bound session (worktrees + binding,
  // pinned id); none → a plain scratch session at the default dir.
  const handleNewSession = async (
    result: { name: string; repos: string[]; providerId: 'claude' | 'codex' },
    mode: NewSessionMode
  ): Promise<void> => {
    const { name, repos, providerId } = result
    let cwd = defaultDir
    let sessionId: string | undefined
    let label = name || `${providerId} · ${basename(defaultDir)}`
    if (repos.length) {
      const res = await window.api.session.startBound({
        providerId,
        repos,
        name: name || undefined
      })
      cwd = res.cwd
      sessionId = res.sessionId
      label = name || res.branch
    }
    // App Server thread ids are not CLI rollouts until a turn exists. Pre-creating a
    // thread and immediately running `codex resume <id>` therefore fails with "no
    // rollout found". Only App Server-backed chat panes need a pre-created thread;
    // the terminal TUI must start normally and let Codex create its own rollout.
    if (providerId === 'codex') {
      const provisionalId = sessionId
      sessionId = await window.api.agent.createSession('codex', cwd)
      if (provisionalId) await window.api.session.rekey(provisionalId, sessionId)
    }
    const opts: TerminalSpawnOptions = {
      cwd,
      providerId,
      sessionId,
      initialCommand:
        providerId === 'codex'
          ? await agentCommand(providerId, sessionId)
          : await agentCommand(providerId, undefined, sessionId),
      label
    }
    // A typed name sticks as the session title; blank leaves it to claude's transcript
    // summary. For a bound session the id is known; for scratch, parse the random id the
    // command builder assigned (same regex makePane uses) so a named scratch keeps its name.
    if (name) {
      const sid = sessionId ?? opts.initialCommand?.match(/--session-id\s+(\S+)/)?.[1]
      if (sid) {
        const titles = settingsStore.get()?.sessionTitles ?? {}
        void settingsStore.update({ sessionTitles: { ...titles, [sid]: name } })
      }
    }
    if (mode === 'tab') {
      // terminalBus so AppShell also switches to the Sessions view.
      terminalBus.open(opts)
    } else {
      if (active) setLayout(active.id, mode === 'split-rows' ? 'rows' : 'cols')
      await splitWith(opts)
    }
  }
  const openNewSession = (mode: NewSessionMode): void => setNewSessionMode(mode)
  const focusedPane = active?.panes.find((p) => p.paneId === focusedPaneId) ?? active?.panes[0]
  // Cycle focus through the active window's panes in order (⌘] / ⌘[).
  const cyclePane = (delta: 1 | -1): void => {
    if (!active || active.panes.length < 2) return
    const ids = active.panes.map((p) => p.paneId)
    const cur = ids.indexOf(focusedPaneId ?? ids[0])
    const pane = active.panes[(cur + delta + ids.length) % ids.length]
    setFocusedPaneId(pane.paneId)
    focusTerminal(pane.terminalId)
    if (pane.sessionId) {
      focusChat(pane.sessionId)
      sessionAlerts.clear(pane.sessionId)
    }
  }
  // Review the focused pane's repo in the quick diff modal (⌘⇧C).
  const diffFocused = (): void => {
    if (focusedPane)
      diffBus.openModal(
        focusedPane.opts.cwd,
        focusedPane.opts.label ?? basename(focusedPane.opts.cwd)
      )
  }
  // Kill and relaunch a focused standalone shell in place (⌘⇧R). Session chats
  // are provider-owned and must never spawn a hidden terminal through this shortcut.
  const restartFocused = async (): Promise<void> => {
    const tab = active
    const pane = tab?.panes.find((p) => p.paneId === focusedPaneId)
    if (!tab || !pane || pane.browserUrl != null || pane.sessionId) return
    const ok = await confirmDialog({
      title: `Restart ${pane.opts.label ?? 'this agent'}?`,
      detail: 'The running process is killed and relaunched with the same command.',
      confirmLabel: 'Restart'
    })
    if (!ok) return
    window.api.terminal.kill(pane.terminalId)
    const terminalId = await window.api.terminal.create(pane.opts)
    setTabs((t) =>
      t.map((x) =>
        x.id === tab.id
          ? {
              ...x,
              panes: x.panes.map((p) => (p.paneId === pane.paneId ? { ...p, terminalId } : p))
            }
          : x
      )
    )
  }

  const shortcutDeps = [active, focusedPaneId, defaultDir]
  useShortcut('split-right', () => openNewSession('split-cols'), shortcutDeps)
  useShortcut('split-down', () => openNewSession('split-rows'), shortcutDeps)
  useShortcut('new-agent', () => openNewSession('tab'), shortcutDeps)
  useShortcut('cycle-next-pane', () => cyclePane(1), [active, focusedPaneId])
  useShortcut('cycle-prev-pane', () => cyclePane(-1), [active, focusedPaneId])
  useShortcut('diff-focused', diffFocused, [active, focusedPaneId])
  useShortcut('restart-agent', () => void restartFocused(), [active, focusedPaneId])
  useShortcut(
    'clear-terminal',
    () => focusedPane && !focusedPane.sessionId && clearTerminal(focusedPane.terminalId),
    [active, focusedPaneId]
  )
  useShortcut(
    'close-pane',
    () => {
      if (active && focusedPaneId != null) closePane(active.id, focusedPaneId)
    },
    [active, focusedPaneId]
  )

  // Reorder the tab strip: move the dragged tab to the drop target's position.
  // Pop a pane out of a multi-pane tab into its own new tab. The pane keeps its
  // terminalId (no kill/respawn — the process keeps running); it just re-mounts
  // in the new tab. No-op for a tab that already has a single pane.
  const extractPane = (tabId: number, paneId: number): void => {
    const tab = tabs.find((x) => x.id === tabId)
    const pane = tab?.panes.find((p) => p.paneId === paneId)
    if (!tab || !pane || tab.panes.length <= 1) return
    const id = tabCounter.current++
    setTabs((t) => {
      const updated = t.map((x) =>
        x.id === tabId ? { ...x, panes: x.panes.filter((p) => p.paneId !== paneId) } : x
      )
      const idx = updated.findIndex((x) => x.id === tabId)
      const newTab: Tab = {
        id,
        name: pane.opts.label ?? basename(pane.opts.cwd),
        panes: [pane],
        layout: 'cols'
      }
      updated.splice(idx + 1, 0, newTab)
      return updated
    })
    setActiveId(id)
  }

  // Merge one tab's panes into another (drop tab A on tab B).
  // Sessions open in any pane (across all tabs) are live even when claude wrote
  // no ~/.claude/sessions file — feed them (with their terminalId) to the sidebar
  // liveness store, which also taps pty output to derive busy/idle + last-active.
  const openPanes = tabs.flatMap((t) =>
    t.panes
      .filter((p) => p.sessionId)
      .map((p) => ({
        terminalId: p.terminalId,
        sessionId: p.sessionId as string
      }))
  )

  return (
    <div className="terminals" ref={terminalsRef}>
      <OpenSessionsSync panes={openPanes} />
      {newSessionMode && (
        <NewSessionPicker
          onSubmit={(r) => handleNewSession(r, newSessionMode)}
          onClose={() => setNewSessionMode(null)}
        />
      )}
      {renderWindows.length > 0 ? (
        // Keep-alive: render every window in the LRU; only the active one is visible,
        // the rest stay mounted at display:none so a switch back is instant. Stable key
        // per window (no remount). A genuinely-new window fades in once; re-switches don't.
        renderWindows.map((w) => {
          const isActive = w.id === activeId
          const isNew = isActive && !seen.current.has(w.id)
          return (
            <div
              key={w.id}
              className={`session-host${isNew ? ' session-enter' : ''}`}
              style={isActive ? undefined : { display: 'none' }}
              aria-hidden={!isActive}
            >
              {w.panes.length > 1 && (
                <div
                  className="term-layouts-floating"
                  aria-label="Pane layout"
                  style={{ left: layoutPalette.x, top: layoutPalette.y }}
                >
                  <button
                    type="button"
                    className="term-layout-drag"
                    title="Drag layout controls"
                    aria-label="Drag layout controls"
                    onPointerDown={startLayoutPaletteDrag}
                  >
                    <Icon name="grip" size={14} />
                  </button>
                  {LAYOUTS.map((l) => (
                    <button
                      key={l.key}
                      className={`term-layout${w.layout === l.key ? ' active' : ''}`}
                      title={l.title}
                      aria-label={l.title}
                      onClick={() => setLayout(w.id, l.key)}
                    >
                      <Icon name={l.key} size={15} />
                    </button>
                  ))}
                </div>
              )}
              <PaneGrid
                panes={w.panes}
                layout={w.layout}
                // Keyed by NAME, not the runtime window id: ids are handed out fresh
                // on every launch, so a saved split has to hang off the one piece of
                // window identity that is itself persisted.
                splitKey={w.name}
                focusedId={isActive ? focusedPaneId : null}
                onClose={(p) => closePane(w.id, p)}
                onReorder={(f, to) => reorder(w.id, f, to)}
                onExtract={(p) => extractPane(w.id, p)}
                onFocus={setFocusedPaneId}
                onRename={renamePane}
                onSplitPane={() => openNewSession('split-cols')}
              />
            </div>
          )
        })
      ) : (
        <div className="placeholder">
          <div className="ph-emoji">⌨️</div>
          <div className="ph-title">No terminals open</div>
          <div className="ph-sub">
            Click a session in the sidebar to open it as a tab, or press ＋ for a new shell. Split a
            tab into panes with “Split pane”.
          </div>
          <button className="tbtn" style={{ marginTop: 12 }} onClick={() => void restoreLast()}>
            <Icon name="refresh" size={14} /> Restore last layout
          </button>
          {restoreErr && (
            <div className="ph-sub" style={{ marginTop: 6, opacity: 0.8 }}>
              {restoreErr}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

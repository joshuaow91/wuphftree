import { useEffect, useMemo, useRef, useState } from 'react'
import type { AgentProviderId, ClaudeSession, ScheduledTask } from '@shared/types'
import type { NavView } from '../app/AppShell'
import { Tooltip } from '../components/Tooltip'
import { elapsedTime } from '../lib/time'
import { launchClaude } from '../lib/launchClaude'
import { AgentLogo } from '../app/BrandLogos'
import { sessionAlerts, useSessionAlerts, useSessionDone } from '../lib/sessionAlerts'
import { useCollapsed, toggleCollapsed } from '../lib/collapse'
import { settingsStore, useSettings } from '../lib/settingsStore'
import { ContextMenu, type ContextMenuItem } from '../components/ContextMenu'
import { Icon } from '../components/Icon'
import { RepoTree } from './RepoTree'
import { HousekeepingChips } from './HousekeepingChips'
import { useBranchIndex } from './useBranchIndex'
import { useSessionFeature } from './useSessionFeature'
import { isShipped, useSessionShipped } from './useSessionShipped'
import { cleanupShipped } from './cleanupShipped'
import { useClaudeProjects } from './useClaudeProjects'
import { usePaneSessions } from '../lib/openSessions'
import { useChatStatus } from '../lib/chatStatus'
import { useWorkspace, useWorkspaceFocused, workspaceBus } from '../lib/workspaceBus'
import { alertDialog, confirmDialog } from '../components/Confirm'
import { type DotTone, BucketHeader, Group, GroupHeader, Row } from './panel/Primitives'
import { editorForRepo, shortRepo, useFeatureActions } from './featureActions'
import type { SessionFeature } from './useSessionFeature'
import { RepoMultiPicker } from './RepoMultiPicker'
import { jsonEqual } from '../lib/equality'

function measureOverflowLabel(viewport: HTMLElement): void {
  const text = viewport.firstElementChild as HTMLElement | null
  if (!text) return
  const occlusion = Number(viewport.dataset.occlusion ?? 0)
  const visibleWidth = Math.max(0, viewport.clientWidth - occlusion)
  const distance = Math.max(0, text.scrollWidth - visibleWidth)
  viewport.classList.toggle('sb-is-overflowing', distance > 1)
  viewport.style.setProperty('--sb-marquee-distance', `${-distance}px`)
  viewport.style.setProperty('--sb-marquee-duration', `${Math.max(1800, distance * 34)}ms`)
}

function setRowActionOcclusion(row: HTMLElement, hovered: boolean): void {
  const label = row.querySelector<HTMLElement>('.sb-marquee')
  if (!label) return
  const actions = row.querySelector<HTMLElement>('[data-session-actions]')
  const occlusion = hovered && actions ? actions.getBoundingClientRect().width : 0
  label.dataset.occlusion = String(occlusion)
  label.classList.toggle('sb-row-hovered', hovered)
  measureOverflowLabel(label)
}

function OverflowLabel({
  children,
  className = '',
  marquee = false
}: {
  children: string
  className?: string
  marquee?: boolean
}): JSX.Element {
  const viewportRef = useRef<HTMLSpanElement>(null)
  const textRef = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    const viewport = viewportRef.current
    const text = textRef.current
    if (!viewport || !text) return

    const measure = (): void => measureOverflowLabel(viewport)
    const observer = new ResizeObserver(measure)
    observer.observe(viewport)
    observer.observe(text)
    measure()
    return () => observer.disconnect()
  }, [children])

  return (
    <span
      ref={viewportRef}
      className={`sb-overflow-label block min-w-0 ${marquee ? 'sb-marquee' : ''} ${className}`}
    >
      <span ref={textRef} className="sb-marquee-text inline-block whitespace-nowrap">
        {children}
      </span>
    </span>
  )
}

// The sidebar answers one question: where do I go next? It lists the sessions you
// actually have open, ranked by what wants you — not the ~70 transcripts in
// ~/.claude, which are history you search (⌘K) rather than a list you keep on
// screen. Hierarchy does the work: a blocked session looks urgent, idle recedes.

type State = 'blocked' | 'working' | 'done' | 'shipped' | 'idle' | 'scheduled' | 'archived'
const READY_TO_REVIEW_IDLE_MS = 60 * 60 * 1000
// Shipped sits ABOVE idle: an idle session wants nothing from you, a shipped one wants
// its branches and worktree binned. Below done, because a turn that just ended is the
// more immediate ask.
const RANK: Record<State, number> = {
  blocked: 0,
  working: 1,
  done: 2,
  shipped: 3,
  idle: 4,
  scheduled: 5,
  archived: 6
}

// The list is bucketed by state rather than merely sorted by it: a heading tells you
// WHY a row is where it is, and a row that changes state visibly moves between named
// groups instead of drifting an unexplained few pixels. Order matches RANK.
// "Ready to review" rather than "Done": the turn is finished, but the work isn't —
// it's finished and waiting on YOU, which is what the bucket is actually for.
const BUCKETS: { state: State; label: string }[] = [
  { state: 'blocked', label: 'Needs input' },
  { state: 'working', label: 'Working' },
  { state: 'done', label: 'Ready to review' },
  { state: 'shipped', label: 'Shipped' },
  { state: 'idle', label: 'Idle' },
  { state: 'scheduled', label: 'Scheduled' },
  // Never populated by the loop below — archived sessions aren't in `open` at all, so
  // its unit list is always empty and it gets filtered out. It's here so a row rendered
  // in the Archived section further down resolves the right label.
  { state: 'archived', label: 'Archived' }
]

interface MenuState {
  sessionId: string
  providerId: AgentProviderId
  slug: string
  title: string
  pid: number | null
  state: State
  /** Absent when the session has no resolvable feature — the menu then offers only
   *  the session verbs, never dev-server or repo actions against someone else's work. */
  feature?: SessionFeature
  x: number
  y: number
}

export function Sidebar({
  navViews,
  activeTab,
  onNavigate,
  themeOpen,
  shortcutsOpen,
  onToggleTheme,
  onToggleShortcuts,
  onPlaySound
}: {
  navViews: NavView[]
  activeTab: string
  onNavigate: (id: string) => void
  themeOpen: boolean
  shortcutsOpen: boolean
  onToggleTheme: () => void
  onToggleShortcuts: () => void
  onPlaySound: () => void
}) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const { projects, loading } = useClaudeProjects()
  // Owned here, passed to RepoTree: the session rows and Active work read the same
  // branches, so one index means one set of git reads and one refresh cycle.
  const index = useBranchIndex()
  const actions = useFeatureActions(index)
  const allSessions = useMemo(() => projects.flatMap((p) => p.sessions), [projects])
  const featureOfSession = useSessionFeature(allSessions, index)
  // Past tense, kept apart from the feature join above — see useSessionShipped.
  // Only the sessions the list actually renders: `allSessions` is every transcript on
  // the machine (149 here, 1GB), and each one costs an IPC round-trip plus a `gh` call.
  // Computed independently of `open` below, which can't be used — it depends on
  // stateOf, which depends on this.
  const paneStatus = usePaneSessions()
  const visibleSessions = useMemo(
    () => allSessions.filter((s) => s.live || paneStatus.has(s.sessionId)),
    [allSessions, paneStatus]
  )
  const shippedOfSession = useSessionShipped(visibleSessions)
  const chatStatus = useChatStatus()
  const settings = useSettings()
  useEffect(() => {
    if (!settings) return
    const inferred = allSessions
      .filter((session) =>
        session.title.toLowerCase().startsWith('help me create a recurring sched')
      )
      .map((session) => session.sessionId)
    const missing = inferred.filter((id) => !settings.scheduledSessionIds.includes(id))
    if (missing.length)
      void settingsStore.update({
        scheduledSessionIds: [...new Set([...settings.scheduledSessionIds, ...missing])]
      })
  }, [allSessions, settings])
  const titles = settings?.sessionTitles ?? {}
  const needsResp = useSessionAlerts()
  const doneResp = useSessionDone()
  const [statusNow, setStatusNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setStatusNow(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [])
  const [scheduledTasks, setScheduledTasks] = useState<ScheduledTask[]>([])
  useEffect(() => {
    const load = (): void => {
      void window.api.scheduled
        .list()
        .then((next) => setScheduledTasks((current) => (jsonEqual(current, next) ? current : next)))
        .catch(() => undefined)
    }
    load()
    const timer = window.setInterval(load, 30_000)
    return () => window.clearInterval(timer)
  }, [])
  const scheduledBySession = useMemo(() => {
    const result = new Map<string, ScheduledTask>()
    for (const task of scheduledTasks)
      if (
        task.targetSessionId &&
        (task.running || task.runs.length > 0) &&
        (!result.has(task.targetSessionId) ||
          (task.lastRunAt ?? 0) > (result.get(task.targetSessionId)?.lastRunAt ?? 0))
      )
        result.set(task.targetSessionId, task)
    return result
  }, [scheduledTasks])

  const [menu, setMenu] = useState<MenuState | null>(null)
  const [quickMenu, setQuickMenu] = useState<{ x: number; y: number; upY: number } | null>(null)
  const [workMenu, setWorkMenu] = useState<MenuState | null>(null)
  const [timeTip, setTimeTip] = useState<{ text: string; top: number; left: number } | null>(null)
  const timeTipTimer = useRef<number | null>(null)
  useEffect(
    () => () => {
      if (timeTipTimer.current != null) window.clearTimeout(timeTipTimer.current)
    },
    []
  )
  // Weekly PR activity, cached ~10 min in main. It outlived the Repositories section it
  // used to sit in; it belongs against Shipped, which is the bucket it describes.
  const [week, setWeek] = useState<{ merged: number; open: number; toReview: number } | null>(null)
  useEffect(() => {
    const load = (): void =>
      void window.api.github
        .weeklyStats()
        .then(setWeek)
        .catch(() => undefined)
    load()
    const iv = setInterval(load, 5 * 60 * 1000)
    return () => clearInterval(iv)
  }, [])

  const [editing, setEditing] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [selectMode, setSelectMode] = useState(false)
  const [winEdit, setWinEdit] = useState<number | null>(null)
  const [winDraft, setWinDraft] = useState('')
  const [checked, setChecked] = useState<Set<string>>(new Set())
  const [listScrolled, setListScrolled] = useState(false)
  const [addRepo, setAddRepo] = useState<{
    sessionId: string
    feature?: SessionFeature
    providerId: AgentProviderId
  } | null>(null)

  // Resizable, width persisted. The shell keeps this expanded width while its
  // layout column can independently collapse to zero.
  const SIDEBAR_MIN = 240
  const [width, setWidth] = useState(() =>
    Math.max(Number(localStorage.getItem('harness:sidebarW')) || 264, SIDEBAR_MIN)
  )
  useEffect(() => {
    document.documentElement.style.setProperty('--sidebar-expanded-w', `${width}px`)
    localStorage.setItem('harness:sidebarW', String(width))
  }, [width])
  const startResize = (e: React.MouseEvent): void => {
    e.preventDefault()
    const onMove = (ev: MouseEvent): void =>
      setWidth(
        Math.max(
          SIDEBAR_MIN,
          Math.min(Math.max(ev.clientX, SIDEBAR_MIN), Math.round(window.innerWidth * 0.5))
        )
      )
    const onUp = (): void => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
      document.documentElement.classList.remove('sidebar-resizing')
    }
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    document.documentElement.classList.add('sidebar-resizing')
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  useEffect(() => {
    const scroll = scrollRef.current
    if (!scroll) return
    const measureGutter = (): void => {
      const gutter = Math.max(0, scroll.offsetWidth - scroll.clientWidth)
      scroll.style.setProperty('--sb-gutter', `${gutter}px`)
    }
    const observer = new ResizeObserver(measureGutter)
    observer.observe(scroll)
    measureGutter()
    return () => observer.disconnect()
  }, [])

  const runCleanup = async (sessionId: string, title: string): Promise<void> => {
    await cleanupShipped(sessionId, title, {
      // Reuse the feature verbs rather than re-implementing them: stopping a stack is
      // the same act here as it is from the kebab.
      stopServers: (cwds) => Promise.all(cwds.map(actions.stopStack)).then(() => undefined),
      // The process dies but the pane keeps the row listed — the sidebar shows a
      // session while EITHER is alive, so without this the row lingers with nothing
      // left to clean up.
      closePane: (id) => workspaceBus.act()?.close(id),
      refresh: () => index.refresh()
    })
  }

  const archiveSession = async (sessionId: string): Promise<void> => {
    try {
      const binding = await window.api.sessionBinding.get(sessionId)
      await Promise.all(
        [...new Set(Object.values(binding?.worktrees ?? {}))].map(actions.stopStack)
      )
      workspaceBus.act()?.close(sessionId)
    } catch (error) {
      void alertDialog(
        'Could not archive session',
        `Its dev servers could not be stopped. ${error instanceof Error ? error.message : String(error)}`
      )
    }
  }

  const titleOf = (s: ClaudeSession): string => titles[s.sessionId] ?? s.title
  const working = (st?: string): boolean => st === 'busy' || st === 'running' || st === 'working'

  // Notify when a session starts waiting or finishes a turn.
  // Effective status: an open chat pane knows its true state (busy / blocked on a
  // question), so it overrides claude's file-based status — which for a chat
  // session is stale (a leftover terminal process) or silent about chat prompts.
  const effStatus = (s: ClaudeSession): string => {
    const ps = paneStatus.get(s.sessionId)
    const cs = chatStatus[s.sessionId]
    // Chat: main pushes the session's true state even for a BACKGROUNDED pane whose
    // mounted-but-hidden view never reported it. Take blocked/working from EITHER main's
    // always-on status OR the pane — so a session that needs attention lights up without
    // clicking into it first (the pane's stale `waiting:false` must not shadow main).
    if (ps?.view === 'chat' || cs) {
      if (ps?.waiting || cs === 'blocked') return 'waiting'
      if ((ps?.view === 'chat' && ps.busy) || cs === 'working') return 'busy'
      return 'idle'
    }
    return s.live?.status ?? 'dormant'
  }

  // One definition of working, used by BOTH the bucket and the alert transitions —
  // when they disagreed, the alert fired "done" on a session the bucket still called
  // working, which is half of the flapping.
  //
  // `s.busy` is the transcript's own answer (a tool still out, or a turn the agent
  // hasn't replied to). It replaces the pane's output-timer: bytes stopping for 1.4s
  // meant "idle", so every tool call, every subagent, every pause longer than the
  // window flipped a working session to done and back.
  const isBusy = (s: ClaudeSession): boolean => {
    const eff = effStatus(s)
    if (eff === 'waiting') return false
    // The transcript counts for CHAT panes too. A chat session writes to
    // ~/.claude/projects exactly like a terminal one, and its bridge only speaks at
    // turn boundaries — so any hiccup in those events (a turn closed early, a `done`
    // the pane acts on) drops the row to idle while the agent is still working, and the
    // next tool starting pops it back. Measured on a live chat session: continuous
    // tool_use → tool_result → thinking → tool_use with no boundary, while the row
    // cycled idle → done → working.
    //
    // Excluding chat here was justified by the transcript going stale on an interrupt;
    // that's now detected, so the reason is gone. The bridge still wins for `waiting`
    // above, which is the one thing it knows and the transcript can't.
    //
    // The transcript ALONE decides working — it is not ORed with the pane's own report.
    // Measured on a chat session with a background agent: the transcript held a stable
    // idle for 90s (turn over, no pending tool) while the row cycled done → working,
    // because the pane's `activeWork` is `busy || runningTool` and `runningTool` is
    // whichever work entry is still marked running. A background agent adds and updates
    // entries, so between updates nothing is running, activeWork drops, and the next
    // event pops it back. ORing let that flapping override a signal that was correct
    // and steady.
    //
    // A transcript records the past and can't know the agent was killed mid-turn, which
    // leaves 17% of transcripts ending mid-turn forever. Require a live process.
    //
    // The bridge's `working` is ORed in for ONE reason: it was already trusted to clear
    // Done instantly (chatStatus calls sessionAlerts.reset on 'working'), but not to set
    // Working. That asymmetry put every send through a guaranteed idle frame — done
    // cleared at t=0, busy not until the next transcript scan, and nothing in between is
    // true, so stateOf fell through to idle. It is additive only: it can raise busy but
    // never lower it, so the flapping described above still cannot drop a working row.
    // Self-clearing too — chatStatus deletes the entry on idle, so the arm goes false on
    // its own at turn end.
    return (s.busy && !!s.live) || chatStatus[s.sessionId] === 'working'
  }

  // Raise/clear the needs-a-response alert from status transitions. This covers waiting
  // (any session) and terminal-session done; chat done is raised more reliably in
  // chatStatus (off main's turn-end), so a backgrounded chat still lights up.
  const prevStatus = useRef<Record<string, string>>({})
  useEffect(() => {
    for (const p of projects)
      for (const s of p.sessions) {
        const eff = effStatus(s)
        const cur = eff === 'waiting' ? 'waiting' : isBusy(s) ? 'busy' : 'idle'
        const prev = prevStatus.current[s.sessionId]
        if (cur === 'waiting' || (working(prev) && cur === 'idle'))
          sessionAlerts.tryAdd(s.sessionId)
        else if (working(cur)) sessionAlerts.reset(s.sessionId)
        prevStatus.current[s.sessionId] = cur
      }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projects, chatStatus])

  // Notify once per session that ENTERS the needs-response set, whoever raised it (the
  // transition effect above OR chatStatus). Driving the notification off the alert set
  // itself — not a single transition path — keeps chat and terminal sessions consistent.
  const notified = useRef<Set<string>>(new Set())
  useEffect(() => {
    if (settings?.notifySessionResponse === false) {
      notified.current = new Set(needsResp)
      return
    }
    const titleById = new Map<string, string>()
    for (const p of projects) for (const s of p.sessions) titleById.set(s.sessionId, titleOf(s))
    for (const id of needsResp)
      if (!notified.current.has(id)) {
        notified.current.add(id)
        void window.api.system.notify('Session needs a response', titleById.get(id) ?? 'Session')
      }
    for (const id of [...notified.current]) if (!needsResp.has(id)) notified.current.delete(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needsResp, projects])

  // One real state per session: an open chat pane's own state, else claude's
  // status plus pty activity.
  const stateOf = (s: ClaudeSession): State => {
    const st = effStatus(s)
    // Schedule chats are a durable kind of workspace, not a transient agent state.
    // Keep them in one predictable bucket while they ask setup questions, run, and
    // publish results instead of bouncing Working → Needs input → Ready to review.
    if (settings?.scheduledSessionIds?.includes(s.sessionId) || scheduledBySession.has(s.sessionId))
      return 'scheduled'
    if (st === 'waiting') return 'blocked'
    // A terminal session parked on a question or a plan approval is waiting on YOU.
    // claude's status file only ever says idle/busy, so the transcript is the only
    // place this is visible for a terminal pane.
    if (s.awaitingInput && s.live) return 'blocked'
    if (isBusy(s)) return 'working'
    // "done" persists through you clicking in to read it (alerts→acked keeps it in
    // doneResp); it only clears when the session goes working again. needsResp (alerts
    // only) still drives the blocked blink + notification.
    // Shipped BEFORE done: finishing a turn is transient and happens on every turn,
    // whereas "everything this session opened has merged" is a stronger and more
    // specific statement about the work. In the other order a session that shipped sat
    // in Done forever — doneResp only clears when it goes working again, which a
    // finished session never does.
    if (isShipped(shippedOfSession.get(s.sessionId))) return 'shipped'
    if (doneResp.has(s.sessionId)) {
      // Unread results remain actionable indefinitely. Once read, Ready to review is
      // allowed to settle into Idle after an hour with no agent, pane, or user activity.
      // Waiting, working, shipped, scheduled, and archived sessions return above (or
      // never enter this open-session classifier), so the timeout cannot mask them.
      if (needsResp.has(s.sessionId)) return 'done'
      const providerActivity = Date.parse(s.lastActivityAt ?? '') || 0
      const paneActivity = paneStatus.get(s.sessionId)?.lastActive ?? 0
      const acknowledgedActivity = sessionAlerts.acknowledgedAt(s.sessionId)
      const lastActivity = Math.max(providerActivity, paneActivity, acknowledgedActivity)
      if (statusNow - lastActivity < READY_TO_REVIEW_IDLE_MS) return 'done'
    }
    if (scheduledBySession.has(s.sessionId)) return 'scheduled'
    return 'idle'
  }

  // A STABLE per-session key for ordering the ACTIVE bands. Deliberately NOT last-active:
  // sorting a working session by activity made the list jump every time it emitted output.
  // Creation order is fixed, so an active row only moves when its STATUS changes.
  const orderKey = (s: ClaudeSession): number => Date.parse(s.startedAt || '') || 0

  // When each session ENTERED its current status — not when it was last touched. On a
  // blocked row "8m" then means "has been waiting on you for 8 minutes", which is a fact
  // you can act on; last-activity says the same number about a different thing and reads
  // as urgency on a session that's merely idle.
  //
  // Seeded from last activity the first time a session is seen, because at startup there
  // is no transition to observe — and the moment a session stopped being active is the
  // best available estimate of when it settled into the state it's in now.
  const [statusSince, setStatusSince] = useState<Record<string, number>>({})

  // The RAW number behind the time a row shows. One definition, used by the row AND by
  // every band that sorts on recency, so the order can never disagree with the number on
  // screen. Falls back to last activity for the render before the tracking effect runs.
  // NOT finiteness-checked here: `Date.parse('')` is NaN and the callers need to handle
  // that differently — see each of them.
  const sinceOf = (s: ClaudeSession): number =>
    statusSince[s.sessionId] ??
    paneStatus.get(s.sessionId)?.lastActive ??
    Date.parse(s.lastActivityAt ?? '')

  // Sort key for the recency-ordered bands. A non-finite `since` sorts OLDEST rather than
  // falling back to `Date.now()` the way the label does: a now-based key would differ on
  // every render and reshuffle the list continuously, which is exactly the churn this
  // file orders the active bands to avoid. Bottom of the band is the honest place for a
  // session we have no timestamp for.
  const sinceRank = (s: ClaudeSession): number => {
    const raw = sinceOf(s)
    return Number.isFinite(raw) ? raw : Number.MIN_SAFE_INTEGER
  }

  // "Open" = a live process or a pane. Everything else is history. Ordered by status
  // (what wants you) first; then WITHIN a band by STABLE creation order in every band.
  // Deliberately NOT last-active: sorting the settled bands by recency reshuffled them
  // as data streamed in on startup (rows glitching up and down). Creation order is fixed,
  // so a row moves ONLY when its status changes — never for recency churn.
  const open = projects
    .flatMap((p) => p.sessions.map((s) => ({ s, slug: p.slug })))
    .filter(({ s }) => !s.archived && (s.live || paneStatus.has(s.sessionId)))
    .map((e) => ({ ...e, state: stateOf(e.s) }))
    .sort(
      (a, b) =>
        RANK[a.state] - RANK[b.state] ||
        orderKey(a.s) - orderKey(b.s) ||
        a.s.sessionId.localeCompare(b.s.sessionId)
    )

  // Archived = every OTHER session: killed, or its pane closed. The list above is
  // deliberately "what you have open"; this is the rest of ~/.claude, which is why it's
  // collapsed by default. Most recent first — an archive is read newest-back.
  const archived = projects
    .flatMap((p) => p.sessions.map((s) => ({ s, slug: p.slug })))
    .filter(({ s }) => s.archived || (!s.live && !paneStatus.has(s.sessionId)))
    // Sorted on the SAME key the row prints, not on `lastActivityAt` directly. A session
    // that was open during this run keeps its `statusSince` entry after its pane closes —
    // so the row said "7m" (when it last changed state) while the raw field sorted it
    // hours down the list, and Archived visibly disagreed with its own timestamps.
    .sort((a, b) => sinceRank(b.s) - sinceRank(a.s) || a.s.sessionId.localeCompare(b.s.sessionId))
  // The store records COLLAPSED keys, and Archived is collapsed by default — so it
  // stores the opposite: the key's presence means expanded.
  const archivedOpen = useCollapsed('archived-open')
  const collapsedBuckets: Record<Exclude<State, 'archived'>, boolean> = {
    blocked: useCollapsed('bucket:blocked'),
    working: useCollapsed('bucket:working'),
    done: useCollapsed('bucket:done'),
    shipped: useCollapsed('bucket:shipped'),
    idle: useCollapsed('bucket:idle'),
    scheduled: useCollapsed('bucket:scheduled')
  }
  // Bulk actions reach archived rows too, which is the point of selecting in there.
  const selectable = [...open.map((o) => ({ s: o.s, slug: o.slug })), ...archived]

  // Which sessions share a window, so the sidebar can show them as one unit.
  const wins = useWorkspace()
  const workspaceFocusedSid = useWorkspaceFocused()
  // Global pages replace the session workspace. A session may still be focused in
  // the workspace store, but it must not look selected while Notes, GitHub, or
  // another app-level destination is on screen.
  const sessionsVisible = activeTab === 'terminals'
  const focusedSid = sessionsVisible ? workspaceFocusedSid : null
  const winOf = new Map<string, { id: number; name: string; size: number }>()
  for (const w of wins)
    for (const sid of w.sessionIds) {
      const prev = winOf.get(sid)
      if (prev && prev.size >= w.sessionIds.length) continue
      winOf.set(sid, { id: w.id, name: w.name, size: w.sessionIds.length })
    }

  // Group multi-session windows together while keeping the urgency order: a
  // group lands where its most urgent member would have been.
  type Entry = (typeof open)[number]
  const units: { key: string; win: { id: number; name: string } | null; items: Entry[] }[] = []
  const byWin = new Map<number, Entry[]>()
  for (const e of open) {
    const w = winOf.get(e.s.sessionId)
    if (w && w.size > 1) {
      let arr = byWin.get(w.id)
      if (!arr) {
        arr = []
        byWin.set(w.id, arr)
        units.push({ key: `w${w.id}`, win: { id: w.id, name: w.name }, items: arr })
      }
      arr.push(e)
    } else units.push({ key: e.s.sessionId, win: null, items: [e] })
  }

  // Window groups pin ABOVE the buckets rather than into one: they're the structures
  // you built deliberately, and a group's members can sit in different states, so no
  // single bucket heading would be true for the whole group. The buckets below
  // organize the ungrouped sessions only.
  const groupUnits = units.filter((u) => u.items.length > 1)
  const soloUnits = units.filter((u) => u.items.length === 1)

  const seenState = useRef<Record<string, State>>({})
  const stateSig = open.map((o) => `${o.s.sessionId}:${o.state}`).join('|')
  useEffect(() => {
    const now = Date.now()
    const next: Record<string, number> = {}
    for (const { s, state } of open) {
      if (seenState.current[s.sessionId] === state) continue
      const firstSighting = !(s.sessionId in seenState.current)
      seenState.current[s.sessionId] = state
      const pane = paneStatus.get(s.sessionId)
      next[s.sessionId] = firstSighting
        ? (pane ? pane.lastActive : Date.parse(s.lastActivityAt ?? '')) || now
        : now
    }
    if (Object.keys(next).length) setStatusSince((prev) => ({ ...prev, ...next }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stateSig])

  // `open` is already ordered by RANK then stable creation order, and filter preserves
  // order — so each bucket keeps that order without re-sorting (which is what used to
  // make rows jump).
  //
  // Idle is the ONE exception, sorted by the time each row displays, most recent first.
  // Creation order guards the ACTIVE bands against a session jumping every time it emits
  // output — an idle session emits nothing, so its `since` is fixed for as long as it
  // sits there and recency can't cause that jitter here. Ties break on sessionId, like
  // the sort above, so equal timestamps don't reshuffle between renders.
  const buckets = BUCKETS.map((b) => {
    const bucketUnits = soloUnits.filter((u) => u.items[0].state === b.state)
    return {
      ...b,
      units:
        b.state === 'idle'
          ? [...bucketUnits].sort(
              (a, c) =>
                sinceRank(c.items[0].s) - sinceRank(a.items[0].s) ||
                a.items[0].s.sessionId.localeCompare(c.items[0].s.sessionId)
            )
          : bucketUnits
    }
  }).filter((b) => b.units.length > 0)

  const killSession = (sessionId: string): void => {
    void window.api.claude.killSession(sessionId)
  }
  const submitRename = (sessionId: string): void => {
    const t = draft.trim()
    const next = { ...titles }
    if (t) next[sessionId] = t
    else delete next[sessionId]
    void settingsStore.update({ sessionTitles: next })
    setEditing(null)
  }
  const deleteSession = async (m: MenuState): Promise<void> => {
    const location = m.providerId === 'codex' ? 'Codex' : '~/.claude'
    const discardLocalChanges = m.state === 'archived'
    const ok = await confirmDialog({
      title: discardLocalChanges
        ? 'Delete this archived session and its worktrees?'
        : 'Delete this session and its safe worktrees?',
      detail: discardLocalChanges
        ? `${m.title}\n\nThis permanently deletes the transcript from ${location}, its bound worktrees, and local branches, including uncommitted files and unpushed commits. Worktrees shared with another session are protected.`
        : `${m.title}\n\nWUPHFtree will refuse if any worktree has uncommitted, unpushed, shared, or unverified work. If safe, this permanently removes the local worktrees and transcript from ${location}.`,
      confirmLabel: 'Delete',
      danger: true
    })
    if (!ok) return
    try {
      await window.api.claude.deleteSession(m.slug, m.sessionId, m.providerId, discardLocalChanges)
    } catch (error) {
      void alertDialog(`Could not delete ${m.title}:\n${(error as Error).message}`)
    }
  }
  const toggleCheck = (id: string): void =>
    setChecked((prev) => {
      const n = new Set(prev)
      if (n.has(id)) n.delete(id)
      else n.add(id)
      return n
    })
  const checkedLive = selectable.filter((o) => checked.has(o.s.sessionId) && o.s.live)
  const bulkKill = (): void => {
    checkedLive.forEach((o) => killSession(o.s.sessionId))
    setChecked(new Set())
    setSelectMode(false)
  }
  // Combining without drag: tick the sessions, press Combine.
  const bulkCombine = (): void => {
    const sel = selectable.filter((o) => checked.has(o.s.sessionId))
    if (sel.length < 2) return
    workspaceBus.act()?.mergeMany(sel.map((o) => o.s.sessionId))
    setChecked(new Set())
    setSelectMode(false)
  }
  const bulkDelete = async (): Promise<void> => {
    const sel = selectable.filter((o) => checked.has(o.s.sessionId))
    if (!sel.length) return
    const ok = await confirmDialog({
      title: `Delete ${sel.length} session${sel.length > 1 ? 's' : ''} and worktrees?`,
      detail: `${sel.map((o) => titleOf(o.s)).join('\n')}\n\nArchived sessions lose their transcripts, bound worktrees, and local branches, including uncommitted files and unpushed commits. Other sessions require safe worktrees. Worktrees shared with another session are protected.`,
      confirmLabel: 'Delete',
      danger: true
    })
    if (!ok) return
    const results = await Promise.allSettled(
      sel.map((o) =>
        window.api.claude.deleteSession(
          o.slug,
          o.s.sessionId,
          o.s.providerId,
          archived.some((a) => a.s.sessionId === o.s.sessionId)
        )
      )
    )
    const failures = results.flatMap((result, i) =>
      result.status === 'rejected' ? [`${titleOf(sel[i].s)}: ${String(result.reason)}`] : []
    )
    if (failures.length) {
      void alertDialog(`Could not delete every selected session:\n${failures.join('\n')}`)
      return
    }
    setChecked(new Set())
    setSelectMode(false)
  }

  const dotToneOf = (state: State): DotTone =>
    state === 'working'
      ? 'work'
      : state === 'blocked'
        ? 'amber'
        : state === 'done'
          ? 'green'
          : // Its own hue. Blue was `bg-sx-accent` — the SAME colour as working, minus
            // the pulse — so a shipped row read as a working one that had stopped
            // breathing. Mauve is merged-PR purple, which is what shipped means.
            state === 'shipped'
            ? 'ship'
            : 'idle'

  // What you can do to the WORK a session is on, as opposed to the session itself.
  // A session with no resolvable feature gets only Add repo: there is nothing to start,
  // no PR to open and no repo to open in an editor until its first repo establishes the
  // binding. This keeps scratch sessions useful without guessing at another checkout.
  const featureMenuItems = (m: MenuState): ContextMenuItem[] => {
    const f = m.feature
    const items: ContextMenuItem[] = []
    const apps = f ? actions.runningWebApps(f) : []
    const startWithSetup = (env: 'dev' | 'prod'): void => {
      if (!f) return
      actions.startFeature(f, env)
    }

    if (f && actions.isRunning(f))
      items.push({
        label: 'Stop dev servers',
        icon: 'stop',
        onClick: () => actions.stopFeature(f)
      })
    else if (f)
      items.push(
        {
          label: 'Start dev servers · dev',
          icon: 'play',
          onClick: () => startWithSetup('dev')
        },
        // PROD means real WorkOS + real Mongo, so it's named rather than implied.
        {
          label: 'Start dev servers · PROD',
          icon: 'play',
          onClick: () => startWithSetup('prod')
        }
      )

    for (const a of apps)
      items.push({
        label: `Open preview · ${shortRepo(a.repo)}`,
        icon: 'globe',
        onClick: () => void window.api.system.openExternal(a.url)
      })

    for (const e of f?.entries ?? [])
      if (e.pr)
        items.push({
          label: `Open PR #${e.pr.number} · ${shortRepo(e.repo)}`,
          icon: 'pr',
          onClick: () => void window.api.system.openExternal(e.pr!.url)
        })

    for (const e of f?.entries ?? [])
      items.push({
        label: `Open ${shortRepo(e.repo)} in ${editorForRepo(e.repo)}`,
        icon: 'code',
        onClick: () => void window.api.system.openInEditor(e.cwd ?? e.repoPath)
      })

    const inFeature = new Set((f?.entries ?? []).map((e) => e.repo))
    const candidates = index.repos.filter((r) => !inFeature.has(r.name))
    if (candidates.length)
      items.push({
        label: 'Add repo',
        icon: 'plus',
        onClick: () => setAddRepo({ sessionId: m.sessionId, feature: f, providerId: m.providerId })
      })

    return items
  }

  const renderRow = ({ s, slug, state }: Entry): JSX.Element => {
    // Undefined for a session with no resolvable feature — a scratch session, or one
    // whose worktrees are gone. It renders line 1 alone rather than borrowing some
    // other checkout's branch.
    const feature = featureOfSession.get(s.sessionId)
    // Checked for finiteness rather than nullishness: `Date.parse('')` is NaN, which `??`
    // passes straight through, and `new Date(NaN).toISOString()` THROWS — a missing
    // lastActivityAt would white-screen the whole sidebar.
    const sinceRaw = sinceOf(s)
    const since = Number.isFinite(sinceRaw) ? sinceRaw : Date.now()
    const stateLabel = BUCKETS.find((b) => b.state === state)?.label ?? ''
    const openMenu = (e: React.MouseEvent): void => {
      e.preventDefault()
      setWorkMenu(null)
      setMenu({
        sessionId: s.sessionId,
        providerId: s.providerId,
        slug,
        title: titleOf(s),
        pid: s.live?.pid ?? null,
        state,
        feature,
        x: e.clientX,
        y: e.clientY
      })
    }
    const sessionMenu: MenuState = {
      sessionId: s.sessionId,
      providerId: s.providerId,
      slug,
      title: titleOf(s),
      pid: s.live?.pid ?? null,
      state,
      feature,
      x: 0,
      y: 0
    }
    return (
      <div key={s.sessionId}>
        <Row
          kind="session"
          dotTone={dotToneOf(state)}
          on={focusedSid === s.sessionId}
          needs={state === 'blocked'}
          // Unread = still in needsResp (alerts), which is precisely "finished and not
          // yet opened": clicking the row moves it alerts→acked below, and a session that
          // runs again is reset() out of both, so the next turn-end re-arms it. Scoped to
          // `done` because blocked already carries its own, louder treatment and would
          // otherwise wear both — and because shipped outranks done deliberately (a
          // merged session shouldn't keep nagging to be read).
          unread={state === 'done' && needsResp.has(s.sessionId)}
          onClick={() => {
            if (selectMode) return toggleCheck(s.sessionId)
            sessionAlerts.clear(s.sessionId)
            launchClaude({
              providerId: s.providerId,
              cwd: s.cwd,
              resumeId: s.sessionId,
              label: titleOf(s)
            })
          }}
          onContextMenu={openMenu}
          dot={
            selectMode ? (
              <input
                type="checkbox"
                className="sb-select-check"
                checked={checked.has(s.sessionId)}
                onClick={(e) => e.stopPropagation()}
                onChange={() => toggleCheck(s.sessionId)}
              />
            ) : undefined
          }
          label={
            editing === s.sessionId ? (
              <input
                autoFocus
                className="w-full min-w-0 bg-transparent border-b border-solid border-sx-accent text-sx-text text-[13px] outline-none"
                value={draft}
                onClick={(e) => e.stopPropagation()}
                onChange={(e) => setDraft(e.target.value)}
                onBlur={() => submitRename(s.sessionId)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') submitRename(s.sessionId)
                  if (e.key === 'Escape') setEditing(null)
                }}
              />
            ) : (
              <span className="flex w-full min-w-0 items-center gap-1.5">
                <span
                  className="flex shrink-0 text-sx-faint"
                  title={s.providerId === 'codex' ? 'Codex' : 'Claude Code'}
                >
                  <AgentLogo providerId={s.providerId} size={13} />
                </span>
                <OverflowLabel className="flex-1" marquee>
                  {titleOf(s)}
                </OverflowLabel>
              </span>
            )
          }
          onMouseEnter={(e) => {
            setRowActionOcclusion(e.currentTarget as HTMLElement, true)
            if (timeTipTimer.current != null) window.clearTimeout(timeTipTimer.current)
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
            timeTipTimer.current = window.setTimeout(
              () =>
                setTimeTip({
                  text: `${stateLabel} · ${elapsedTime(new Date(since).toISOString())} · ${new Date(since).toLocaleString()}`,
                  top: r.top + r.height / 2,
                  left: Math.max(6, Math.min(r.right + 8, window.innerWidth - 230))
                }),
              700
            )
          }}
          onMouseLeave={(e) => {
            setRowActionOcclusion(e.currentTarget as HTMLElement, false)
            if (timeTipTimer.current != null) window.clearTimeout(timeTipTimer.current)
            timeTipTimer.current = null
            setTimeTip(null)
          }}
          meta={
            <span className="relative flex h-6 w-0 items-center">
              <span
                data-session-actions
                className="sb-row-actions pointer-events-none absolute right-0 z-[1] flex items-center gap-1 rounded-l-md pl-1 opacity-0 transition-opacity duration-150 group-hover/row:pointer-events-auto group-hover/row:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100"
              >
                <Tooltip
                  tip={
                    feature && actions.isStarting(feature)
                      ? 'Dev servers are starting'
                      : feature
                        ? 'Dev servers and previews'
                        : 'Add repo'
                  }
                >
                  <button
                    type="button"
                    className={`flex h-6 w-6 items-center justify-center text-sx-faint hover:text-sx-text${feature && actions.isStarting(feature) ? ' [&>svg]:animate-spin' : ''}`}
                    aria-label={feature ? 'Dev servers and previews' : 'Add repo'}
                    onClick={(e) => {
                      e.stopPropagation()
                      if (!feature) {
                        setAddRepo({ sessionId: s.sessionId, providerId: s.providerId })
                        return
                      }
                      const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
                      setMenu(null)
                      setWorkMenu({ ...sessionMenu, x: r.right, y: r.bottom + 4 })
                    }}
                  >
                    <Icon
                      name={
                        feature && actions.isStarting(feature)
                          ? 'circleWork'
                          : feature && actions.isRunning(feature)
                            ? 'globe'
                            : feature
                              ? 'play'
                              : 'plus'
                      }
                      size={13}
                    />
                  </button>
                </Tooltip>
                <Tooltip tip="Rename">
                  <button
                    type="button"
                    className="flex h-6 w-6 items-center justify-center text-sx-faint hover:text-sx-text"
                    aria-label="Rename session"
                    onClick={(e) => {
                      e.stopPropagation()
                      setDraft(sessionMenu.title)
                      setEditing(sessionMenu.sessionId)
                    }}
                  >
                    <Icon name="edit" size={13} />
                  </button>
                </Tooltip>
                {state !== 'archived' && winOf.has(s.sessionId) && (
                  <Tooltip tip={state === 'shipped' ? 'Clean up and archive' : 'Archive'}>
                    <button
                      type="button"
                      className="flex h-6 w-6 items-center justify-center text-sx-faint hover:text-sx-text"
                      aria-label={
                        state === 'shipped' ? 'Clean up and archive session' : 'Archive session'
                      }
                      onClick={(e) => {
                        e.stopPropagation()
                        if (state === 'shipped') void runCleanup(s.sessionId, titleOf(s))
                        else void archiveSession(s.sessionId)
                      }}
                    >
                      <Icon name="archive" size={13} />
                    </button>
                  </Tooltip>
                )}
                {state === 'archived' && (
                  <Tooltip tip="Delete">
                    <button
                      type="button"
                      className="flex h-6 w-6 items-center justify-center text-sx-faint hover:text-sx-red"
                      aria-label="Delete session"
                      onClick={(e) => {
                        e.stopPropagation()
                        void deleteSession(sessionMenu)
                      }}
                    >
                      <Icon name="trash" size={13} />
                    </button>
                  </Tooltip>
                )}
              </span>
            </span>
          }
        />
      </div>
    )
  }

  return (
    <div className="sidebar sb text-sx-text">
      <div className="sb-resize" onMouseDown={startResize} title="Drag to resize" />

      {/* Traffic-light clearance. Global history/sidebar controls live in AppShell. */}
      <div className="sb-topdrag" />

      <div className={`sb-launchers${listScrolled ? ' scrolled' : ''}`}>
        <div className="sb-launch-row">
          <button
            className="sb-launch-main"
            onClick={() => workspaceBus.act()?.openNewSession('tab')}
          >
            <Icon name="edit" size={17} />
            <span>New chat</span>
          </button>
          <Tooltip tip="Quick chat">
            <button
              className="sb-launch-quick"
              aria-label="Quick chat"
              aria-haspopup="menu"
              aria-expanded={quickMenu != null}
              onClick={(event) => {
                const rect = event.currentTarget.getBoundingClientRect()
                setQuickMenu({ x: rect.right, y: rect.bottom + 4, upY: rect.top - 4 })
              }}
            >
              <Icon name="quickChat" size={16} />
            </button>
          </Tooltip>
          {open.length > 0 && (
            <Tooltip tip={selectMode ? 'Finish selecting sessions' : 'Select sessions'}>
              <button
                className={`sb-launch-quick${selectMode ? ' active' : ''}`}
                aria-label={selectMode ? 'Finish selecting sessions' : 'Select sessions'}
                onClick={() => {
                  setSelectMode((v) => !v)
                  setChecked(new Set())
                }}
              >
                <Icon name="select" size={16} />
              </button>
            </Tooltip>
          )}
        </div>
      </div>

      <div
        ref={scrollRef}
        className="sb-scroll"
        onScroll={(event) => setListScrolled(event.currentTarget.scrollTop > 1)}
      >
        <nav className="sb-nav" aria-label="App sections">
          {navViews.map((v) => (
            <button
              key={v.id}
              className={`sb-nav-tab${activeTab === v.id ? ' active' : ''}`}
              onClick={() => onNavigate(v.id)}
            >
              <span className="sb-nav-icon">
                <Icon name={v.icon} size={16} />
              </span>
              <span>{v.label}</span>
            </button>
          ))}
        </nav>
        <div className="pt-[6px]">
          <>
            {selectMode && (
              <div className="flex items-center gap-2 pl-[8px] pr-[14px] py-1 text-[11px] text-sx-dim">
                <span className="mr-auto">{checked.size} selected</span>
                <button
                  className="disabled:opacity-40 hover:text-sx-text"
                  disabled={checked.size < 2}
                  onClick={bulkCombine}
                >
                  Combine
                </button>
                <button
                  className="disabled:opacity-40 hover:text-sx-text"
                  disabled={!checkedLive.length}
                  onClick={bulkKill}
                >
                  Kill{checkedLive.length ? ` (${checkedLive.length})` : ''}
                </button>
                <button
                  className="disabled:opacity-40 hover:text-sx-red"
                  disabled={!checked.size}
                  onClick={() => void bulkDelete()}
                >
                  Delete
                </button>
              </div>
            )}

            {loading && open.length === 0 ? (
              <div className="pl-[8px] pr-[14px] py-2 text-[12px] text-sx-faint">Loading…</div>
            ) : open.length === 0 ? (
              <div className="pl-[8px] pr-[14px] py-2 text-[12px] text-sx-faint">
                Nothing open. Start a session from a repo below.
              </div>
            ) : (
              <div>
                {groupUnits.map((u) => (
                  <div key={u.key}>
                    <Group
                      header={
                        winEdit === u.win?.id ? (
                          <div className="flex items-baseline pl-[8px] pr-[14px] pt-[5px] pb-[3px]">
                            <input
                              autoFocus
                              className="w-full min-w-0 bg-transparent border-b border-solid border-sx-accent text-sx-text text-[12.5px] font-[650] outline-none"
                              value={winDraft}
                              onClick={(e) => e.stopPropagation()}
                              onChange={(e) => setWinDraft(e.target.value)}
                              onBlur={() => {
                                workspaceBus.act()?.rename(u.win!.id, winDraft)
                                setWinEdit(null)
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  workspaceBus.act()?.rename(u.win!.id, winDraft)
                                  setWinEdit(null)
                                }
                                if (e.key === 'Escape') setWinEdit(null)
                              }}
                            />
                          </div>
                        ) : (
                          <GroupHeader
                            name={u.win?.name ?? 'Window'}
                            onDoubleClick={() => {
                              setWinDraft(u.win?.name ?? '')
                              setWinEdit(u.win?.id ?? null)
                            }}
                            title="Double-click to rename this window"
                          />
                        )
                      }
                    >
                      {u.items.map((it) => renderRow(it))}
                    </Group>
                  </div>
                ))}
                {buckets.map((b, bi) => (
                  <div key={b.state}>
                    <BucketHeader
                      label={
                        b.state === 'shipped' && week && (week.merged > 0 || week.open > 0) ? (
                          <span className="inline-flex items-center gap-2">
                            <span>{b.label}</span>
                            <Tooltip
                              tip={
                                <span>
                                  This week: <b>{week.merged}</b> merged &middot; <b>{week.open}</b>{' '}
                                  open
                                  {week.toReview > 0 ? (
                                    <>
                                      {' '}
                                      &middot; <b>{week.toReview}</b> to review
                                    </>
                                  ) : null}
                                </span>
                              }
                            >
                              <span className="inline-flex items-center gap-1 text-[11px] text-sx-faint">
                                <Icon name="pr" size={11} />
                                {week.merged}
                              </span>
                            </Tooltip>
                          </span>
                        ) : (
                          b.label
                        )
                      }
                      first={bi === 0}
                      collapsed={collapsedBuckets[b.state as Exclude<State, 'archived'>]}
                      onClick={() => toggleCollapsed(`bucket:${b.state}`)}
                    />
                    {!collapsedBuckets[b.state as Exclude<State, 'archived'>] &&
                      b.units.map((u) => renderRow(u.items[0]))}
                  </div>
                ))}
                {archived.length > 0 && (
                  <div className={archivedOpen ? '' : 'pb-[14px]'}>
                    <BucketHeader
                      label="Archived"
                      collapsed={!archivedOpen}
                      onClick={() => toggleCollapsed('archived-open')}
                    />
                    {archivedOpen && archived.map((a) => renderRow({ ...a, state: 'archived' }))}
                  </div>
                )}
              </div>
            )}
          </>
        </div>

        <RepoTree index={index} actions={actions} />
      </div>

      {/* Standing cross-repo chores, pinned directly above the footer so they can't
          scroll out of sight. Renders nothing when there's nothing to do. */}
      <HousekeepingChips index={index} actions={actions} />
      <nav className="sb-config-footer" aria-label="Configuration">
        <Tooltip tip="Play WUPHFtree sound">
          <button type="button" aria-label="Play WUPHFtree sound" onClick={onPlaySound}>
            <Icon name="sound" size={16} />
          </button>
        </Tooltip>
        <span className="sb-config-sep" aria-hidden="true" />
        <Tooltip tip="Theme & appearance · preview changes live (⌘⇧T)">
          <button
            type="button"
            className={themeOpen ? 'active' : ''}
            aria-label="Theme and appearance"
            onClick={onToggleTheme}
          >
            <Icon name="palette" size={16} />
          </button>
        </Tooltip>
        <Tooltip tip="Keyboard shortcuts (⌘/)">
          <button
            type="button"
            className={shortcutsOpen ? 'active' : ''}
            aria-label="Keyboard shortcuts"
            onClick={onToggleShortcuts}
          >
            <Icon name="keyboard" size={16} />
          </button>
        </Tooltip>
        <Tooltip tip="Settings (⌘,)">
          <button
            type="button"
            className={activeTab === 'settings' ? 'active' : ''}
            aria-label="Settings"
            onClick={() => onNavigate('settings')}
          >
            <Icon name="cog" size={16} />
          </button>
        </Tooltip>
      </nav>
      {timeTip && (
        <div className="sb-time-tip" style={{ top: timeTip.top, left: timeTip.left }}>
          {timeTip.text}
        </div>
      )}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            ...featureMenuItems(menu),
            {
              label: 'Rename',
              icon: 'edit',
              onClick: () => {
                setDraft(menu.title)
                setEditing(menu.sessionId)
              }
            },
            ...(winOf.has(menu.sessionId)
              ? [
                  {
                    label: menu.state === 'shipped' ? 'Clean up and archive' : 'Archive',
                    icon: 'archive',
                    onClick: () => {
                      if (menu.state === 'shipped') void runCleanup(menu.sessionId, menu.title)
                      else void archiveSession(menu.sessionId)
                    }
                  }
                ]
              : []),
            ...(menu.pid != null
              ? [{ label: 'Kill', icon: 'power', onClick: () => killSession(menu.sessionId) }]
              : []),
            {
              label: 'Delete',
              danger: true,
              icon: 'trash',
              onClick: () => void deleteSession(menu)
            }
          ]}
        />
      )}
      {quickMenu && (
        <ContextMenu
          x={quickMenu.x}
          y={quickMenu.y}
          upY={quickMenu.upY}
          items={(['claude', 'codex'] as const).map((providerId) => ({
            label: providerId === 'claude' ? 'Claude Code' : 'Codex',
            icon: <AgentLogo providerId={providerId} size={14} />,
            onClick: () => workspaceBus.act()?.quickChat(providerId)
          }))}
          onClose={() => setQuickMenu(null)}
        />
      )}

      {workMenu && (
        <ContextMenu
          x={workMenu.x}
          y={workMenu.y}
          onClose={() => setWorkMenu(null)}
          items={featureMenuItems(workMenu)}
        />
      )}

      {addRepo && (
        <RepoMultiPicker
          repos={index.repos}
          excluded={new Set((addRepo.feature?.entries ?? []).map((entry) => entry.repo))}
          onClose={() => setAddRepo(null)}
          onAdd={(repos) =>
            actions.addReposToSession(addRepo.sessionId, addRepo.providerId, repos, addRepo.feature)
          }
        />
      )}
    </div>
  )
}

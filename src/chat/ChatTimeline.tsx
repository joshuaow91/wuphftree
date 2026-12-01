import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
  type RefObject
} from 'react'
import { flushSync } from 'react-dom'
import { LegendList, type LegendListRef } from '@legendapp/list/react'
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileText,
  Shuffle,
  MessageSquarePlus,
  ThumbsDown,
  ThumbsUp
} from 'lucide-react'
import { FileTypeIcon } from '../components/FileTypeIcon'
import { ChatMarkdown } from './ChatMarkdown'
import { useSmoothText } from './useSmoothText'
import { workingWord } from './workingWords'
import { ChatOrb } from './ChatOrb'
import { ChatAttachments } from './ChatAttachments'
import { ToolRow, editStats } from './ToolRow'
import { diffBus } from '../lib/diffBus'
import { TimelineMinimap } from './TimelineMinimap'
import type { TimelineEntry, WorkLogEntry } from './t3/timeline'
import type { AgentIntegrations, TurnDiffSummary } from '@shared/types'
import {
  computeStableMessagesTimelineRows,
  deriveMessagesTimelineRows,
  deriveTimelineMinimapItems,
  resolveTimelineIsAtEnd,
  resolveTimelineMinimapHasPersistentGutter,
  resolveTimelineMinimapHitStripWidth,
  resolveTimelineRowHeight,
  resolveTimelineRowTop,
  type MessagesTimelineRow,
  type StableMessagesTimelineRowsState,
  type TimelinePositionState
} from './timelineRows'

// The message thread, virtualized with LegendList over a FLAT array of small
// typed rows (message / work / work-toggle / turn-fold / plan / working). Layout
// mirrors t3's MessagesTimeline; styled with plain CSS (.cht-*, see styles.css).
// The container is deliberately non-flex — LegendList absolutely-positions its
// rows, so a flex scroller would collapse to a blank pane.

// Live "working" status line (like the terminal's): orb + activity + elapsed. The
// activity label carries the AIcss thinking-state shimmer (see .cht-work-act).
/** 28_700 → "28.7k", the terminal's shortening. */
function shortTokens(n: number): string {
  if (n < 1000) return String(n)
  const k = n / 1000
  return `${k < 100 ? k.toFixed(1) : Math.round(k)}k`
}

function WorkingIndicator({
  since,
  activity,
  agents = 0,
  outputTokens = 0,
  thinking = false
}: {
  since: number
  activity: string
  /** Subagents still running. Worth its own clause: while they work the parent has
   *  nothing to stream, so the line would otherwise read "Thinking" for minutes. */
  agents?: number
  /** Output tokens streamed this turn, and whether it is thinking — the same two
   *  facts the terminal puts beside the clock. */
  outputTokens?: number
  thinking?: boolean
}) {
  const [, force] = useState(0)
  const seed = useRef(Math.floor(Math.random() * 97))
  useEffect(() => {
    const iv = setInterval(() => force((n) => n + 1), 1000)
    return () => clearInterval(iv)
  }, [])
  const secs = Math.max(0, Math.floor((Date.now() - since) / 1000))
  const elapsed = secs < 60 ? `${secs}s` : `${Math.floor(secs / 60)}m ${secs % 60}s`
  // Only the generic "Working" gets a whimsical stand-in — "Thinking" and live tool
  // names are real information. Seeded per mount so two panes don't rotate in lockstep.
  const label = activity === 'Working' ? workingWord(secs, seed.current) : activity
  return (
    <div className="cht-working">
      <ChatOrb size={16} label={activity} />
      <span className="cht-work-act">{label}…</span>
      {agents > 0 && (
        <span className="cht-work-agents">
          &middot; {agents} background agent{agents === 1 ? '' : 's'}
        </span>
      )}
      <span className="cht-work-meta">
        (
        {[
          elapsed,
          outputTokens > 0 ? `\u2193 ${shortTokens(outputTokens)} tokens` : null,
          thinking ? 'thinking' : null
        ]
          .filter(Boolean)
          .join(' \u00b7 ')}
        )
      </span>
    </div>
  )
}

// A copy-to-clipboard button (hover-revealed on assistant messages).
function MessageActions({
  text,
  turnId,
  createdAt
}: {
  text: string
  turnId: string | null
  createdAt: string
}) {
  const [done, setDone] = useState(false)
  const [feedback, setFeedback] = useState<'up' | 'down' | null>(null)
  const { providerId, providerThreadId, onFork } = useContext(RowCtx)
  const timestamp = new Date(createdAt).toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit'
  })
  return (
    <div className="cht-actions">
      <button
        className="cht-copy"
        title="Copy"
        onClick={() => {
          void window.api.system.writeClipboard(text).then(() => {
            setDone(true)
            setTimeout(() => setDone(false), 1200)
          })
        }}
      >
        {done ? <Check size={15} /> : <Copy size={15} />}
      </button>
      {providerId === 'codex' && (
        <>
          <button
            className={`cht-copy${feedback === 'up' ? ' on' : ''}`}
            title="Good response"
            aria-label="Good response"
            aria-pressed={feedback === 'up'}
            onClick={() => {
              setFeedback('up')
              void window.api.chat
                .codexRequest('feedback/upload', {
                  classification: 'thumbs_up',
                  threadId: providerThreadId,
                  includeLogs: false,
                  tags: { source: 'wuphftree', turnId: turnId ?? '' }
                })
                .catch(() => setFeedback(null))
            }}
          >
            <ThumbsUp size={15} />
          </button>
          <button
            className={`cht-copy${feedback === 'down' ? ' on' : ''}`}
            title="Bad response"
            aria-label="Bad response"
            aria-pressed={feedback === 'down'}
            onClick={() => {
              setFeedback('down')
              void window.api.chat
                .codexRequest('feedback/upload', {
                  classification: 'thumbs_down',
                  threadId: providerThreadId,
                  includeLogs: false,
                  tags: { source: 'wuphftree', turnId: turnId ?? '' }
                })
                .catch(() => setFeedback(null))
            }}
          >
            <ThumbsDown size={15} />
          </button>
        </>
      )}
      {providerId === 'codex' && turnId && (
        <button
          className="cht-copy"
          title="Branch in new chat"
          aria-label="Branch in new chat"
          onClick={() => onFork(turnId)}
        >
          <Shuffle size={15} />
        </button>
      )}
      <time className="cht-hover-action" dateTime={createdAt}>
        {timestamp}
      </time>
    </div>
  )
}

interface TurnSource {
  key: string
  turnId: string
  cwd?: string
}

interface CardFile {
  path: string
  add: number
  del: number
}

const fileParent = (path: string): string => {
  const slash = path.lastIndexOf('/')
  return slash < 0 ? '' : path.slice(0, slash)
}

// A file row: opens its diff in the dock. With a checkpoint `turnSource` it opens
// the frozen per-turn diff; without one (a replayed turn) it opens the file's
// live-git diff.
function FileRow({
  f,
  turnSource,
  sessionKey,
  cwd
}: {
  f: CardFile
  turnSource?: TurnSource
  sessionKey: string
  cwd: string
}) {
  const name = f.path.slice(f.path.lastIndexOf('/') + 1)
  // Always tag the request with the session (key) so the pane router opens the diff
  // in THIS session's own Diff tab. Without a checkpoint we pass an empty turnId —
  // routing-only identity; the Diff tab then renders live git for the file's dir.
  const onOpen = (): void =>
    turnSource
      ? diffBus.openTab('', f.path, turnSource)
      : diffBus.openTab(fileParent(f.path), f.path, {
          key: sessionKey,
          turnId: '',
          cwd
        })
  return (
    <button className="cht-files-fn" title={f.path} onClick={onOpen}>
      <FileTypeIcon path={f.path} size={14} />
      <span className="cht-files-name">{name}</span>
      <span className="cht-files-nums">
        {f.add > 0 && <span className="cht-plus">+{f.add}</span>}
        {f.del > 0 && <span className="cht-minus">−{f.del}</span>}
      </span>
    </button>
  )
}

// The files a turn touched, grouped by directory, each opening its diff in the
// dock (t3's placement on the terminal assistant row). Prefers the turn's git
// checkpoint (live turns, drift-free); falls back to reconstructing from the
// turn's edit entries when there's no checkpoint (a turn replayed from history).
export function ChangedFiles({
  summary,
  workEntries,
  sessionKey,
  cwd
}: {
  summary?: TurnDiffSummary
  workEntries?: readonly WorkLogEntry[]
  sessionKey: string
  cwd: string
}) {
  const [open, setOpen] = useState(true)
  const [showAll, setShowAll] = useState(false)
  const [undoing, setUndoing] = useState(false)
  const [undoResult, setUndoResult] = useState<string | null>(null)

  const turnSource: TurnSource | undefined =
    summary && summary.files.length > 0
      ? { key: sessionKey, turnId: summary.turnId, cwd }
      : undefined

  // Unify both sources to { path, add, del }.
  const files: CardFile[] = []
  if (turnSource && summary) {
    for (const f of summary.files) files.push({ path: f.path, add: f.additions, del: f.deletions })
  } else if (workEntries) {
    const byPath = new Map<string, CardFile>()
    for (const e of workEntries) {
      const s = editStats(e)
      if (!s) continue
      const cur = byPath.get(s.path) ?? { path: s.path, add: 0, del: 0 }
      byPath.set(s.path, { path: s.path, add: cur.add + s.add, del: cur.del + s.del })
    }
    files.push(...byPath.values())
  }
  if (files.length === 0) return null

  let totAdd = 0
  let totDel = 0
  for (const f of files) {
    totAdd += f.add
    totDel += f.del
  }

  return (
    <div className="cht-files">
      <div className="cht-files-head">
        <button className="cht-files-toggle" onClick={() => setOpen((v) => !v)}>
          <span className="cht-files-icon">
            <FileText size={15} />
          </span>
          <span className="cht-files-title">
            Edited {files.length} file{files.length === 1 ? '' : 's'}
            <small>
              <span className="cht-plus">+{totAdd}</span>{' '}
              <span className="cht-minus">−{totDel}</span>
            </small>
          </span>
        </button>
        {turnSource && (
          <button
            className="cht-files-undo"
            disabled={undoing || undoResult === 'Undone'}
            title={
              undoResult && undoResult !== 'Undone' ? undoResult : 'Undo this turn’s file changes'
            }
            onClick={() => {
              setUndoing(true)
              void window.api.diff
                .revertTurn(turnSource.key, turnSource.turnId)
                .then((result) =>
                  setUndoResult(result.ok ? 'Undone' : result.error || 'Undo failed')
                )
                .finally(() => setUndoing(false))
            }}
          >
            {undoResult === 'Undone' ? 'Undone' : undoing ? 'Undoing…' : 'Undo'}
          </button>
        )}
        <button
          className="cht-files-view"
          onClick={() =>
            files[0] &&
            (turnSource
              ? diffBus.openTab('', files[0].path, turnSource)
              : diffBus.openTab(fileParent(files[0].path), files[0].path, {
                  key: sessionKey,
                  turnId: '',
                  cwd
                }))
          }
        >
          Review
        </button>
      </div>
      {open && (
        <div className="cht-files-dir">
          {(showAll ? files : files.slice(0, 3)).map((f) => (
            <FileRow key={f.path} f={f} turnSource={turnSource} sessionKey={sessionKey} cwd={cwd} />
          ))}
          {files.length > 3 && (
            <button className="cht-files-more" onClick={() => setShowAll((value) => !value)}>
              {showAll ? 'Show fewer files' : `Show ${files.length - 3} more files`}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Row rendering — shared callbacks flow through context so renderItem stays
// closure-free (rows only re-render when their own data changes).
// ---------------------------------------------------------------------------

interface RowShared {
  cwd: string
  sessionKey: string
  /** Native provider thread id. This can differ from WUPHFtree's durable workspace key
   * after a new Codex thread is created or a historical thread is rebound. */
  providerThreadId: string
  /** The thinking entry still receiving chunks, or null. Drives live auto-expand — the
   *  terminal shows reasoning as it arrives, and folding it until the turn ends is what
   *  made the chat feel like it was doing less. */
  liveThinkingId: string | null
  onToggleTurnFold: (turnId: string) => void
  onToggleWorkGroup: (groupId: string, anchorElement?: HTMLElement) => void
  apps: AgentIntegrations['apps']
  providerId: 'claude' | 'codex'
  onFork: (turnId: string) => void
  onRefine: (quote: string) => void
}
const RowCtx = createContext<RowShared>(null!)

function UserPrompt({ text }: { text: string }) {
  const { apps } = useContext(RowCtx)
  const mention = /\[@([^\]]+)\]\(plugin:\/\/([^\)]+)\)/g
  const parts: React.ReactNode[] = []
  let cursor = 0
  for (const match of text.matchAll(mention)) {
    const start = match.index ?? 0
    if (start > cursor) parts.push(text.slice(cursor, start))
    const app = apps.find((candidate) => candidate.id === match[2])
    const iconUrl = app?.iconUrlDark || app?.iconUrl
    parts.push(
      <span className="cht-app-mention" key={`${start}:${match[2]}`}>
        {iconUrl ? <img src={iconUrl} alt="" /> : <span className="cht-app-glyph" />}
        {match[1]}
      </span>
    )
    cursor = start + match[0].length
  }
  if (!parts.length) return <>{text}</>
  if (cursor < text.length) parts.push(text.slice(cursor))
  return <>{parts}</>
}

function TimelineRow({ row }: { row: MessagesTimelineRow }) {
  const ctx = useContext(RowCtx)
  const [selection, setSelection] = useState('')
  // Unconditional, before any early return — the assistant branch below is reached only
  // for some rows, and a hook called there would break hook order. Non-assistant rows
  // pass '' with streaming false, which snaps and does no work.
  const isAssistant = row.kind === 'message' && row.message.role !== 'user'
  const smoothed = useSmoothText(
    isAssistant ? row.message.text : '',
    isAssistant && !!row.message.streaming
  )

  if (row.kind === 'message' && row.message.role === 'user') {
    const m = row.message
    return (
      <div className="cht-user">
        {m.attachments && m.attachments.length > 0 && <ChatAttachments paths={m.attachments} />}
        {m.text && (
          <div className="cht-bubble">
            <UserPrompt text={m.text} />
          </div>
        )}
      </div>
    )
  }

  if (row.kind === 'message') {
    const m = row.message
    // `.cht-assistant.streaming` carries the AIcss streaming-text caret. The text is
    // smoothed too: text_delta events are not token-sized — a fast turn delivers whole
    // sentences at once, so rendering them raw lands the prose in slabs. See
    // useSmoothText; finished messages and replayed history snap, only the live tail
    // is paced.
    return (
      <div
        className={`cht-assistant${m.streaming ? ' streaming' : ''}`}
        onMouseUp={(event) => {
          const selected = window.getSelection()?.toString().trim() ?? ''
          setSelection(
            selected && event.currentTarget.contains(window.getSelection()?.anchorNode ?? null)
              ? selected
              : ''
          )
        }}
      >
        <ChatMarkdown
          text={smoothed || (m.streaming ? '' : '(empty response)')}
          cwd={ctx.cwd}
          sessionId={ctx.sessionKey}
        />
        {selection && (
          <button
            type="button"
            className="cht-refine"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              ctx.onRefine(selection)
              setSelection('')
              window.getSelection()?.removeAllRanges()
            }}
          >
            <MessageSquarePlus size={13} />
            Refine selection
          </button>
        )}
        {(row.turnDiff || row.turnWorkEntries) && (
          <ChangedFiles
            summary={row.turnDiff}
            workEntries={row.turnWorkEntries}
            sessionKey={ctx.sessionKey}
            cwd={ctx.cwd}
          />
        )}
        {row.showAssistantMeta && m.text && (
          <MessageActions text={m.text} turnId={m.providerTurnId ?? null} createdAt={m.createdAt} />
        )}
      </div>
    )
  }

  if (row.kind === 'work')
    return <ToolRow entry={row.entry} live={ctx.liveThinkingId === row.entry.id} />

  if (row.kind === 'work-toggle') {
    const onToggle = (event: React.MouseEvent): void => {
      const anchor =
        event.currentTarget.closest<HTMLElement>('[data-timeline-row-id]') ?? event.currentTarget
      ctx.onToggleWorkGroup(row.groupId, anchor as HTMLElement)
    }
    return (
      <button
        type="button"
        className="cht-work-toggle"
        aria-expanded={row.expanded}
        aria-label={`${row.label}, ${row.hiddenCount} ${row.hiddenCount === 1 ? 'entry' : 'entries'}`}
        onClick={onToggle}
      >
        <span>{row.label}</span>
        {row.expanded ? (
          <ChevronDown size={13} className="cht-work-toggle-car" />
        ) : (
          <ChevronRight size={13} className="cht-work-toggle-car" />
        )}
      </button>
    )
  }

  if (row.kind === 'turn-fold')
    return (
      <button
        className="cht-turn-fold-row"
        aria-expanded={row.expanded}
        onClick={() => ctx.onToggleTurnFold(row.turnId)}
      >
        <span>{row.label}</span>
        {row.expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
      </button>
    )

  if (row.kind === 'plan')
    return (
      <div className="cht-plan">
        <div className="cht-plan-label">Proposed plan</div>
        <ChatMarkdown text={row.text} cwd={ctx.cwd} sessionId={ctx.sessionKey} />
      </div>
    )

  if (row.kind === 'working')
    return (
      <WorkingIndicator
        since={row.createdAt ? Number(row.createdAt) : Date.now()}
        activity={row.activity}
        agents={row.agents}
        outputTokens={row.outputTokens}
        thinking={row.thinking}
      />
    )

  return null
}

// Reuse prior row objects when unchanged so memoized rows skip re-render while the
// active turn streams.
function useStableRows(rawRows: MessagesTimelineRow[]): MessagesTimelineRow[] {
  const ref = useRef<StableMessagesTimelineRowsState>({ byId: new Map(), result: [] })
  ref.current = computeStableMessagesTimelineRows(rawRows, ref.current)
  return ref.current.result
}

export function ChatTimeline({
  entries,
  working,
  cwd,
  listRef,
  sessionKey,
  providerThreadId = sessionKey,
  turnDiffSummaries,
  liveThinkingId = null,
  bottomInset = 0,
  apps = [],
  providerId = 'claude',
  onFork = () => {},
  onRefine = () => {}
}: {
  entries: TimelineEntry[]
  working: {
    since: number
    activity: string
    agents?: number
    outputTokens?: number
    thinking?: boolean
  } | null
  cwd: string
  listRef: RefObject<LegendListRef | null>
  sessionKey: string
  providerThreadId?: string
  turnDiffSummaries: Record<string, TurnDiffSummary>
  /** state.currentThinkingId — the entry still streaming. */
  liveThinkingId?: string | null
  bottomInset?: number
  apps?: AgentIntegrations['apps']
  providerId?: 'claude' | 'codex'
  onFork?: (turnId: string) => void
  onRefine?: (quote: string) => void
}) {
  const [expandedTurnIds, setExpandedTurnIds] = useState<ReadonlySet<string>>(new Set())
  const [expandedWorkGroupIds, setExpandedWorkGroupIds] = useState<ReadonlySet<string>>(new Set())
  const [showScrollToEnd, setShowScrollToEnd] = useState(false)
  const [minimapStripMap] = useState(() => new Map<string, HTMLSpanElement>())
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null)
  // Remount key for the virtualized list. When a kept-alive session tab is hidden
  // (display:none), LegendList measures a 0-height viewport and drops to zero rows; it
  // doesn't recover on show. Bumping this key on re-show remounts the list so it
  // re-measures at full height and repaints the (already in-memory) transcript instantly.
  const [visKey, setVisKey] = useState(0)
  const wasHiddenRef = useRef(false)
  const [minimapHasGutter, setMinimapHasGutter] = useState(false)
  const [minimapHitStripWidth, setMinimapHitStripWidth] = useState(0)

  const onToggleTurnFold = useCallback((turnId: string) => {
    setExpandedTurnIds((existing) => {
      const next = new Set(existing)
      if (next.has(turnId)) next.delete(turnId)
      else next.add(turnId)
      return next
    })
  }, [])

  // Expanding a work group inserts rows above the anchor; compensate the scroll so
  // the clicked row stays put instead of the viewport jumping.
  const onToggleWorkGroup = useCallback(
    (groupId: string, anchorElement?: HTMLElement) => {
      const anchorBottomBefore = anchorElement?.getBoundingClientRect().bottom ?? null
      flushSync(() => {
        setExpandedWorkGroupIds((existing) => {
          const next = new Set(existing)
          if (next.has(groupId)) next.delete(groupId)
          else next.add(groupId)
          return next
        })
      })
      if (anchorBottomBefore === null || !anchorElement) return
      const delta = anchorElement.getBoundingClientRect().bottom - anchorBottomBefore
      if (Math.abs(delta) < 0.5) return
      const list = listRef.current
      const currentScroll = list?.getState?.().scroll
      if (list && typeof currentScroll === 'number')
        list.scrollToOffset({ offset: currentScroll + delta, animated: false })
    },
    [listRef]
  )

  const rawRows = useMemo(
    () =>
      deriveMessagesTimelineRows({
        timelineEntries: entries,
        expandedTurnIds,
        expandedWorkGroupIds,
        isWorking: working !== null,
        activeTurnStartedAt: working ? String(working.since) : null,
        activity: working?.activity ?? 'Working',
        agents: working?.agents ?? 0,
        outputTokens: working?.outputTokens ?? 0,
        thinking: working?.thinking ?? false,
        turnDiffSummaries
      }),
    [entries, expandedTurnIds, expandedWorkGroupIds, working, turnDiffSummaries]
  )
  const rows = useStableRows(rawRows)
  const minimapItems = useMemo(() => deriveTimelineMinimapItems(rows), [rows])

  useEffect(() => {
    const toggle = (event: Event): void => {
      const detail = (event as CustomEvent<{ sessionKey?: string }>).detail
      if (detail?.sessionKey !== sessionKey) return
      const turnIds = rows
        .filter((row) => row.kind === 'turn-fold')
        .map((row) => (row.kind === 'turn-fold' ? row.turnId : ''))
      const groupIds = rows
        .filter((row) => row.kind === 'work-toggle')
        .map((row) => (row.kind === 'work-toggle' ? row.groupId : ''))
      const anyCollapsed =
        turnIds.some((id) => !expandedTurnIds.has(id)) ||
        groupIds.some((id) => !expandedWorkGroupIds.has(id))
      setExpandedTurnIds(anyCollapsed ? new Set(turnIds) : new Set())
      setExpandedWorkGroupIds(anyCollapsed ? new Set(groupIds) : new Set())
    }
    window.addEventListener('wuphftree:activity-toggle', toggle)
    return () => window.removeEventListener('wuphftree:activity-toggle', toggle)
  }, [expandedTurnIds, expandedWorkGroupIds, rows, sessionKey])

  // Raise scroll-to-end visibility + drive the minimap in-view highlight straight
  // from the list's scroll state (no React commit per frame).
  const scrollFrameRef = useRef(0)
  const updateScrollState = useCallback(() => {
    const state = listRef.current?.getState?.() as
      (TimelinePositionState & { isAtEnd?: boolean; isNearEnd?: boolean }) | undefined
    const isAtEnd = resolveTimelineIsAtEnd(state)
    if (isAtEnd !== undefined) setShowScrollToEnd(!isAtEnd)
    if (!state || minimapItems.length === 0) return
    const scrollTop = state.scroll ?? 0
    const scrollBottom = scrollTop + (state.scrollLength ?? 0)
    for (const item of minimapItems) {
      const strip = minimapStripMap.get(item.id)
      if (!strip) continue
      const rowTop = resolveTimelineRowTop(state, item.rowIndex)
      const rowHeight = resolveTimelineRowHeight(state, item.rowIndex)
      const inView =
        rowTop !== null && rowTop < scrollBottom && rowTop + Math.max(1, rowHeight ?? 1) > scrollTop
      const next = inView ? 'true' : 'false'
      if (strip.dataset.inView !== next) strip.dataset.inView = next
    }
  }, [listRef, minimapItems, minimapStripMap])

  const handleScroll = useCallback(() => {
    if (scrollFrameRef.current) return
    scrollFrameRef.current = requestAnimationFrame(() => {
      scrollFrameRef.current = 0
      updateScrollState()
    })
  }, [updateScrollState])

  useEffect(() => {
    handleScroll()
    return () => {
      if (scrollFrameRef.current) cancelAnimationFrame(scrollFrameRef.current)
      scrollFrameRef.current = 0
    }
  }, [handleScroll, rows.length])

  // Measure the side gutter so the minimap strip never overlays the content column.
  useEffect(() => {
    if (!viewport) return
    const measure = (): void => {
      const w = viewport.getBoundingClientRect().width
      const nextGutter = resolveTimelineMinimapHasPersistentGutter(w)
      setMinimapHasGutter((cur) => (cur === nextGutter ? cur : nextGutter))
      setMinimapHitStripWidth(resolveTimelineMinimapHitStripWidth(w))
    }
    const frame = requestAnimationFrame(measure)
    const observer = new ResizeObserver(measure)
    observer.observe(viewport)
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [viewport])

  // Detect the pane going hidden (display:none, kept-alive tab switch) and re-shown, and
  // remount the list on re-show so it repaints from the in-memory transcript (no re-fetch).
  useEffect(() => {
    if (!viewport) return
    const io = new IntersectionObserver((entries) => {
      const showing = entries.some((e) => e.isIntersecting)
      if (!showing) wasHiddenRef.current = true
      else if (wasHiddenRef.current) {
        wasHiddenRef.current = false
        setVisKey((k) => k + 1)
      }
    })
    io.observe(viewport)
    return () => io.disconnect()
  }, [viewport])

  const shared = useMemo<RowShared>(
    () => ({
      cwd,
      sessionKey,
      providerThreadId,
      liveThinkingId,
      onToggleTurnFold,
      onToggleWorkGroup,
      apps,
      providerId,
      onFork,
      onRefine
    }),
    [
      cwd,
      sessionKey,
      providerThreadId,
      liveThinkingId,
      onToggleTurnFold,
      onToggleWorkGroup,
      apps,
      providerId,
      onFork,
      onRefine
    ]
  )

  const renderItem = useCallback(
    ({ item }: { item: MessagesTimelineRow }) => (
      <div className="cht-row" data-timeline-row-id={item.id} data-row-kind={item.kind}>
        <TimelineRow row={item} />
      </div>
    ),
    []
  )

  if (rows.length === 0)
    return (
      <div className="chat-empty">No messages yet — send one below to start the conversation.</div>
    )

  return (
    <RowCtx.Provider value={shared}>
      <div
        className="cht-viewport"
        ref={setViewport}
        role="log"
        aria-live="polite"
        aria-relevant="additions text"
        aria-busy={working !== null}
      >
        <LegendList<MessagesTimelineRow>
          key={visKey}
          ref={listRef as Ref<LegendListRef>}
          className="cht-list"
          data={rows}
          keyExtractor={(r) => r.id}
          getItemType={(r) => (r.kind === 'message' ? `message:${r.message.role}` : r.kind)}
          renderItem={renderItem}
          estimatedItemSize={90}
          initialScrollAtEnd
          maintainScrollAtEnd={{
            animated: false,
            on: { dataChange: true, itemLayout: true, layout: true }
          }}
          maintainVisibleContentPosition
          onScroll={handleScroll}
          ListHeaderComponent={<div className="cht-cap" />}
          ListFooterComponent={<div className="cht-cap" />}
        />
        <TimelineMinimap
          items={minimapItems}
          bottomInset={bottomInset}
          hasPersistentGutter={minimapHasGutter}
          hitStripWidth={minimapHitStripWidth}
          stripMap={minimapStripMap}
          onSelect={(item) => {
            setShowScrollToEnd(true)
            void listRef.current?.scrollToIndex?.({
              index: item.rowIndex,
              animated: true,
              viewOffset: 24
            })
          }}
        />
        {showScrollToEnd && (
          <div className="cht-scrollend" style={{ bottom: bottomInset + 8 }}>
            <button
              type="button"
              className="cht-scrollend-btn"
              title="Scroll to end"
              aria-label="Scroll to end"
              onClick={() => {
                setShowScrollToEnd(false)
                void listRef.current?.scrollToEnd?.({ animated: true })
              }}
            >
              <ChevronDown size={14} />
              Scroll to end
            </button>
          </div>
        )}
      </div>
    </RowCtx.Provider>
  )
}

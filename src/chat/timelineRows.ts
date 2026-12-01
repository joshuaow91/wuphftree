// Flattens the timeline into a flat array of small, individually-measured rows for
// LegendList to virtualize. Ported and adapted from pingdotgg/t3code (MIT) —
// apps/web/src/components/chat/MessagesTimeline.logic.ts — with Effect dropped and
// the checkpoint/revert/duration-metadata coupling replaced by the harness's
// simpler turnId + timestamp model. Virtualizing whole turns (giant items) is what
// broke the first attempt; small rows are the fix. See src/chat/t3/LICENSE.

import type { TurnDiffSummary } from '@shared/types'
import type { ChatMessage, TimelineEntry, TurnId, WorkLogEntry } from './t3/timeline'

const TIMELINE_MINIMAP_ITEM_SPACING = 8
export const TIMELINE_MINIMAP_MIN_ITEMS = 2
const TIMELINE_MINIMAP_MAX_HEIGHT_CSS = 'calc(100vh - 18rem)'
const TIMELINE_CONTENT_MAX_WIDTH = 768
const TIMELINE_MINIMAP_PERSISTENT_GUTTER = 48
const TIMELINE_MINIMAP_HIT_STRIP_LEFT = 12
const TIMELINE_MINIMAP_HIT_STRIP_MAX_WIDTH = 40
const TIMELINE_MINIMAP_EXPANDED_HIT_STRIP_WIDTH = '22rem'

// ---------------------------------------------------------------------------
// Row model
// ---------------------------------------------------------------------------

export type MessagesTimelineRow =
  | {
      kind: 'work'
      id: string
      createdAt: string
      entry: WorkLogEntry
    }
  | {
      kind: 'work-toggle'
      id: string
      createdAt: string
      groupId: string
      hiddenCount: number
      expanded: boolean
      onlyToolEntries: boolean
      /** Codex-style summary of the activity hidden by this row. */
      label: string
    }
  | {
      kind: 'turn-fold'
      id: string
      createdAt: string
      turnId: TurnId
      label: string
      expanded: boolean
    }
  | {
      kind: 'message'
      id: string
      createdAt: string
      message: ChatMessage
      showAssistantMeta: boolean
      // The turn's git-checkpoint changed-files summary (live turns), attached to
      // its terminal assistant row so the Changed-files card renders there.
      turnDiff?: TurnDiffSummary
      // The turn's edit work entries — the fallback the card reconstructs from
      // when no checkpoint exists (a turn replayed from the transcript).
      turnWorkEntries?: readonly WorkLogEntry[]
    }
  | { kind: 'plan'; id: string; createdAt: string; text: string }
  | {
      kind: 'working'
      id: string
      createdAt: string | null
      activity: string
      /** Subagents still running — the terminal's "waiting for background agents". */
      agents: number
      /** The turn's output tokens so far, and whether it is thinking — the terminal's
       *  "(7m 53s · ↓ 28.7k tokens · thinking)". */
      outputTokens: number
      thinking: boolean
    }

export interface StableMessagesTimelineRowsState {
  byId: Map<string, MessagesTimelineRow>
  result: MessagesTimelineRow[]
}

// ---------------------------------------------------------------------------
// Work predicates — adapted to the harness WorkLogEntry (tone/command/toolTitle),
// replacing t3's requestKind/itemType fields.
// ---------------------------------------------------------------------------

// A notice row: an API error, a retry streak, a dead session — a message about the
// run rather than a tool call, so it carries no tool input.
export function workLogEntryIsNotice(entry: WorkLogEntry): boolean {
  return !entry.toolData && (entry.tone === 'error' || entry.tone === 'info')
}

function workLogEntryIsToolLike(entry: WorkLogEntry): boolean {
  if (entry.tone === 'tool' || entry.tone === 'thinking' || entry.tone === 'error') return true
  if (entry.command !== undefined && entry.command.trim().length > 0) return true
  return entry.toolTitle !== undefined
}

function workEntryIndicatesToolNeutralStatus(_entry: WorkLogEntry): boolean {
  return false
}

function activitySummary(entries: readonly WorkLogEntry[]): string {
  const actions: string[] = []
  const add = (action: string): void => {
    if (!actions.includes(action)) actions.push(action)
  }
  for (const entry of entries) {
    const haystack = `${entry.label} ${entry.toolTitle ?? ''}`.toLowerCase()
    if (/read|search|find|view/.test(haystack)) add('read files')
    else if (/edit|write|patch|create/.test(haystack)) add('edited files')
    else if (/command|bash|terminal|shell/.test(haystack)) add('ran commands')
    else if (/test|verify|build|typecheck|lint/.test(haystack)) add('ran checks')
    else if (/agent|subagent|collab/.test(haystack)) add('used subagents')
    else if (/web|browse|page/.test(haystack)) add('browsed')
    else add('used tools')
  }
  const summary = actions.slice(0, 3).join(', ')
  return summary ? summary[0]!.toUpperCase() + summary.slice(1) : 'Activity'
}

function formatDuration(durationMs: number): string {
  if (!Number.isFinite(durationMs) || durationMs < 0) return '0ms'
  if (durationMs < 1_000) return `${Math.max(1, Math.round(durationMs))}ms`
  if (durationMs < 10_000) {
    const tenths = Math.round(durationMs / 100) / 10
    return tenths >= 10 ? '10s' : `${tenths.toFixed(1)}s`
  }
  if (durationMs < 60_000) return `${Math.round(durationMs / 1_000)}s`
  const minutes = Math.floor(durationMs / 60_000)
  const seconds = Math.round((durationMs % 60_000) / 1_000)
  return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`
}

function computeElapsedMs(startIso: string, endIso: string): number | null {
  const start = Date.parse(startIso)
  const end = Date.parse(endIso)
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null
  return Math.max(0, end - start)
}

function maxIsoTimestamp(a: string | null, b: string | null): string | null {
  if (a === null) return b
  if (b === null) return a
  return Date.parse(b) > Date.parse(a) ? b : a
}

// ---------------------------------------------------------------------------
// Derivation helpers
// ---------------------------------------------------------------------------

function deriveTerminalAssistantMessageIds(
  timelineEntries: ReadonlyArray<TimelineEntry>
): ReadonlySet<string> {
  const lastByResponseKey = new Map<string, string>()
  let nullTurnResponseIndex = 0
  for (const timelineEntry of timelineEntries) {
    if (timelineEntry.kind !== 'message') continue
    const { message } = timelineEntry
    if (message.role === 'user') {
      nullTurnResponseIndex += 1
      continue
    }
    if (message.role !== 'assistant') continue
    const responseKey = message.turnId
      ? `turn:${message.turnId}`
      : `unkeyed:${nullTurnResponseIndex}`
    lastByResponseKey.set(responseKey, message.id)
  }
  return new Set(lastByResponseKey.values())
}

// The latest turn present, treated as unsettled while a turn is in flight so its
// commentary/tools don't fold mid-work. (The harness has no per-turn lifecycle
// metadata, so this stands in for t3's runningTurnId/latestTurn.state.)
function deriveLatestTurnId(timelineEntries: ReadonlyArray<TimelineEntry>): TurnId | null {
  let latest: TurnId | null = null
  for (const entry of timelineEntries) {
    const turnId =
      entry.kind === 'message'
        ? entry.message.turnId
        : entry.kind === 'work'
          ? (entry.entry.turnId ?? null)
          : null
    if (turnId) latest = turnId
  }
  return latest
}

interface TurnFold {
  turnId: TurnId
  anchorEntryId: string
  createdAt: string
  hiddenEntryIds: ReadonlySet<string>
  label: string
}

// Settled turns fold their commentary + tool activity behind a "Worked for …" row
// anchored at the turn's first entry; the terminal assistant message stays visible.
function deriveTurnFolds(input: {
  timelineEntries: ReadonlyArray<TimelineEntry>
  terminalAssistantMessageIds: ReadonlySet<string>
  unsettledTurnId: TurnId | null
}): ReadonlyMap<string, TurnFold> {
  interface TurnGroup {
    entries: TimelineEntry[]
    terminalEntry: Extract<TimelineEntry, { kind: 'message' }> | null
    hasStreamingMessage: boolean
    startBoundary: string | null
  }
  const groupsByTurnId = new Map<TurnId, TurnGroup>()

  let pendingUserBoundary: string | null = null
  for (const entry of input.timelineEntries) {
    if (entry.kind === 'message' && entry.message.role === 'user') {
      pendingUserBoundary = entry.message.createdAt
      continue
    }
    const turnId =
      entry.kind === 'message' && entry.message.role === 'assistant'
        ? (entry.message.turnId ?? null)
        : entry.kind === 'work'
          ? (entry.entry.turnId ?? null)
          : null
    if (!turnId) continue
    let group = groupsByTurnId.get(turnId)
    if (!group) {
      group = {
        entries: [],
        terminalEntry: null,
        hasStreamingMessage: false,
        startBoundary: pendingUserBoundary
      }
      pendingUserBoundary = null
      groupsByTurnId.set(turnId, group)
    }
    group.entries.push(entry)
    if (entry.kind === 'message') {
      if (input.terminalAssistantMessageIds.has(entry.message.id)) group.terminalEntry = entry
      if (entry.message.streaming) group.hasStreamingMessage = true
    }
  }

  const foldsByAnchorEntryId = new Map<string, TurnFold>()
  for (const [turnId, group] of groupsByTurnId) {
    if (turnId === input.unsettledTurnId || group.hasStreamingMessage) continue
    const hiddenEntryIds = new Set<string>()
    for (const entry of group.entries) {
      // Why a turn ended badly stays on screen. A turn killed by an API error has no
      // terminal assistant message, so folding everything left "Worked for 3m 49s"
      // as the entire record of it — the pane looked like it had simply gone quiet.
      if (
        entry.kind === 'work' &&
        entry.entry.tone === 'error' &&
        workLogEntryIsNotice(entry.entry)
      )
        continue
      if (entry.id !== group.terminalEntry?.id) hiddenEntryIds.add(entry.id)
    }
    if (hiddenEntryIds.size === 0) continue

    const firstEntry = group.entries[0]
    const lastEntry = group.entries.at(-1)
    if (!firstEntry || !lastEntry) continue

    const lastEntryEnd =
      lastEntry.kind === 'message' ? lastEntry.message.updatedAt : lastEntry.createdAt
    const elapsedMs = computeElapsedMs(
      group.startBoundary ?? firstEntry.createdAt,
      maxIsoTimestamp(group.terminalEntry?.message.updatedAt ?? null, lastEntryEnd) ?? lastEntryEnd
    )
    const duration = elapsedMs !== null ? formatDuration(elapsedMs) : null

    // Keep the collapsed row as quiet as Codex's: elapsed work is the summary;
    // commands, edits, and commentary remain available when the row is expanded.
    const label = duration ? `Worked for ${duration}` : 'Worked'

    foldsByAnchorEntryId.set(firstEntry.id, {
      turnId,
      anchorEntryId: firstEntry.id,
      createdAt: firstEntry.createdAt,
      hiddenEntryIds,
      label
    })
  }
  return foldsByAnchorEntryId
}

// ---------------------------------------------------------------------------
// Flatten
// ---------------------------------------------------------------------------

export function deriveMessagesTimelineRows(input: {
  timelineEntries: ReadonlyArray<TimelineEntry>
  expandedTurnIds?: ReadonlySet<TurnId>
  expandedWorkGroupIds?: ReadonlySet<string>
  isWorking: boolean
  activeTurnStartedAt: string | null
  activity: string
  agents?: number
  outputTokens?: number
  thinking?: boolean
  turnDiffSummaries?: Record<string, TurnDiffSummary>
}): MessagesTimelineRow[] {
  const nextRows: MessagesTimelineRow[] = []
  const terminalAssistantMessageIds = deriveTerminalAssistantMessageIds(input.timelineEntries)
  const latestTurnId = deriveLatestTurnId(input.timelineEntries)
  const unsettledTurnId = input.isWorking ? latestTurnId : null
  const foldsByAnchorEntryId = deriveTurnFolds({
    timelineEntries: input.timelineEntries,
    terminalAssistantMessageIds,
    unsettledTurnId
  })

  const collapsedEntryIds = new Set<string>()
  for (const fold of foldsByAnchorEntryId.values()) {
    if (!input.expandedTurnIds?.has(fold.turnId)) {
      for (const entryId of fold.hiddenEntryIds) collapsedEntryIds.add(entryId)
    }
  }

  // Per-turn edit entries → the card's fallback source when a turn has no live
  // checkpoint (e.g. replayed from the transcript).
  const workEntriesByTurnId = new Map<TurnId, WorkLogEntry[]>()
  for (const entry of input.timelineEntries) {
    if (entry.kind !== 'work') continue
    const turnId = entry.entry.turnId
    if (!turnId) continue
    ;(workEntriesByTurnId.get(turnId) ?? workEntriesByTurnId.set(turnId, []).get(turnId)!).push(
      entry.entry
    )
  }

  for (let index = 0; index < input.timelineEntries.length; index += 1) {
    const timelineEntry = input.timelineEntries[index]
    if (!timelineEntry) continue

    const turnFold = foldsByAnchorEntryId.get(timelineEntry.id)
    if (turnFold) {
      nextRows.push({
        kind: 'turn-fold',
        id: `turn-fold:${turnFold.turnId}`,
        createdAt: turnFold.createdAt,
        turnId: turnFold.turnId,
        label: turnFold.label,
        expanded: input.expandedTurnIds?.has(turnFold.turnId) ?? false
      })
    }

    if (collapsedEntryIds.has(timelineEntry.id)) continue

    if (timelineEntry.kind === 'work') {
      const groupedEntries = [timelineEntry.entry]
      let cursor = index + 1
      while (cursor < input.timelineEntries.length) {
        const nextEntry = input.timelineEntries[cursor]
        if (
          !nextEntry ||
          nextEntry.kind !== 'work' ||
          collapsedEntryIds.has(nextEntry.id) ||
          foldsByAnchorEntryId.has(nextEntry.id)
        )
          break
        groupedEntries.push(nextEntry.entry)
        cursor += 1
      }
      const visible = groupedEntries.filter((e) => !workEntryIndicatesToolNeutralStatus(e))
      if (visible.length > 0) {
        const groupId = `work-group:${timelineEntry.id}`
        const expanded = input.expandedWorkGroupIds?.has(groupId) ?? false
        nextRows.push({
          kind: 'work-toggle',
          id: `work-toggle:${timelineEntry.id}`,
          createdAt: timelineEntry.createdAt,
          groupId,
          hiddenCount: visible.length,
          expanded,
          onlyToolEntries: visible.every((e) => workLogEntryIsToolLike(e)),
          label: activitySummary(visible)
        })
        if (expanded)
          for (const workEntry of visible)
            nextRows.push({
              kind: 'work',
              id: workEntry.id,
              createdAt: workEntry.createdAt,
              entry: workEntry
            })
      }
      index = cursor - 1
      continue
    }

    if (timelineEntry.kind === 'proposed-plan') {
      nextRows.push({
        kind: 'plan',
        id: timelineEntry.id,
        createdAt: timelineEntry.createdAt,
        text: timelineEntry.proposedPlan.text
      })
      continue
    }

    const message = timelineEntry.message
    const isTerminalAssistant =
      message.role === 'assistant' && terminalAssistantMessageIds.has(message.id)
    const stillInProgress =
      message.role === 'assistant' && unsettledTurnId !== null && message.turnId === unsettledTurnId
    const turnDiff =
      isTerminalAssistant && message.turnId ? input.turnDiffSummaries?.[message.turnId] : undefined
    const turnWorkEntries =
      isTerminalAssistant && message.turnId ? workEntriesByTurnId.get(message.turnId) : undefined

    nextRows.push({
      kind: 'message',
      id: timelineEntry.id,
      createdAt: timelineEntry.createdAt,
      message,
      showAssistantMeta: isTerminalAssistant && !stillInProgress,
      turnDiff: turnDiff && turnDiff.files.length > 0 ? turnDiff : undefined,
      turnWorkEntries: turnWorkEntries && turnWorkEntries.length > 0 ? turnWorkEntries : undefined
    })
  }

  if (input.isWorking) {
    nextRows.push({
      kind: 'working',
      id: 'working-indicator-row',
      createdAt: input.activeTurnStartedAt,
      activity: input.activity,
      agents: input.agents ?? 0,
      outputTokens: input.outputTokens ?? 0,
      thinking: input.thinking ?? false
    })
  }

  return nextRows
}

// ---------------------------------------------------------------------------
// Stable identity — reuse prior row objects when unchanged so memoized rows skip
// re-render while the active turn streams.
// ---------------------------------------------------------------------------

export function computeStableMessagesTimelineRows(
  rows: MessagesTimelineRow[],
  previous: StableMessagesTimelineRowsState
): StableMessagesTimelineRowsState {
  const next = new Map<string, MessagesTimelineRow>()
  let anyChanged = rows.length !== previous.byId.size

  const result = rows.map((row, index) => {
    const prevRow = previous.byId.get(row.id)
    const nextRow = prevRow && isRowUnchanged(prevRow, row) ? prevRow : row
    next.set(row.id, nextRow)
    if (!anyChanged && previous.result[index] !== nextRow) anyChanged = true
    return nextRow
  })

  return anyChanged ? { byId: next, result } : previous
}

function sameWorkEntries(
  a: readonly WorkLogEntry[] | undefined,
  b: readonly WorkLogEntry[] | undefined
): boolean {
  if (a === b) return true
  if (!a || !b || a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false
  return true
}

function isRowUnchanged(a: MessagesTimelineRow, b: MessagesTimelineRow): boolean {
  if (a.kind !== b.kind || a.id !== b.id) return false
  switch (a.kind) {
    case 'working':
      return a.createdAt === (b as typeof a).createdAt && a.activity === (b as typeof a).activity
    case 'plan':
      return a.text === (b as typeof a).text
    case 'turn-fold': {
      const bf = b as typeof a
      return a.createdAt === bf.createdAt && a.label === bf.label && a.expanded === bf.expanded
    }
    case 'work':
      return a.entry === (b as typeof a).entry
    case 'work-toggle': {
      const bw = b as typeof a
      return (
        a.createdAt === bw.createdAt &&
        a.groupId === bw.groupId &&
        a.hiddenCount === bw.hiddenCount &&
        a.expanded === bw.expanded &&
        a.onlyToolEntries === bw.onlyToolEntries &&
        a.label === bw.label
      )
    }
    case 'message': {
      const bm = b as typeof a
      return (
        a.message === bm.message &&
        a.showAssistantMeta === bm.showAssistantMeta &&
        a.turnDiff === bm.turnDiff &&
        sameWorkEntries(a.turnWorkEntries, bm.turnWorkEntries)
      )
    }
  }
}

// ---------------------------------------------------------------------------
// Scroll state + minimap geometry (pure) — consumed by ChatTimeline/TimelineMinimap.
// ---------------------------------------------------------------------------

export interface TimelineEndState {
  readonly isAtEnd?: boolean
  readonly isNearEnd?: boolean
}

export function resolveTimelineIsAtEnd(state: TimelineEndState | undefined): boolean | undefined {
  return state?.isNearEnd ?? state?.isAtEnd
}

export interface TimelinePositionState {
  readonly scroll?: number
  readonly scrollLength?: number
  readonly positionAtIndex?: (index: number) => number | undefined
  readonly sizeAtIndex?: (index: number) => number | undefined
}

export function resolveTimelineRowTop(
  state: TimelinePositionState,
  rowIndex: number
): number | null {
  const top = state.positionAtIndex?.(rowIndex)
  return typeof top === 'number' && Number.isFinite(top) ? top : null
}

export function resolveTimelineRowHeight(
  state: TimelinePositionState,
  rowIndex: number
): number | null {
  const height = state.sizeAtIndex?.(rowIndex)
  return typeof height === 'number' && Number.isFinite(height) ? height : null
}

export function resolveTimelineMinimapHeightStyle(itemCount: number): string {
  const naturalHeight = Math.max(1, (itemCount - 1) * TIMELINE_MINIMAP_ITEM_SPACING)
  return `min(${naturalHeight}px, ${TIMELINE_MINIMAP_MAX_HEIGHT_CSS})`
}

export function resolveTimelineMinimapTopPercent(index: number, itemCount: number): number {
  if (itemCount <= 1) return 0
  return (Math.max(0, Math.min(index, itemCount - 1)) / (itemCount - 1)) * 100
}

export function resolveTimelineMinimapIndexFromPointer(input: {
  readonly itemCount: number
  readonly railTop: number
  readonly railHeight: number
  readonly pointerY: number
}): number | null {
  if (input.itemCount <= 0 || input.railHeight <= 0) return null
  if (input.itemCount === 1) return 0
  const progress = Math.max(0, Math.min(1, (input.pointerY - input.railTop) / input.railHeight))
  return Math.max(0, Math.min(input.itemCount - 1, Math.round(progress * (input.itemCount - 1))))
}

export function resolveTimelineMinimapHasPersistentGutter(viewportWidth: number): boolean {
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) return false
  const contentWidth = Math.min(viewportWidth, TIMELINE_CONTENT_MAX_WIDTH)
  const sideGutter = Math.max(0, (viewportWidth - contentWidth) / 2)
  return sideGutter >= TIMELINE_MINIMAP_PERSISTENT_GUTTER
}

export function resolveTimelineMinimapHitStripWidth(viewportWidth: number): number {
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) return 0
  const contentWidth = Math.min(viewportWidth, TIMELINE_CONTENT_MAX_WIDTH)
  const sideGutter = Math.max(0, (viewportWidth - contentWidth) / 2)
  return Math.max(
    0,
    Math.min(
      TIMELINE_MINIMAP_HIT_STRIP_MAX_WIDTH,
      Math.floor(sideGutter) - TIMELINE_MINIMAP_HIT_STRIP_LEFT
    )
  )
}

export function resolveTimelineMinimapInteractiveWidth(
  collapsedWidth: number,
  expanded: boolean
): number | string {
  return expanded ? TIMELINE_MINIMAP_EXPANDED_HIT_STRIP_WIDTH : collapsedWidth
}

export interface TimelineMinimapItem {
  readonly id: string
  readonly rowIndex: number
  readonly userText: string | null
  readonly assistantText: string | null
}

function compactMinimapPreview(text: string | null | undefined): string | null {
  const compact = text?.replace(/\s+/g, ' ').trim() ?? ''
  return compact.length > 0 ? compact : null
}

function resolveFinalAssistantTextForTurn(
  rows: ReadonlyArray<MessagesTimelineRow>,
  userRowIndex: number
): string | null {
  let finalAssistantText: string | null = null
  for (let index = userRowIndex + 1; index < rows.length; index += 1) {
    const row = rows[index]
    if (row?.kind !== 'message') continue
    if (row.message.role === 'user') break
    if (row.message.role === 'assistant') finalAssistantText = row.message.text ?? null
  }
  return finalAssistantText
}

export function deriveTimelineMinimapItems(
  rows: ReadonlyArray<MessagesTimelineRow>
): TimelineMinimapItem[] {
  const items: TimelineMinimapItem[] = []
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]
    if (row?.kind !== 'message' || row.message.role !== 'user') continue
    items.push({
      id: row.id,
      rowIndex: index,
      userText: compactMinimapPreview(row.message.text),
      assistantText: compactMinimapPreview(resolveFinalAssistantTextForTurn(rows, index))
    })
  }
  return items
}

import { useEffect, useMemo, useReducer, useRef, useState } from 'react'
import type { LegendListRef } from '@legendapp/list/react'
import type {
  AgentIntegrations,
  AgentModelOption,
  ChatEvent,
  CodexThreadItem,
  ScheduledTask,
  TranscriptItem
} from '@shared/types'
import { initChatState, reduceChat, type ChatInput, type ChatState } from './timelineReducer'
import { deriveTimelineEntries } from './t3/timeline'
import { ChatTimeline } from './ChatTimeline'
import { ComposerActionTray } from './ComposerActionTray'
import { ChatComposer, type PermMode } from './ChatComposer'
import type { AcCommand } from './useComposerAutocomplete'
import {
  type Attachment,
  attachmentKey,
  pathToAttachment,
  parseGitHubRef,
  foldAttachments
} from './attachments'
import { pickBus } from '../lib/pickBus'
import { injectBus } from '../lib/injectBus'
import { startDragResize } from '../lib/dragResize'
import { ChatPermissionPrompt } from './ChatPermissionPrompt'
import { IssuePicker } from '../panes/IssuePicker'
import { CodexReviewChip } from './CodexReviewChip'
import { CodexControlCenter } from './CodexControlCenter'
import { CodexPinnedSummary } from './CodexPinnedSummary'
import { CodexWriterHandoff } from './CodexWriterHandoff'
import { McpStatus } from './McpStatus'
import { openSessions } from '../lib/openSessions'
import { workspaceBus } from '../lib/workspaceBus'
import { queuedMessages, useQueuedMessages, type QueuedMessage } from '../lib/queuedMessages'
import { touchedRepos as touchedReposStore } from '../lib/touchedRepos'
import { settingsStore, useSettings } from '../lib/settingsStore'
import { setSessionState } from '../lib/agentStates'
import type { ChatPermissionDecision } from '@shared/types'
import { AgentLogo } from '../app/BrandLogos'
import { jsonEqual } from '../lib/equality'
import { summaryBus } from '../lib/summaryBus'
import { focusChat } from '../lib/terminalFocus'
import { artifactBus } from '../lib/artifactBus'
import { fileBus } from '../lib/fileBus'
import { artifactFromCodexMcpItem } from './codexArtifact'
import { sourceBus } from '../lib/sourceBus'
import { subagentBus } from '../lib/subagentBus'
import {
  initialSummaryPresentation,
  summaryMeasurementTarget,
  summaryIsVisible,
  summaryPresentationReducer
} from './summaryPresentation'

// The chat renderer for a real agent session (bound to its sessionId). Loads the
// session's prior conversation from its transcript so toggling terminal→chat
// shows the full history, then continues it with headless `--resume` turns. This
// is the alternate to TerminalPane the per-session view toggle switches to.
function stringifyNative(value: unknown): string {
  if (typeof value === 'string') return value
  if (value == null) return ''
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

function nativeItemToInputs(item: CodexThreadItem): ChatInput[] {
  const raw = item as Record<string, unknown>
  if (item.type === 'userMessage') {
    const content = Array.isArray(raw.content) ? (raw.content as Record<string, unknown>[]) : []
    const text = content
      .map((part) => {
        if (part.type === 'text') return String(part.text ?? '')
        if (part.type === 'image' || part.type === 'localImage')
          return `[Image: ${String(part.path ?? part.url ?? '')}]`
        if (part.type === 'audio' || part.type === 'localAudio')
          return `[Audio: ${String(part.path ?? part.url ?? '')}]`
        if (part.type === 'skill') return `$${String(part.name ?? '')}`
        if (part.type === 'mention') return `@${String(part.name ?? '')}`
        return stringifyNative(part)
      })
      .join('')
    return text ? [{ type: 'user', text }] : []
  }
  if (item.type === 'agentMessage') {
    const text = String(raw.text ?? '')
    const result: ChatInput[] = text
      ? [
          {
            type: 'event',
            event: {
              kind: 'assistant_text',
              text,
              providerTurnId: typeof raw.turnId === 'string' ? raw.turnId : undefined
            }
          }
        ]
      : []
    if (raw.memoryCitation)
      result.push({
        type: 'event',
        event: {
          kind: 'notice',
          level: 'info',
          text: `Memory citation · ${stringifyNative(raw.memoryCitation)}`
        }
      })
    if (raw.delivery && stringifyNative(raw.delivery).toLowerCase().includes('fail'))
      result.push({
        type: 'event',
        event: {
          kind: 'notice',
          level: 'warning',
          text: `Message delivery · ${stringifyNative(raw.delivery)}`
        }
      })
    return result
  }
  if (item.type === 'imageView' || item.type === 'imageGeneration') {
    const uri = String(raw.savedPath ?? raw.path ?? raw.result ?? '')
    if (uri) {
      const events: ChatInput[] = []
      if (item.type === 'imageView') {
        events.push(
          {
            type: 'event',
            event: {
              kind: 'tool_use',
              id: item.id,
              name: 'Viewing image',
              input: { ...raw, path: uri, summary: uri }
            }
          },
          {
            type: 'event',
            event: {
              kind: 'tool_result',
              toolUseId: item.id,
              content: 'completed',
              isError: false
            }
          }
        )
      }
      events.push({
        type: 'event',
        event: {
          kind: 'artifact',
          artifact: {
            id: item.id,
            title: item.type === 'imageView' ? 'Viewed image' : 'Generated image',
            uri,
            kind: 'image',
            description: typeof raw.revisedPrompt === 'string' ? raw.revisedPrompt : undefined
          }
        }
      })
      return events
    }
  }
  if (item.type === 'reasoning') {
    const summary = Array.isArray(raw.summary) ? raw.summary.map(String) : []
    const content = Array.isArray(raw.content) ? raw.content.map(String) : []
    const text = [...summary, ...content].filter(Boolean).join('\n\n')
    return text ? [{ type: 'event', event: { kind: 'thinking', text } }] : []
  }
  if (item.type === 'webSearch') {
    const action =
      raw.action && typeof raw.action === 'object' ? (raw.action as Record<string, unknown>) : {}
    const actionType = String(action.type ?? '')
      .replaceAll('_', '')
      .toLowerCase()
    const queries = Array.isArray(action.queries) ? action.queries.map(String) : []
    const summary = String(
      action.query ?? queries[0] ?? action.pattern ?? action.url ?? raw.query ?? 'Web search'
    )
    const name =
      actionType === 'openpage'
        ? 'Opening page'
        : actionType === 'findinpage'
          ? 'Finding on page'
          : 'Searching web'
    const results = Array.isArray(raw.results) ? raw.results : []
    return [
      {
        type: 'event',
        event: {
          kind: 'tool_use',
          id: item.id,
          name,
          input: {
            ...raw,
            ...action,
            type: 'webSearch',
            actionType,
            queries,
            summary,
            details: results.length ? results : undefined
          }
        }
      },
      {
        type: 'event',
        event: {
          kind: 'tool_result',
          toolUseId: item.id,
          content: stringifyNative(results.length ? results : (raw.status ?? 'completed')),
          isError: raw.status === 'failed'
        }
      }
    ]
  }
  if (item.type === 'mcpToolCall') {
    const server = String(raw.server ?? 'MCP')
    const tool = String(raw.tool ?? 'tool')
    const args = (raw.arguments ?? {}) as Record<string, unknown>
    const target = args.url ?? args.query ?? args.path ?? args.ref
    const inputs: ChatInput[] = [
      {
        type: 'event',
        event: {
          kind: 'tool_use',
          id: item.id,
          name: `${server} · ${tool}`,
          input: {
            ...raw,
            provider: server,
            summary: target == null ? tool.replaceAll('_', ' ') : String(target),
            details: args
          }
        }
      },
      {
        type: 'event',
        event: {
          kind: 'tool_result',
          toolUseId: item.id,
          content: stringifyNative(raw.result ?? raw.error ?? raw.status ?? 'completed'),
          isError: raw.status === 'failed'
        }
      }
    ]
    const artifact = artifactFromCodexMcpItem(item)
    if (artifact) {
      inputs.push({
        type: 'event',
        event: {
          kind: 'artifact',
          artifact
        }
      })
    }
    return inputs
  }
  const labels: Record<string, string> = {
    plan: 'Planning',
    commandExecution: 'Running command',
    fileChange: 'Editing files',
    mcpToolCall: 'MCP tool',
    dynamicToolCall: 'Dynamic tool',
    collabAgentToolCall: 'Agent',
    subAgentActivity: 'Agent',
    webSearch: 'WebSearch',
    imageView: 'Viewing image',
    imageGeneration: 'Generating image',
    sleep: 'Waiting',
    enteredReviewMode: 'Entering review',
    exitedReviewMode: 'Finishing review',
    contextCompaction: 'Compacting context',
    hookPrompt: 'Hook prompt'
  }
  const name = labels[item.type] ?? item.type.replace(/([a-z])([A-Z])/g, '$1 $2')
  const command = typeof raw.command === 'string' ? raw.command : undefined
  const changes = Array.isArray(raw.changes) ? (raw.changes as Record<string, unknown>[]) : []
  const paths = changes.map((change) => String(change.path ?? '')).filter(Boolean)
  const receiverIds = Array.isArray(raw.receiverThreadIds) ? raw.receiverThreadIds.map(String) : []
  const summary =
    raw.text ??
    raw.prompt ??
    command ??
    (paths.join(', ') || undefined) ??
    raw.agentPath ??
    (receiverIds.join(', ') || undefined) ??
    raw.status
  const input = {
    ...raw,
    summary: summary == null ? undefined : String(summary),
    path: paths[0],
    details: raw
  }
  const result =
    raw.aggregatedOutput ??
    raw.result ??
    raw.error ??
    raw.contentItems ??
    raw.status ??
    (item.type === 'reasoning' ? undefined : 'completed')
  return [
    { type: 'event', event: { kind: 'tool_use', id: item.id, name, input } },
    {
      type: 'event',
      event: {
        kind: 'tool_result',
        toolUseId: item.id,
        content: stringifyNative(result),
        isError: raw.status === 'failed' || raw.status === 'declined'
      }
    }
  ]
}

function itemToInputs(item: TranscriptItem): ChatInput[] {
  switch (item.role) {
    case 'user':
      return [{ type: 'user', text: item.text }]
    case 'assistant':
      return [{ type: 'event', event: { kind: 'assistant_text', text: item.text } }]
    case 'artifact':
      return [{ type: 'event', event: { kind: 'artifact', artifact: item.artifact } }]
    case 'tool_use':
      return [
        {
          type: 'event',
          event: { kind: 'tool_use', id: item.id, name: item.name, input: item.input }
        }
      ]
    case 'tool_result':
      return [
        {
          type: 'event',
          event: {
            kind: 'tool_result',
            toolUseId: item.toolUseId,
            content: item.content,
            isError: item.isError
          }
        }
      ]
    case 'codex_item':
      return nativeItemToInputs(item.item)
    case 'error':
      return [{ type: 'event', event: { kind: 'error', message: item.text } }]
    case 'api_retry':
      return [
        {
          type: 'event',
          event: {
            kind: 'api_retry',
            attempt: item.attempt,
            maxRetries: item.maxRetries,
            delayMs: item.delayMs,
            status: item.status,
            error: item.error
          }
        }
      ]
  }
}

// Client-handled slash commands for the composer "/" menu. Only ones we can
// honestly deliver here — a true "new session" needs session-list plumbing.
const CLIENT_COMMANDS: AcCommand[] = [
  { name: 'compact', desc: 'Summarize to free up context', client: true },
  { name: 'clear', desc: 'Clear the conversation', client: true },
  { name: 'mcp', desc: 'Show MCP server status', client: true }
]

// Commands the SDK resolves — skills and repo commands from ~/.claude. No `client` flag,
// so picking one inserts "/name " into the composer and it goes out as text; the SDK
// matches it against the skills it loaded (settingSources includes 'user').
//
// These WORKED before this list existed — typing the name sent fine — they were just
// invisible, because the "/" menu was a three-item client-only whitelist. The SDK
// advertises ~48, but many are interactive TUI commands (login, model, config, vim) that
// cannot run in a chat turn, so this stays a curated list rather than a dump.
const SDK_COMMANDS: AcCommand[] = [
  { name: 'ship', desc: 'Build, review, commit, push, open the PR' },
  { name: 'code-review', desc: 'Review the current changes' }
]

// Per-panel minimums: the permission dock's floor has to leave the plan body room
// once the head and the action row have taken theirs, or approving a plan means
// reading it through a slot.
const MIN_DRAWER_H = 180
const MIN_PERM_H = 220
// The clamp is against the window and the pane doesn't clip, so a height dragged
// tall in a big window would otherwise survive into a small one and push the
// composer off the bottom. Reserve its height in both the drag and the CSS.
const COMPOSER_RESERVE = 150
const panelMaxH = (): number => Math.round(window.innerHeight * 0.85) - COMPOSER_RESERVE
const PANEL_MAX_CSS = `calc(85vh - ${COMPOSER_RESERVE}px)`

function readSavedH(key: string): number | null {
  const saved = Number(localStorage.getItem(key))
  return saved > 0 ? saved : null
}

/** Drag a panel's TOP edge to resize it, following AppShell's side-panel resize:
 *  window listeners, body cursor + userSelect, clamped. Both panels here sit above
 *  the composer with their bottom edge pinned, so only the top edge moves and
 *  dragging up grows them.
 *
 *  `prop` matters: a `height` panel's rendered box IS the value being dragged, but a
 *  `max-height` panel is content-sized, so its box is whatever the cards happen to
 *  need — seeding from it would start a drag at ~140px on a short prompt and make
 *  growing the CAP produce no visible change at all. Read the property instead. */
function edgeResize(
  ref: React.RefObject<HTMLDivElement>,
  set: (h: number) => void,
  opts: { current: number | null; prop: 'height' | 'maxHeight'; min: number }
): (e: React.MouseEvent) => void {
  return (e) => {
    const el = ref.current
    if (!el) return
    // Prefer the value we already hold; else resolve the stylesheet's (getComputedStyle
    // turns `min(340px, 40vh)` into px). `none` parses to NaN — fall back to the box.
    const computed = parseFloat(getComputedStyle(el)[opts.prop])
    const startH =
      opts.current ?? (Number.isFinite(computed) ? computed : el.getBoundingClientRect().height)
    startDragResize(e, {
      axis: 'y',
      // Bottom edge is pinned: dragging UP has to make the panel taller.
      dir: -1,
      from: startH,
      min: opts.min,
      max: panelMaxH,
      onChange: set
    })
  }
}

export function ChatPane({
  sessionId,
  cwd,
  providerId = 'claude',
  initialDraft = ''
}: {
  sessionId: string
  cwd: string
  providerId?: 'claude' | 'codex'
  initialDraft?: string
}) {
  const chatId = useRef<string>(`pane-${sessionId}`).current
  // Whether this session exists on disk yet. A brand-new session's first turn must
  // CREATE its id (SDK sessionId), not resume it; once it has history or a turn has
  // started, later turns resume normally.
  const establishedRef = useRef(false)
  // Transcript loading is asynchronous. If a live turn starts before it returns,
  // never replace those live rows with an older snapshot from thread/read.
  const liveSinceHydrationRef = useRef(false)
  const listRef = useRef<LegendListRef | null>(null)
  const [state, setState] = useState<ChatState>(() => ({ ...initChatState(), sessionId }))
  // `sessionId` is the durable WUPHFtree workspace key. A freshly-created Codex chat can
  // receive a different native App Server thread id on its first session event.
  // Every native capability must address that live id, or controls such as realtime
  // interactive capabilities fail with "thread not found" after the re-key.
  const nativeThreadId = state.sessionId || sessionId
  const [draft, setDraft] = useState(initialDraft)
  const [busy, setBusy] = useState(false)
  const [dismissedWriterConflict, setDismissedWriterConflict] = useState<string | null>(null)
  const [retryingWriter, setRetryingWriter] = useState(false)
  // Queued follow-ups ("pills") live in a module store keyed by sessionId, not in
  // pane-local state: switching tabs unmounts this pane, and a useState queue would
  // reset on return. The setState-style setter keeps the enqueue/drain/edit/promote
  // call sites below unchanged.
  const queued = useQueuedMessages(sessionId)
  const queuedRef = useRef(queued)
  const activeQueuedIdRef = useRef<string | null>(null)
  queuedRef.current = queued
  const setQueued = (next: QueuedMessage[] | ((q: QueuedMessage[]) => QueuedMessage[])): void =>
    queuedMessages.update(sessionId, (q) => {
      const value = typeof next === 'function' ? next(q) : next
      queuedRef.current = value
      return value
    })
  useEffect(() => {
    if (providerId !== 'codex') return
    let cancelled = false
    void window.api.chat
      .queueList(sessionId)
      .then((items) => {
        if (!cancelled)
          queuedMessages.set(
            sessionId,
            items
              .filter((item) => item.id !== activeQueuedIdRef.current)
              .map((item) => ({ id: item.id, text: item.text, attachments: [] }))
          )
      })
      .catch(() => {
        /* A brand-new thread has no native queue yet. */
      })
    return () => {
      cancelled = true
    }
  }, [providerId, sessionId])
  // The pull-up drawer beside the composer: the Issues picker.
  //
  // Git used to share this slot, and it was the wrong home for it — a drawer this short
  // with three sub-tabs inside meant your files, your checks and your review comments
  // were never visible at once. Git is a pane view now (see PaneGrid), so the composer's
  // git button is gone and the Git tab owns the surface.
  const [showMcp, setShowMcp] = useState(false)
  const [reviewOpen, setReviewOpen] = useState(false)
  const [codexCenterOpen, setCodexCenterOpen] = useState(false)
  const [summaryPresentation, dispatchSummary] = useReducer(
    summaryPresentationReducer,
    initialSummaryPresentation
  )
  const summaryOpen = summaryIsVisible(summaryPresentation)
  const chatRootRef = useRef<HTMLDivElement | null>(null)
  useEffect(
    () => summaryBus.subscribe((id) => id === sessionId && dispatchSummary({ type: 'toggle' })),
    [sessionId]
  )
  useEffect(() => {
    if (providerId !== 'codex') return
    const root = chatRootRef.current
    if (!root) return
    const target = summaryMeasurementTarget(root)
    const measure = (width: number): void => dispatchSummary({ type: 'resize', width })
    measure(target.getBoundingClientRect().width)
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => measure(target.getBoundingClientRect().width))
    observer.observe(target)
    return () => observer.disconnect()
  }, [providerId])
  const closeSummary = (): void => dispatchSummary({ type: 'close' })
  const [integrations, setIntegrations] = useState<AgentIntegrations>({
    mcpServers: [],
    skills: [],
    apps: []
  })
  const [sessionPlan, setSessionPlan] = useState('')
  const [scheduledTasks, setScheduledTasks] = useState<ScheduledTask[]>([])
  useEffect(() => {
    const load = (): void => {
      void window.api.scheduled.list().then((tasks) => {
        const next = tasks.filter((task) => task.targetSessionId === sessionId)
        setScheduledTasks((current) => (jsonEqual(current, next) ? current : next))
      })
    }
    load()
    const timer = window.setInterval(load, 10_000)
    return () => window.clearInterval(timer)
  }, [sessionId])
  useEffect(() => {
    let active = true
    const load = (): void => {
      void window.api.claude
        .sessionPlan(sessionId, providerId)
        .then((plan) => active && setSessionPlan(plan.trim()))
        .catch(() => {})
    }
    load()
    const timer = setInterval(load, 5000)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [providerId, sessionId])
  const refreshIntegrations = (): void => {
    if (providerId !== 'codex') return
    void window.api.chat
      .integrations(cwd, stateRef.current?.sessionId ?? sessionId)
      .then(setIntegrations)
      .catch(() => {})
  }
  const [drawer, setDrawer] = useState<'issues' | null>(null)
  const [drawerClosing, setDrawerClosing] = useState(false)
  // Play the slide-down before unmounting so closing animates (not just opening).
  // The timer is held in a ref and cancelled on reopen/switch/unmount, so a
  // stale timer can't close a drawer the user just reopened (or setState after unmount).
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const clearCloseTimer = (): void => {
    if (closeTimer.current) {
      clearTimeout(closeTimer.current)
      closeTimer.current = null
    }
  }
  const closeDrawer = (): void => {
    setDrawerClosing(true)
    clearCloseTimer()
    closeTimer.current = setTimeout(() => {
      setDrawer(null)
      setDrawerClosing(false)
      closeTimer.current = null
    }, 260)
  }
  const toggleDrawer = (which: 'issues'): void => {
    if (drawer === which && !drawerClosing) closeDrawer()
    else {
      clearCloseTimer()
      setDrawerClosing(false)
      setDrawer(which)
    }
  }

  // Heights for the two stacked panels above the composer, dragged from their top
  // edge and persisted. Null means "never resized" — the stylesheet's
  // viewport-relative default then still applies, so a fresh install and a small
  // screen both keep the tuned values.
  //
  // One height for BOTH drawers on purpose: they occupy the same slot, and a panel
  // that changed size when you flipped Git <-> Issues is the jump the fixed height
  // was introduced to avoid. The permission dock is sized separately — it's a
  // different panel in a different slot, and a tall plan is not a reason to have
  // dragged the Git drawer.
  const drawerRef = useRef<HTMLDivElement>(null)
  const permRef = useRef<HTMLDivElement>(null)
  const [drawerH, setDrawerH] = useState<number | null>(() => readSavedH('harness:chatDrawerH'))
  const [permH, setPermH] = useState<number | null>(() => readSavedH('harness:permDockH'))
  useEffect(() => {
    if (drawerH) localStorage.setItem('harness:chatDrawerH', String(drawerH))
  }, [drawerH])
  useEffect(() => {
    if (permH) localStorage.setItem('harness:permDockH', String(permH))
  }, [permH])
  const startDrawerResize = edgeResize(drawerRef, setDrawerH, {
    current: drawerH,
    prop: 'height',
    min: MIN_DRAWER_H
  })
  const startPermResize = edgeResize(permRef, setPermH, {
    current: permH,
    prop: 'maxHeight',
    min: MIN_PERM_H
  })
  useEffect(() => () => clearCloseTimer(), [])
  const [attachments, setAttachments] = useState<Attachment[]>([])

  // An element picked in this session's Browser preview appends a reference to the
  // composer — with its React source file:line so the agent can jump straight to it.
  useEffect(
    () =>
      pickBus.subscribe(sessionId, (p) => {
        const loc = p.react ? ` (${p.react.fileName}:${p.react.line})` : ''
        const ref = `\n\nRe: this element in the preview${loc}:\n<element${
          p.react ? ` file="${p.react.fileName}:${p.react.line}"` : ''
        }${p.react?.component ? ` component="${p.react.component}"` : ''} selector="${
          p.selector
        }">${p.text}</element>\n`
        setDraft((d) => d + ref)
      }),
    [sessionId]
  )

  // Text staged from another pane on this same session — the Git pane's review
  // actions ("Fix & reply", "Address all N"). Same routing as pickBus: the Git view
  // is no longer a child of this component, so it can't be handed an onInject prop.
  useEffect(
    () =>
      injectBus.subscribe(sessionId, (text) =>
        setDraft((d) => (d.trim() ? `${d.trim()}\n\n${text}` : text))
      ),
    [sessionId]
  )
  const [dragOver, setDragOver] = useState(false)
  const [workingSince, setWorkingSince] = useState(0)
  // Model persists as a global default (settings.chatModel) so a new session keeps
  // the last pick instead of resetting to the account default.
  const settings = useSettings()
  const [model, setModel] = useState(() =>
    providerId === 'codex'
      ? (settingsStore.get()?.codexChatModel ?? '')
      : (settingsStore.get()?.chatModel ?? '')
  )
  const [models, setModels] = useState<AgentModelOption[]>([])
  const [modelRefresh, setModelRefresh] = useState(0)
  useEffect(() => {
    let active = true
    let retry: ReturnType<typeof setTimeout> | null = null
    const load = (attempt: number): void => {
      void window.api.chat
        .models(providerId)
        .then((items) => active && setModels(items))
        .catch(() => {
          if (!active) return
          if (attempt < 3) retry = setTimeout(() => load(attempt + 1), 500 * attempt)
          else setModels([])
        })
    }
    load(1)
    return () => {
      active = false
      if (retry) clearTimeout(retry)
    }
  }, [providerId, modelRefresh])
  const modelSeeded = useRef(false)
  useEffect(() => {
    if (!modelSeeded.current && settings) {
      modelSeeded.current = true
      const saved = providerId === 'codex' ? settings.codexChatModel : settings.chatModel
      if (saved) setModel(saved)
    }
  }, [settings, providerId])
  const onModel = (v: string): void => {
    setModel(v)
    void settingsStore.update(providerId === 'codex' ? { codexChatModel: v } : { chatModel: v })
    // Apply live to a running streaming session (no-op if none exists yet — the
    // next turn's query is created with this model regardless).
    window.api.chat.setModel(chatId, v)
  }
  // Auto by default: the agent runs tools autonomously (a classifier approves/
  // denies) yet a genuine AskUserQuestion still surfaces as a card to answer.
  const [perm, setPerm] = useState<PermMode>(() => {
    const saved = settingsStore.get()
    const stored =
      saved?.chatSessionModes?.[sessionId] ||
      (providerId === 'codex'
        ? saved?.codexPermissionMode || 'default'
        : saved?.chatPermissionMode || 'auto')
    return (providerId === 'codex' && stored === 'plan' ? 'default' : stored) as PermMode
  })
  const [planMode, setPlanMode] = useState(() => {
    const saved = settingsStore.get()
    return (
      providerId === 'codex' &&
      (saved?.chatSessionPlanModes?.[sessionId] === true ||
        saved?.chatSessionModes?.[sessionId] === 'plan')
    )
  })
  const permissionSeeded = useRef(false)
  useEffect(() => {
    if (!permissionSeeded.current && settings) {
      permissionSeeded.current = true
      const stored =
        settings.chatSessionModes?.[sessionId] ||
        (providerId === 'codex'
          ? settings.codexPermissionMode || 'default'
          : settings.chatPermissionMode || 'auto')
      setPerm((providerId === 'codex' && stored === 'plan' ? 'default' : stored) as PermMode)
      if (providerId === 'codex')
        setPlanMode(settings.chatSessionPlanModes?.[sessionId] === true || stored === 'plan')
    }
  }, [settings, providerId, sessionId])
  const onPerm = (v: PermMode): void => {
    setPerm(v)
    const sessionModes = settingsStore.get()?.chatSessionModes ?? {}
    void settingsStore.update(
      providerId === 'codex'
        ? { codexPermissionMode: v, chatSessionModes: { ...sessionModes, [sessionId]: v } }
        : { chatPermissionMode: v, chatSessionModes: { ...sessionModes, [sessionId]: v } }
    )
    // Live-switch the running session's permission mode; harmless if none is live.
    window.api.chat.setPermissionMode(chatId, v)
  }
  const onPlan = (value: boolean): void => {
    setPlanMode(value)
    const current = settingsStore.get()?.chatSessionPlanModes ?? {}
    void settingsStore.update({ chatSessionPlanModes: { ...current, [sessionId]: value } })
  }
  // Reasoning effort, persisted as a global default like the model. The SDK has no
  // runtime effort setter, so it's applied when the session's query is created (it
  // takes effect for a new session / the next message that starts one).
  // Unset resolves to HIGH rather than the model's default. Nothing asked the model to
  // reason before: reasoningOptions('') passes no `thinking` option at all, so a fresh
  // install produced no reasoning and the chat looked like it was doing less than the
  // TUI. `||` not `??` on purpose — '' is the unset value; 'off' is truthy and survives,
  // so an explicit "thinking off" is still honoured.
  const [effort, setEffort] = useState(() =>
    providerId === 'codex'
      ? (settingsStore.get()?.codexChatEffort ?? '')
      : settingsStore.get()?.chatEffort || 'high'
  )
  const effortSeeded = useRef(false)
  useEffect(() => {
    if (!effortSeeded.current && settings) {
      effortSeeded.current = true
      const saved = providerId === 'codex' ? settings.codexChatEffort : settings.chatEffort
      if (saved) setEffort(saved)
    }
  }, [settings, providerId])
  const onEffort = (v: string): void => {
    setEffort(v)
    void settingsStore.update(providerId === 'codex' ? { codexChatEffort: v } : { chatEffort: v })
  }
  const [serviceTier, setServiceTier] = useState(() =>
    providerId === 'codex' ? (settingsStore.get()?.codexServiceTier ?? '') : ''
  )
  const onServiceTier = (v: string): void => {
    setServiceTier(v)
    if (providerId === 'codex') void settingsStore.update({ codexServiceTier: v })
  }
  useEffect(() => {
    if (providerId !== 'codex' || !models.length) return
    if (model && !models.some((item) => item.value === model)) {
      setModel('')
      void settingsStore.update({ codexChatModel: '' })
      return
    }
    const selected =
      models.find((item) => item.value === model) ?? models.find((item) => item.isDefault)
    if (effort && selected?.efforts.length && !selected.efforts.includes(effort)) {
      setEffort('')
      void settingsStore.update({ codexChatEffort: '' })
    }
    if (
      serviceTier &&
      selected?.serviceTiers.length &&
      !selected.serviceTiers.some((tier) => tier.value === serviceTier)
    ) {
      setServiceTier('')
      void settingsStore.update({ codexServiceTier: '' })
    }
  }, [providerId, models, model, effort, serviceTier])
  const stateRef = useRef(state)
  stateRef.current = state
  useEffect(() => {
    if (providerId !== 'codex') return
    let active = true
    void window.api.chat
      .integrations(cwd, stateRef.current.sessionId ?? sessionId)
      .then((next) => active && setIntegrations(next))
      .catch(() => {})
    return () => {
      active = false
    }
  }, [providerId, cwd, sessionId])
  const ctrlRef = useRef({ model, perm, effort, serviceTier, plan: planMode })
  ctrlRef.current = { model, perm, effort, serviceTier, plan: planMode }

  const apply = (input: ChatInput): void =>
    setState((s) => reduceChat(s, input, new Date().toISOString()))

  // Provider deltas can arrive far faster than the display refreshes. Applying every
  // fragment rebuilds the timeline and re-parses Markdown while the user is trying to
  // scroll. Preserve ordering, but fold consecutive prose/thinking fragments into a
  // single renderer update at roughly 30fps.
  const pendingStream = useRef<Extract<ChatEvent, { kind: 'assistant_text' | 'thinking' }> | null>(
    null
  )
  const pendingStreamTimer = useRef<number | null>(null)
  const flushPendingStream = (): void => {
    if (pendingStreamTimer.current !== null) window.clearTimeout(pendingStreamTimer.current)
    pendingStreamTimer.current = null
    const event = pendingStream.current
    pendingStream.current = null
    if (event) apply({ type: 'event', event })
  }
  const queueStream = (
    event: Extract<ChatEvent, { kind: 'assistant_text' | 'thinking' }>
  ): void => {
    if (pendingStream.current?.kind === event.kind) pendingStream.current.text += event.text
    else {
      flushPendingStream()
      pendingStream.current = { ...event }
    }
    if (pendingStreamTimer.current === null)
      pendingStreamTimer.current = window.setTimeout(flushPendingStream, 32)
  }

  const showUserTurn = (text: string, atts: Attachment[] = []): void => {
    liveSinceHydrationRef.current = true
    const displayPaths = atts
      .filter((a) => a.kind === 'file' || a.kind === 'image')
      .map((a) => (a as Extract<Attachment, { kind: 'file' | 'image' }>).path)
    apply({ type: 'user', text, attachments: displayPaths })
    setBusy(true)
    setWorkingSince(Date.now())
    void listRef.current?.scrollToEnd?.({ animated: false })
  }

  // Kick off a turn: show the user message (with any attachments rendered inline),
  // mark busy, spawn the headless turn. The sent text folds in attachment paths so
  // the agent reads them, while the displayed bubble keeps the clean typed text.
  const startTurn = (text: string, atts: Attachment[] = []): void => {
    showUserTurn(text, atts)
    // Drains into the prompt, never into the bubble: the rows are already on screen,
    // and repeating a page of shell output inside the user's own message would bury
    // what they actually typed.
    const bash = pendingBash.current
    pendingBash.current = []
    // Codex receives images as native localImage inputs. Keep file/PR references
    // folded for providers that do not yet expose those typed attachment kinds.
    const promptAttachments =
      providerId === 'codex' ? atts.filter((attachment) => attachment.kind !== 'image') : atts
    const foldedText = foldAttachments(text, promptAttachments)
    const sendText = bash.length ? `${bash.join('\n\n')}\n\n${foldedText}` : foldedText
    const c = ctrlRef.current
    // The turnId this send creates (mirrors the reducer: turn-<count+1>) — tells
    // the backend to checkpoint this turn and emit its changed-files summary.
    const turnId = `turn-${(stateRef.current.turnCount ?? 0) + 1}`
    window.api.chat.send(chatId, cwd, sendText, stateRef.current.sessionId ?? sessionId, {
      providerId,
      model: c.model || undefined,
      effort: c.effort || undefined,
      serviceTier: c.serviceTier || undefined,
      permissionMode: c.perm === 'default' ? undefined : c.perm,
      planMode: providerId === 'codex' ? c.plan : undefined,
      attachments: providerId === 'codex' ? atts : undefined,
      turnId,
      checkpointKey: sessionId,
      newSession: providerId === 'claude' && !establishedRef.current
    })
  }
  const startTurnRef = useRef(startTurn)
  startTurnRef.current = startTurn
  const startCodexQueued = (item: QueuedMessage): Promise<void> => {
    activeQueuedIdRef.current = item.id ?? null
    return window.api.chat
      .queueStart(chatId, sessionId, item.id)
      .then(() => showUserTurn(item.text, item.attachments))
      .catch((error) => {
        activeQueuedIdRef.current = null
        throw error
      })
  }

  // Run a context command (/compact, /clear) as a turn with no user bubble.
  const runCommand = (cmd: string): void => {
    if (busy) return
    setBusy(true)
    const c = ctrlRef.current
    window.api.chat.send(chatId, cwd, cmd, stateRef.current.sessionId ?? sessionId, {
      providerId,
      model: c.model || undefined,
      effort: c.effort || undefined,
      serviceTier: c.serviceTier || undefined,
      permissionMode: c.perm === 'default' ? undefined : c.perm,
      planMode: providerId === 'codex' ? c.plan : undefined,
      newSession: providerId === 'claude' && !establishedRef.current
    })
  }
  const compact = (): void => {
    if (providerId === 'claude') {
      runCommand('/compact')
      return
    }
    if (busy) return
    setBusy(true)
    void window.api.chat
      .compact(chatId, 'codex', sessionId)
      .catch((error: Error) =>
        apply({ type: 'event', event: { kind: 'error', message: error.message } })
      )
      .finally(() => setBusy(false))
  }
  const clear = (): void => {
    if (busy) return
    if (providerId === 'codex') {
      const c = ctrlRef.current
      setBusy(true)
      void window.api.chat
        .clear(chatId, cwd, {
          providerId: 'codex',
          model: c.model || undefined,
          effort: c.effort || undefined,
          serviceTier: c.serviceTier || undefined,
          permissionMode: c.perm === 'default' ? undefined : c.perm
        })
        .then(async (nextSessionId) => {
          await window.api.session.rekey(sessionId, nextSessionId)
          const current = settingsStore.get()
          if (current?.sessionTitles[sessionId]) {
            const sessionTitles = { ...current.sessionTitles }
            sessionTitles[nextSessionId] = sessionTitles[sessionId]
            delete sessionTitles[sessionId]
            void settingsStore.update({ sessionTitles })
          }
          workspaceBus.act()?.rekey(sessionId, nextSessionId)
        })
        .catch((error: Error) =>
          apply({ type: 'event', event: { kind: 'error', message: error.message } })
        )
        .finally(() => setBusy(false))
      return
    }
    // Wipe the visible thread + meter now; /clear resets the session's context.
    setState((s) => ({ ...initChatState(), sessionId: s.sessionId }))
    runCommand('/clear')
  }

  // The "/" menu shows only the client commands we've wired end-to-end. The SDK
  // advertises ~50 more (custom + built-in), but many built-ins are interactive
  // TUI commands that can't run in a chat turn — rather than dump the raw list, we
  // curate/expose working ones in a later task. compact/clear no-op while a turn
  // runs (hidden so they don't silently swallow input); /mcp is a safe toggle.
  // Mid-turn, compact/clear are hidden because they silently no-op — but the SDK
  // commands are just text, so they queue as a follow-up like any other message.
  const commands = useMemo<AcCommand[]>(
    () =>
      providerId === 'codex'
        ? [
            { name: 'mcp', desc: 'Show Codex MCP servers', client: true },
            { name: 'skills', desc: 'Show available Codex skills', client: true },
            { name: 'apps', desc: 'Show installed Codex apps', client: true },
            { name: 'review', desc: 'Review code changes', client: true },
            { name: 'codex', desc: 'Open Codex controls', client: true },
            { name: 'goal', desc: 'Set or inspect this thread goal', client: true },
            { name: 'find', desc: 'Search this thread', client: true },
            ...integrations.skills
              .filter((skill) => skill.enabled)
              .map((skill) => ({
                name: skill.name,
                desc: skill.description,
                insert: `$${skill.name} `
              }))
          ]
        : busy
          ? [...CLIENT_COMMANDS.filter((c) => c.name === 'mcp'), ...SDK_COMMANDS]
          : [...CLIENT_COMMANDS, ...SDK_COMMANDS],
    [busy, providerId, integrations.skills]
  )
  const runClientCommand = (name: string): void => {
    if (name === 'compact') compact()
    else if (name === 'clear') clear()
    else if (name === 'mcp' || name === 'skills' || name === 'apps') {
      refreshIntegrations()
      setShowMcp((v) => !v)
    } else if (name.startsWith('connect-app:')) {
      refreshIntegrations()
      setShowMcp(true)
    } else if (name === 'review') setReviewOpen(true)
    else if (name === 'codex' || name === 'goal' || name === 'find') setCodexCenterOpen(true)
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (!chatRootRef.current?.contains(document.activeElement)) return
      const mod = event.metaKey || event.ctrlKey
      const key = event.key.toLowerCase()
      if (mod && !event.shiftKey && key === 'f') runClientCommand('find')
      else if (mod && !event.shiftKey && key === '.' && busy) window.api.chat.interrupt(chatId)
      else if (mod && event.shiftKey && key === 'v')
        window.dispatchEvent(new CustomEvent('wuphftree:voice-toggle', { detail: { chatId } }))
      else if (mod && event.shiftKey && key === 'a')
        permRef.current?.querySelector<HTMLElement>('button, input, textarea')?.focus()
      else if (mod && event.shiftKey && key === 'o')
        window.dispatchEvent(
          new CustomEvent('wuphftree:activity-toggle', { detail: { sessionKey: sessionId } })
        )
      else if (mod && event.shiftKey && key === 'n' && providerId === 'codex') {
        const message = [...state.messages].reverse().find((item) => item.role === 'assistant')
        if (message?.providerTurnId)
          void window.api.chat
            .codexRequest('thread/fork', {
              threadId: nativeThreadId,
              lastTurnId: message.providerTurnId
            })
            .then((result) => {
              const fork = result as { thread?: { id?: string } }
              if (!fork.thread?.id) throw new Error('Codex did not return a forked thread')
              workspaceBus.act()?.openCodexFork(fork.thread.id, cwd)
            })
            .catch((error) =>
              apply({
                type: 'event',
                event: {
                  kind: 'error',
                  message: `Could not branch conversation: ${error instanceof Error ? error.message : String(error)}`
                }
              })
            )
      } else return
      event.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, chatId, cwd, nativeThreadId, providerId, state.messages])

  // Stage text in the composer (from the issue picker / a PR's review action).
  const injectToDraft = (text: string): void =>
    setDraft((d) => (d.trim() ? `${d.trim()}\n\n${text}` : text))

  // Answer an approval the agent is blocked on; drop the card and unblock it.
  const respondPermission = (requestId: string, decision: ChatPermissionDecision): void => {
    const req = stateRef.current.pendingPermissions.find((p) => p.requestId === requestId)
    apply({ type: 'resolvePermission', requestId })
    window.api.chat.respondPermission(chatId, requestId, decision)
    window.requestAnimationFrame(() => focusChat(sessionId))
    // Approving a plan switches the session out of plan mode — mirror the mode the
    // user picked in the pill, so follow-up turns keep implementing rather than
    // re-planning AND the pill doesn't claim a mode the session isn't in.
    if (req?.toolName === 'ExitPlanMode' && decision.behavior === 'allow')
      setPerm(decision.mode ?? 'acceptEdits')
    // Record what the user answered as a bubble in the thread.
    if (decision.behavior === 'allow' && decision.answers && req?.questions) {
      const text = req.questions
        .map((qq) => {
          const a = decision.answers?.[qq.question]
          return a ? `${qq.header}: ${a}` : null
        })
        .filter(Boolean)
        .join('\n')
      if (text) apply({ type: 'answer', text })
    }
  }

  // Replay the session's transcript into the timeline once, at mount.
  useEffect(() => {
    let active = true
    let retry: ReturnType<typeof setTimeout> | null = null
    liveSinceHydrationRef.current = false
    const load = (attempt: number): void => {
      void window.api.claude
        .sessionTranscript(sessionId, providerId)
        .then((items) => {
          if (!active) return
          // History on disk → the session already exists; resume, don't re-create.
          if (items.length > 0) establishedRef.current = true
          // Fixed, ordered timestamps so history sorts before any live turn.
          const base = Date.now() - items.length - 1
          setState((s) => {
            // A ChatPane can be reused while its session changes, and React can run
            // this effect more than once in development. Replaying into `s` appended
            // the complete transcript each time. Rebuild a clean snapshot instead.
            // If live input beat the read, preserve it; replacing it would lose the
            // user's just-sent turn.
            if (liveSinceHydrationRef.current) return s
            let next: ChatState = { ...initChatState(), sessionId }
            items.forEach((item, i) => {
              for (const input of itemToInputs(item))
                next = reduceChat(next, input, new Date(base + i).toISOString())
            })
            // A flattened transcript has no explicit turn boundary. Settle its final
            // assistant bubble so history never displays the live streaming caret.
            next = reduceChat(
              next,
              { type: 'event', event: { kind: 'done' } },
              new Date(base + items.length).toISOString()
            )
            return next
          })
        })
        .catch(() => {
          if (active && attempt < 3) retry = setTimeout(() => load(attempt + 1), 500 * attempt)
        })
    }
    load(1)
    return () => {
      active = false
      if (retry) clearTimeout(retry)
    }
  }, [sessionId, providerId])

  // Rehydrate any permission/AskUserQuestion card the agent is blocked on. Unlike
  // transcript history, an unresolved permission_request is in-memory blocking state
  // in the main process — never written to the transcript — so if it fired while this
  // pane was unmounted (a background session), the live onEvent path missed it and
  // replay can't rebuild it. The main process still holds the pending request; pull
  // it on mount and apply it as if the event had just arrived. Deduped by requestId
  // so it can't double-add one the live path already delivered.
  useEffect(() => {
    let active = true
    void window.api.chat.outstandingPermissions(chatId).then((reqs) => {
      if (!active || !reqs.length) return
      setState((s) => {
        let next = s
        for (const event of reqs) {
          if (next.pendingPermissions.some((p) => p.requestId === event.requestId)) continue
          next = reduceChat(next, { type: 'event', event }, new Date().toISOString())
        }
        return next
      })
    })
    return () => {
      active = false
    }
  }, [chatId])

  // Claude can finish the foreground response while a background agent keeps
  // working. That state lives in the main process, so restore it when this pane
  // remounts just like an outstanding permission prompt.
  useEffect(() => {
    let active = true
    void window.api.chat.backgroundTasks(chatId).then((tasks) => {
      if (!active) return
      setState((s) =>
        reduceChat(
          s,
          { type: 'event', event: { kind: 'background_tasks_changed', tasks } },
          new Date().toISOString()
        )
      )
    })
    return () => {
      active = false
    }
  }, [chatId])

  useEffect(() => {
    return window.api.chat.onEvent(({ chatId: id, event }) => {
      if (id !== chatId) return
      if (event.kind !== 'session') liveSinceHydrationRef.current = true
      if (event.kind === 'assistant_text' || event.kind === 'thinking') queueStream(event)
      else {
        // Tool/done/result events must follow all prose that preceded them.
        flushPendingStream()
        apply({ type: 'event', event })
      }
      // The session's init event means it now exists on disk — later turns resume.
      if (event.kind === 'session') {
        establishedRef.current = true
        // Persist the SDK slash commands so the "/" menu survives an app reload.
        if (event.slashCommands?.length)
          void settingsStore.update({ chatSlashCommands: event.slashCommands })
      }
      if (event.kind === 'session_title') {
        const titles = settingsStore.get()?.sessionTitles ?? {}
        if (!titles[sessionId])
          void settingsStore.update({ sessionTitles: { ...titles, [sessionId]: event.title } })
      }
      if (event.kind === 'integrations_changed') refreshIntegrations()
      if (event.kind === 'queue_changed' && providerId === 'codex') {
        void window.api.chat.queueList(sessionId).then((items) => {
          queuedMessages.set(
            sessionId,
            items
              .filter((item) => item.id !== activeQueuedIdRef.current)
              .map((item) => ({ id: item.id, text: item.text, attachments: [] }))
          )
        })
        return
      }
      if (event.kind === 'done') {
        activeQueuedIdRef.current = null
        // Turn settled — drain the next queued follow-up, if any.
        const q = queuedRef.current
        if (q.length) {
          const [next, ...rest] = q
          setQueued(rest)
          if (providerId === 'codex' && next.id) {
            void startCodexQueued(next).catch(() => {
              startTurnRef.current(next.text, next.attachments)
            })
          } else {
            startTurnRef.current(next.text, next.attachments)
          }
        } else {
          setBusy(false)
        }
      }
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatId])

  useEffect(
    () => () => {
      if (pendingStreamTimer.current !== null) window.clearTimeout(pendingStreamTimer.current)
    },
    []
  )

  // Persist this session's context fill + cost so the meter survives an app reload
  // (live values reset to 0 and only repopulate on the next turn otherwise).
  useEffect(() => {
    if (!state.contextWindow) return
    const prev = settingsStore.get()?.chatContext ?? {}
    const cur = prev[sessionId]
    if (
      cur &&
      cur.tokens === state.contextTokens &&
      cur.window === state.contextWindow &&
      cur.cost === state.costUsd
    )
      return
    void settingsStore.update({
      chatContext: {
        ...prev,
        [sessionId]: {
          tokens: state.contextTokens,
          window: state.contextWindow,
          cost: state.costUsd
        }
      }
    })
  }, [sessionId, state.contextTokens, state.contextWindow, state.costUsd])

  // Report the chat's true state to the sidebar + pane/tab indicators (neither can
  // infer it from a pty). Clear the agent state when the pane unmounts.
  const waiting = state.pendingPermissions.length > 0
  const previousPermissionCount = useRef(0)
  useEffect(() => {
    const count = state.pendingPermissions.length
    if (count > previousPermissionCount.current)
      window.requestAnimationFrame(() =>
        permRef.current?.querySelector<HTMLElement>('button, input, textarea')?.focus()
      )
    previousPermissionCount.current = count
  }, [state.pendingPermissions.length])
  // Transcript rows can outlive their tool calls. The SDK's task list is the
  // source of truth for Claude work that continues after the foreground turn.
  const runningTools = busy
    ? state.workEntries.filter(
        (w) => w.toolLifecycleStatus === 'running' && Date.parse(w.createdAt) >= workingSince
      )
    : []
  const runningTool = runningTools.at(-1)
  const runningAgents =
    providerId === 'claude'
      ? state.backgroundTasks.filter((task) => task.taskType === 'local_agent').length
      : runningTools.filter(
          (w) => (w.toolData as { type?: string } | undefined)?.type === 'collabAgentToolCall'
        ).length
  const activeWork = busy || (providerId === 'claude' && state.backgroundTasks.length > 0)
  useEffect(() => {
    openSessions.noteChat(sessionId, { busy: activeWork, waiting })
    setSessionState(sessionId, waiting ? 'blocked' : activeWork ? 'working' : null)
  }, [sessionId, activeWork, waiting])
  // On unmount, only clear the pane's published state — do NOT interrupt the turn.
  // Switching session tabs unmounts the inactive tab's pane, and a background turn
  // must keep running there.
  useEffect(() => () => setSessionState(sessionId, null), [sessionId])

  // Attachments: files/images/PR-issue refs folded into the turn's prompt.
  const addAttachments = (items: Attachment[]): void =>
    setAttachments((a) => {
      const seen = new Set(a.map(attachmentKey))
      const fresh = items.filter((x) => !seen.has(attachmentKey(x)))
      return fresh.length ? [...a, ...fresh] : a
    })
  const addPaths = (paths: string[]): void =>
    addAttachments(paths.filter(Boolean).map(pathToAttachment))
  const pickAttachments = (): void => {
    void window.api.system.pickFiles().then((paths) => paths.length && addPaths(paths))
  }
  const pickImages = (): void => {
    void window.api.system.pickFiles(true).then((paths) => paths.length && addPaths(paths))
  }
  // A pasted/clipboard image → persist to a temp file, attach its path.
  const pasteImage = (dataUrl: string): void => {
    void window.api.system.saveTempImage(dataUrl).then((path) => {
      if (path) addAttachments([{ kind: 'image', path }])
    })
  }
  // A pasted GitHub PR/issue URL → attach as a pill, then fill in the real title.
  const pasteRef = (url: string): void => {
    const ref = parseGitHubRef(url)
    if (!ref) return
    const clean = url.trim()
    const att: Attachment =
      ref.kind === 'pr'
        ? { kind: 'pr', repo: ref.repo, number: ref.number, title: `#${ref.number}`, url: clean }
        : { kind: 'issue', repo: ref.repo, number: ref.number, title: `#${ref.number}`, url: clean }
    addAttachments([att])
    const key = attachmentKey(att)
    void window.api.github.refTitle(ref.repo, ref.number).then((title) => {
      if (title)
        setAttachments((a) => a.map((x) => (attachmentKey(x) === key ? { ...x, title } : x)))
    })
  }
  const onDrop = (e: React.DragEvent): void => {
    e.preventDefault()
    setDragOver(false)
    const paths = Array.from(e.dataTransfer.files)
      .map((f) => window.api.system.getDroppedPath(f))
      .filter(Boolean)
    if (paths.length) addPaths(paths)
  }

  // `!command` output waiting to be read. The terminal's bang mode does NOT prompt
  // the agent — it runs your command, shows you the output, and the agent sees it
  // with your next message. Holding it here instead of sending a turn is what keeps
  // that behaviour: a straight push would make every `ls` cost a model response.
  const pendingBash = useRef<string[]>([])

  // The wire format the CLI itself writes for bang mode, tags and all, so the agent
  // reads exactly what it reads from a terminal session.
  const runBash = async (command: string): Promise<void> => {
    const res = await window.api.shell.run(command, cwd).catch((e: Error) => ({
      stdout: '',
      stderr: e.message,
      code: 1
    }))
    apply({ type: 'bash', command, stdout: res.stdout, stderr: res.stderr, code: res.code })
    pendingBash.current.push(
      `<bash-input>${command}</bash-input>\n` +
        `<bash-stdout>${res.stdout}</bash-stdout><bash-stderr>${res.stderr}</bash-stderr>`
    )
    void listRef.current?.scrollToEnd?.({ animated: false })
  }

  const send = (): void => {
    const text = draft.trim()
    const atts = attachments
    if (!text && !atts.length) return
    // A leading `!` is your shell, not a prompt. Runs even mid-turn — the agent is
    // not involved, so there is nothing to wait for.
    if (text.startsWith('!')) {
      const command = text.slice(1).trim()
      setDraft('')
      if (command) void runBash(command)
      return
    }
    setDraft('')
    setAttachments([])
    // A turn is already running: push it INTO that turn rather than holding it until
    // the turn settles. The CLI folds a message pushed mid-turn into the live query, so
    // this is the terminal's behaviour — the agent reads you while it works instead of
    // finishing something you have already redirected.
    //
    // The bubble goes in as an `answer`, which renders inside the CURRENT turn without
    // bumping the turn counter: this adds to a turn, it does not start one.
    if (busy) {
      if (providerId === 'codex') {
        if ((settings?.followUpQueueMode ?? 'steer') === 'steer') {
          void window.api.chat.steer(chatId, foldAttachments(text, atts)).then((sent) => {
            if (sent) {
              apply({ type: 'answer', text })
              void listRef.current?.scrollToEnd?.({ animated: false })
            } else setQueued((q) => [...q, { text, attachments: atts }])
          })
          return
        }
        const folded = foldAttachments(text, atts)
        void window.api.chat
          .queueAdd(sessionId, folded)
          .then((entry) => {
            setQueued((q) =>
              q.some((item) => item.id === entry.id)
                ? q.map((item) =>
                    item.id === entry.id ? { id: entry.id, text, attachments: atts } : item
                  )
                : [...q, { id: entry.id, text, attachments: atts }]
            )
          })
          .catch(() => setQueued((q) => [...q, { text, attachments: atts }]))
        return
      }
      apply({ type: 'answer', text })
      void listRef.current?.scrollToEnd?.({ animated: false })
      void window.api.chat.steer(chatId, foldAttachments(text, atts)).then((sent) => {
        // No live query to steer (the pane reopened onto a dormant session, or it died
        // mid-turn). Fall back to the queue so the message still runs.
        if (!sent) setQueued((q) => [...q, { text, attachments: atts }])
      })
      return
    }
    startTurn(text, atts)
  }

  // "Send now" (⌘⏎): if a turn is running, jump this message to the front of the
  // queue and interrupt — the settling turn's `done` drains it immediately instead
  // of after the current turn finishes. Idle → same as a normal send.
  const sendInterrupt = (): void => {
    const text = draft.trim()
    const atts = attachments
    if (!text && !atts.length) return
    setDraft('')
    setAttachments([])
    if (busy) {
      if (providerId === 'codex') {
        const folded = foldAttachments(text, atts)
        void window.api.chat
          .queueAdd(sessionId, folded)
          .then((entry) => {
            setQueued((q) => [
              { id: entry.id, text, attachments: atts },
              ...q.filter((item) => item.id !== entry.id)
            ])
            const ids = [
              entry.id,
              ...queuedRef.current.map((item) => item.id).filter((id): id is string => !!id)
            ]
            return window.api.chat.queueReorder(sessionId, ids)
          })
          .then(() => window.api.chat.interrupt(chatId))
        return
      }
      setQueued((q) => [{ text, attachments: atts }, ...q])
      window.api.chat.interrupt(chatId)
      return
    }
    startTurn(text, atts)
  }

  // Pull a queued follow-up back into the composer to revise it.
  const editQueued = (i: number): void => {
    const item = queuedRef.current[i]
    if (!item) return
    setQueued((q) => q.filter((_, j) => j !== i))
    if (providerId === 'codex' && item.id) void window.api.chat.queueDelete(sessionId, item.id)
    setDraft((d) => {
      if (!item.text) return d
      return d.trim() ? `${d.trim()}\n\n${item.text}` : item.text
    })
    if (item.attachments.length) addAttachments(item.attachments)
  }

  // Promote a queued follow-up to run next: while busy, jump it to the front and
  // interrupt so the settling turn drains it; idle, just start it.
  const sendQueuedNow = (i: number): void => {
    const item = queuedRef.current[i]
    if (!item) return
    if (busy) {
      setQueued((q) => [item, ...q.filter((_, j) => j !== i)])
      if (providerId === 'codex' && item.id) {
        const ids = [item, ...queuedRef.current.filter((_, j) => j !== i)]
          .map((queuedItem) => queuedItem.id)
          .filter((id): id is string => !!id)
        void window.api.chat
          .queueReorder(sessionId, ids)
          .then(() => window.api.chat.interrupt(chatId))
      } else window.api.chat.interrupt(chatId)
    } else {
      setQueued((q) => q.filter((_, j) => j !== i))
      if (providerId === 'codex' && item.id)
        void startCodexQueued(item).catch(() => startTurn(item.text, item.attachments))
      else startTurn(item.text, item.attachments)
    }
  }

  // Memoized so composer keystrokes (draft state lives here) don't re-run the
  // O(n log n) merge/sort or re-derive the whole flat timeline every render.
  const writerConflict = useMemo(
    () =>
      providerId === 'codex'
        ? [...state.workEntries]
            .reverse()
            .find(
              (entry) =>
                entry.tone === 'error' &&
                /already has an active writer|\bis archived\b/i.test(entry.detail ?? '')
            )
        : undefined,
    [providerId, state.workEntries]
  )
  const entries = useMemo(
    () =>
      deriveTimelineEntries(state.messages, state.proposedPlans, state.workEntries).filter(
        (entry) =>
          !(
            entry.kind === 'work' &&
            entry.entry.tone === 'error' &&
            /already has an active writer|\bis archived\b/i.test(entry.entry.detail ?? '')
          )
      ),
    [state.messages, state.proposedPlans, state.workEntries]
  )

  const retryWriter = async (): Promise<void> => {
    if (!nativeThreadId || retryingWriter) return
    setRetryingWriter(true)
    try {
      await window.api.chat.retryWriter(chatId, nativeThreadId)
      if (writerConflict) setDismissedWriterConflict(writerConflict.id)
    } catch (error) {
      apply({
        type: 'event',
        event: {
          kind: 'error',
          message: error instanceof Error ? error.message : String(error)
        }
      })
    } finally {
      setRetryingWriter(false)
    }
  }

  // What the agent is doing right now, for the live working line. A retry outranks
  // everything: the whimsical "Working" word while the API is refusing the request
  // is the pane claiming progress it isn't making.
  const retrying = Object.keys(state.currentRetry).length > 0
  const activity = retrying
    ? 'Retrying'
    : busy && state.currentThinkingId
      ? 'Thinking'
      : state.backgroundTasks.length > 0 && !busy
        ? runningAgents
          ? 'Waiting'
          : 'Background task running'
        : runningTool
          ? runningTool.toolTitle || runningTool.label
          : state.currentAssistantId
            ? 'Responding'
            : 'Working'
  const activitySince = runningTool
    ? Date.parse(runningTool.createdAt) || workingSince
    : !busy && state.backgroundTasks.length
      ? Math.min(...state.backgroundTasks.map((task) => Date.parse(task.startedAt)))
      : workingSince
  // Stable identity so ChatTimeline's rawRows useMemo isn't defeated each render.
  const working = useMemo(
    () =>
      activeWork
        ? {
            since: activitySince || Date.now(),
            activity,
            agents: runningAgents,
            outputTokens: busy ? state.outputTokens : 0,
            thinking: busy && (state.thinkingTokens > 0 || !!state.currentThinkingId)
          }
        : null,
    [
      activeWork,
      busy,
      activitySince,
      activity,
      runningAgents,
      state.outputTokens,
      state.thinkingTokens,
      state.currentThinkingId
    ]
  )

  // Repos this session has edited (from the turn-diff checkpoints) — lets the Git
  // view resolve the repo even for an umbrella-cwd session with no linked PR yet.
  // Published to a store rather than passed down: the Git view is a PANE now, not a
  // child of this component.
  const touchedRepos = useMemo(() => {
    const s = new Set<string>()
    for (const sum of Object.values(state.turnDiffSummaries ?? {}))
      for (const f of sum.files) if (f.repo) s.add(f.repo)
    return [...s]
  }, [state.turnDiffSummaries])
  useEffect(() => {
    touchedReposStore.set(sessionId, touchedRepos)
  }, [sessionId, touchedRepos])

  // Fall back to the persisted context fill until this session's first live turn
  // repopulates it (on reload the live values are 0).
  const persistedCtx = settings?.chatContext?.[sessionId]
  const ctxTokens = state.contextWindow ? state.contextTokens : (persistedCtx?.tokens ?? 0)
  const ctxWindow = state.contextWindow || (persistedCtx?.window ?? 0)
  const ctxCost = state.costUsd || persistedCtx?.cost || 0
  const displayedArtifacts = useMemo(() => {
    if (!sessionPlan) return state.artifacts
    const planArtifact = {
      id: `${sessionId}-plan`,
      title: 'Plan',
      uri: `wuphftree-plan://${sessionId}`,
      kind: 'document' as const,
      description: providerId === 'codex' ? 'Codex plan' : 'Claude plan',
      mimeType: 'text/markdown',
      content: sessionPlan
    }
    const withoutOlderPlan = state.artifacts.filter(
      (artifact) => artifact.uri !== planArtifact.uri && artifact.title.toLowerCase() !== 'plan.md'
    )
    return [planArtifact, ...withoutOlderPlan]
  }, [providerId, sessionId, sessionPlan, state.artifacts])
  useEffect(
    () => artifactBus.announce(sessionId, displayedArtifacts),
    [displayedArtifacts, sessionId]
  )

  return (
    <div
      className={`chat-tab${summaryOpen ? ` summary-open summary-${summaryPresentation.rail ? 'rail' : 'overlay'}-open` : ''}`}
      ref={chatRootRef}
      onDragOver={(e) => {
        e.preventDefault()
        if (!dragOver) setDragOver(true)
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOver(false)
      }}
      onDrop={onDrop}
    >
      {dragOver && <div className="chat-drop">Drop files to attach</div>}
      <div className="chat-scroll">
        <ChatTimeline
          entries={entries}
          working={working}
          cwd={cwd}
          listRef={listRef}
          sessionKey={sessionId}
          providerThreadId={nativeThreadId}
          turnDiffSummaries={state.turnDiffSummaries}
          liveThinkingId={state.currentThinkingId}
          apps={providerId === 'codex' ? integrations.apps : []}
          providerId={providerId}
          onFork={(turnId) => {
            void window.api.chat
              .codexRequest('thread/fork', { threadId: nativeThreadId, lastTurnId: turnId })
              .then((result) => {
                const fork = result as { thread?: { id?: string } }
                if (!fork.thread?.id) throw new Error('Codex did not return a forked thread')
                workspaceBus.act()?.openCodexFork(fork.thread.id, cwd)
              })
              .catch((error) =>
                apply({
                  type: 'event',
                  event: {
                    kind: 'error',
                    message: `Could not branch conversation: ${error instanceof Error ? error.message : String(error)}`
                  }
                })
              )
          }}
          onRefine={(quote) =>
            injectToDraft(
              `Revise the response using this annotation. Focus only on the selected passage unless the surrounding answer must change:\n\n> ${quote.replace(/\n/g, '\n> ')}\n\nRequested change: `
            )
          }
        />
      </div>
      {scheduledTasks.some((task) => task.running || task.runs.length > 0) && (
        <div className="chat-scheduled-results">
          {scheduledTasks
            .filter((task) => task.running || task.runs.length > 0)
            .map((task) => (
              <div key={task.id} className="chat-scheduled-result">
                <div>
                  <AgentLogo providerId={task.providerId} size={15} />
                  <strong>{task.name}</strong>
                  <span>{task.running ? 'Running…' : task.runs[0]?.status}</span>
                </div>
                {!task.running && task.runs[0]?.summary && <p>{task.runs[0].summary}</p>}
              </div>
            ))}
        </div>
      )}
      {writerConflict && writerConflict.id !== dismissedWriterConflict && (
        <CodexWriterHandoff
          archived={/\bis archived\b/i.test(writerConflict.detail ?? '')}
          busy={retryingWriter}
          onContinue={() => void retryWriter()}
          onDismiss={() => setDismissedWriterConflict(writerConflict.id)}
        />
      )}
      {(state.pendingPermissions.length > 0 || (providerId === 'codex' && codexCenterOpen)) && (
        <div
          className="perm-dock"
          ref={permRef}
          // max-height, not height: a single short question should still hug its
          // content. The drag sets the cap, which is what a tall plan or a stack of
          // prompts runs into.
          style={permH ? { maxHeight: `min(${permH}px, ${PANEL_MAX_CSS})` } : undefined}
        >
          <div className="dock-resize-y" onMouseDown={startPermResize} title="Drag to resize" />
          <div className="perm-dock-scroll">
            {providerId === 'codex' && codexCenterOpen && (
              <CodexControlCenter
                chatId={chatId}
                threadId={nativeThreadId}
                cwd={cwd}
                onClose={() => setCodexCenterOpen(false)}
                onDraft={injectToDraft}
              />
            )}
            {state.pendingPermissions.map((p) => (
              <ChatPermissionPrompt
                key={p.requestId}
                req={p}
                agentName={providerId === 'codex' ? 'Codex' : 'Claude'}
                onRespond={(d) => respondPermission(p.requestId, d)}
              />
            ))}
          </div>
        </div>
      )}
      {(drawer || drawerClosing) && (
        <div className={`chat-gitdrawer-wrap${drawerClosing ? ' closing' : ''}`}>
          <div
            className="chat-gitdrawer"
            ref={drawerRef}
            // min() rather than the raw px: a height dragged tall on a big monitor
            // would otherwise survive into a small window and push the composer off
            // screen — the viewport-relative default never could.
            style={drawerH ? { height: `min(${drawerH}px, ${PANEL_MAX_CSS})` } : undefined}
          >
            <div className="dock-resize-y" onMouseDown={startDrawerResize} title="Drag to resize" />
            <IssuePicker embedded onInject={injectToDraft} onClose={closeDrawer} />
          </div>
        </div>
      )}
      {!drawer && showMcp && (
        <McpStatus
          servers={providerId === 'codex' ? integrations.mcpServers : state.mcpServers}
          skills={providerId === 'codex' ? integrations.skills : undefined}
          apps={providerId === 'codex' ? integrations.apps : undefined}
          onClose={() => setShowMcp(false)}
        />
      )}
      {!drawer && (
        <ComposerActionTray
          tasks={state.tasks}
          artifacts={displayedArtifacts}
          summaries={state.turnDiffSummaries}
          workEntries={state.workEntries}
          sessionId={sessionId}
          cwd={cwd}
          providerId={providerId}
          onInject={injectToDraft}
        />
      )}
      {!drawer && providerId === 'codex' && (
        <CodexReviewChip
          chatId={chatId}
          threadId={nativeThreadId}
          providerId={providerId}
          open={reviewOpen}
          onClose={() => setReviewOpen(false)}
          onStarted={setBusy}
        />
      )}
      {providerId === 'codex' && summaryOpen && (
        <CodexPinnedSummary
          presentation={summaryPresentation.rail ? 'rail' : 'overlay'}
          artifacts={displayedArtifacts}
          workEntries={state.workEntries}
          attachedFiles={state.messages.flatMap((message) => message.attachments ?? [])}
          onOpenArtifact={(artifact) => {
            closeSummary()
            artifactBus.open(sessionId, artifact)
          }}
          onCreateOutput={(kind) => {
            closeSummary()
            injectToDraft(kind === 'file' ? 'Create a file: ' : 'Create a site: ')
          }}
          onOpenSource={(source) => {
            closeSummary()
            if (source.kind === 'file' && source.value)
              fileBus.open({ path: source.value, cwd, sessionId })
            else if (source.kind === 'web')
              sourceBus.open({ sessionId, value: source.value || 'Web search' })
            else {
              refreshIntegrations()
              setShowMcp(true)
            }
          }}
          onOpenSubagents={() => {
            closeSummary()
            subagentBus.open(sessionId)
          }}
          onUsePlugins={() => {
            closeSummary()
            refreshIntegrations()
            setShowMcp(true)
          }}
          onAttachSources={() => {
            closeSummary()
            pickAttachments()
          }}
        />
      )}
      <ChatComposer
        providerId={providerId}
        models={models}
        onRefreshModels={() => setModelRefresh((value) => value + 1)}
        apps={providerId === 'codex' ? integrations.apps : []}
        canClear
        value={draft}
        onChange={setDraft}
        cwd={cwd}
        focusKey={sessionId}
        commands={commands}
        onCommand={runClientCommand}
        onSend={send}
        onSendInterrupt={sendInterrupt}
        followUpMode={providerId === 'codex' ? (settings?.followUpQueueMode ?? 'steer') : 'steer'}
        onStop={() => window.api.chat.interrupt(chatId)}
        onIssues={() => toggleDrawer('issues')}
        issuesOpen={drawer === 'issues' && !drawerClosing}
        busy={busy}
        contextPct={ctxWindow ? Math.min(100, Math.round((ctxTokens / ctxWindow) * 100)) : 0}
        sessionCost={ctxCost}
        controls={{
          model,
          perm,
          effort,
          serviceTier,
          plan: planMode,
          onModel,
          onPerm,
          onEffort,
          onServiceTier,
          onPlan
        }}
        queued={queued}
        onUnqueue={(i) => {
          const item = queuedRef.current[i]
          setQueued((q) => q.filter((_, j) => j !== i))
          if (providerId === 'codex' && item?.id)
            void window.api.chat.queueDelete(sessionId, item.id)
        }}
        onEditQueued={editQueued}
        onSendQueuedNow={sendQueuedNow}
        attachments={attachments}
        onAttach={pickAttachments}
        onAttachImage={pickImages}
        onReview={() => setReviewOpen(true)}
        onCodexControls={() => setCodexCenterOpen(true)}
        onPasteImage={pasteImage}
        onPasteRef={pasteRef}
        onRemoveAttachment={(i) => setAttachments((a) => a.filter((_, j) => j !== i))}
        onCompact={compact}
        onClear={clear}
      />
    </div>
  )
}

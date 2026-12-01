import type {
  AskQuestion,
  ChatArtifact,
  ClaudeBackgroundTask,
  ChatEvent,
  McpServerBrief,
  PermissionRequestEvent,
  TurnDiffSummary
} from '@shared/types'
import type { ChatMessage, ProposedPlan, WorkLogEntry } from './t3/timeline'

// A pending approval the agent is blocked on (mirrors a permission_request event).
export interface PermissionReq {
  requestId: string
  toolName: string
  title?: string
  input: unknown
  questions?: AskQuestion[]
  approvalType?: PermissionRequestEvent['approvalType']
  availableDecisions?: unknown[]
}

// Folds WUPHFtree's claude stream (ChatEvents) + user prompts into the three arrays
// t3's deriveTimelineEntries expects: text messages, work-log entries (tool
// calls), and proposed plans. This is the adapter between our headless-agent
// backend and the vendored t3 renderer — the only place that knows claude's
// event shape, so a future ACP provider would swap in here alone.

// The agent's live task list (from TaskCreate/TaskUpdate, or TodoWrite). `key` is
// the TaskCreate tool_use id (stable immediately); `id` is the numeric id from the
// "Task #N created" result, which TaskUpdate references.
export interface ChatTask {
  key: string
  id: number | null
  subject: string
  status: 'pending' | 'in_progress' | 'completed'
  deleted?: boolean
}

export interface ChatState {
  messages: ChatMessage[]
  workEntries: WorkLogEntry[]
  artifacts: ChatArtifact[]
  /** The agent's live task/todo checklist for this session. */
  tasks: ChatTask[]
  /** Claude tasks still running after their foreground turn has ended. */
  backgroundTasks: Array<ClaudeBackgroundTask & { startedAt: string }>
  proposedPlans: ProposedPlan[]
  /** Session id for --resume (captured from the first turn's init event). */
  sessionId: string | null
  model: string
  /** Slash commands the SDK advertised at init, for the composer's "/" menu. */
  slashCommands: string[]
  /** MCP servers + connection state from the init message, for the status widget. */
  mcpServers: McpServerBrief[]
  turnCount: number
  /** Context fill from the last turn's result event, for the composer meter. */
  contextTokens: number
  contextWindow: number
  /** Cumulative $ cost of turns run this app session (result.total_cost_usd). */
  costUsd: number
  /** Approvals the agent is blocked on, awaiting the user's allow/deny. */
  pendingPermissions: PermissionReq[]
  /** The assistant message currently being streamed, so text chunks accumulate. */
  currentAssistantId: string | null
  /** The thinking entry currently streaming, so thinking chunks accumulate. */
  currentThinkingId: string | null
  /** Per-turn git-checkpoint changed-files summaries, keyed by turnId. */
  turnDiffSummaries: Record<string, TurnDiffSummary>
  /** Retry rows currently collecting attempts, keyed by source ('' for the session,
   *  otherwise the subagent) so a ten-attempt storm is one row that counts up rather
   *  than ten rows, and a subagent's storm stays separate from the session's. Cleared
   *  when the request gets through (or the turn ends), which is also when each row
   *  learns how it finished. */
  currentRetry: Record<string, { id: string; attempt: number; label: string }>
  /** This turn's output tokens and thinking-token estimate, for the working line. */
  outputTokens: number
  thinkingTokens: number
  /** Native Codex turn id for lifecycle operations; local `turn-N` remains the
   * provider-neutral visual grouping key. */
  currentProviderTurnId: string | null
}

export type ChatInput =
  | { type: 'user'; text: string; attachments?: string[] }
  | { type: 'event'; event: ChatEvent }
  // A `!command` the USER ran from the composer. Its own row, because it is the
  // user's shell rather than the agent's Bash tool — the agent only reads it, on
  // the next turn, exactly as it does in the terminal.
  | { type: 'bash'; command: string; stdout: string; stderr: string; code: number }
  | { type: 'resolvePermission'; requestId: string }
  // A reply to an in-flight prompt (question answer / approval) — renders as a
  // user bubble within the CURRENT turn, so it doesn't bump the turn counter.
  | { type: 'answer'; text: string }

export function initChatState(): ChatState {
  return {
    messages: [],
    workEntries: [],
    artifacts: [],
    tasks: [],
    backgroundTasks: [],
    proposedPlans: [],
    sessionId: null,
    slashCommands: [],
    mcpServers: [],
    model: '',
    turnCount: 0,
    contextTokens: 0,
    contextWindow: 0,
    costUsd: 0,
    pendingPermissions: [],
    currentAssistantId: null,
    currentThinkingId: null,
    turnDiffSummaries: {},
    currentRetry: {},
    outputTokens: 0,
    thinkingTokens: 0,
    currentProviderTurnId: null
  }
}

const uid = (): string => crypto.randomUUID()

// A couple of claude tools carry a shell command worth surfacing on its own row.
function commandOf(name: string, input: unknown): string | undefined {
  if (name === 'Bash' && input && typeof input === 'object' && 'command' in input)
    return String((input as { command: unknown }).command)
  return undefined
}

function changedFilesOf(name: string, input: unknown): string[] | undefined {
  if (!input || typeof input !== 'object') return undefined
  const value = input as { file_path?: unknown; path?: unknown; details?: unknown }
  if (
    (name === 'Edit' || name === 'MultiEdit' || name === 'Write' || name === 'NotebookEdit') &&
    typeof value.file_path === 'string'
  )
    return [value.file_path]
  if (name.startsWith('Editing ') && Array.isArray(value.details)) {
    const paths = value.details
      .map((change) =>
        change && typeof change === 'object' && 'path' in change
          ? String((change as { path: unknown }).path)
          : ''
      )
      .filter(Boolean)
    if (paths.length) return paths
  }
  if (name.startsWith('Editing ') && typeof value.path === 'string') return [value.path]
  return undefined
}

// Task/todo tools drive the live checklist widget, not a generic work row.
const TASK_TOOLS = new Set(['TaskCreate', 'TaskUpdate', 'TaskList', 'TodoWrite'])

const normTaskStatus = (s: unknown): ChatTask['status'] =>
  s === 'in_progress' || s === 'completed' ? s : 'pending'

// Fold a task/todo tool_use into the live task list.
function tasksFromToolUse(tasks: ChatTask[], name: string, id: string, input: unknown): ChatTask[] {
  const inp = (input ?? {}) as Record<string, unknown>
  if (name === 'TaskCreate') {
    const subject = String(inp.subject ?? '').trim()
    if (!subject) return tasks // skip empty / mid-stream creates
    return [...tasks, { key: id, id: null, subject, status: 'pending' }]
  }
  if (name === 'TaskUpdate') {
    const taskId = Number(inp.taskId)
    const status = inp.status
    return tasks.map((t) =>
      t.id === taskId
        ? {
            ...t,
            deleted: status === 'deleted' ? true : t.deleted,
            status: status === 'deleted' ? t.status : normTaskStatus(status),
            subject: inp.subject ? String(inp.subject) : t.subject
          }
        : t
    )
  }
  if (name === 'TodoWrite' && Array.isArray(inp.todos)) {
    // TodoWrite replaces the whole list each call.
    return (inp.todos as Array<Record<string, unknown>>)
      .map((td, i) => ({
        key: `todo-${i}`,
        id: i + 1,
        subject: String(td.content ?? td.activeForm ?? '').trim(),
        status: normTaskStatus(td.status)
      }))
      .filter((t) => t.subject)
  }
  return tasks // TaskList — no state change
}

// Real content after a retry streak means the request finally got through. The red
// row becomes a settled note, so the timeline still records the delay but stops
// reading as a live failure.
function settleRetry(state: ChatState): ChatState {
  const open = Object.values(state.currentRetry)
  if (!open.length) return state
  const byId = new Map(open.map((r) => [r.id, r]))
  return {
    ...state,
    currentRetry: {},
    workEntries: state.workEntries.map((w) => {
      const r = byId.get(w.id)
      return r
        ? {
            ...w,
            tone: 'info' as const,
            label: `${w.label}, recovered`,
            detail: `${r.label} · went through after ${r.attempt} ${
              r.attempt === 1 ? 'retry' : 'retries'
            }`,
            toolLifecycleStatus: 'completed' as const
          }
        : w
    })
  }
}

// A tool_result written by a blocking hook, rather than by the tool. Claude Code frames
// these as `PreToolUse:Bash hook error: [/path/to/guard.py]: <reason>` — the path is the
// only thing identifying WHICH rule fired, and it is the part a person needs.
const HOOK_REFUSAL = /^(?:Pre|Post)ToolUse:\w+ hook error:\s*\[([^\]]+)\]:\s*([\s\S]+)$/

function hookRefusal(content: string): { hook: string; reason: string } | null {
  const m = HOOK_REFUSAL.exec((content ?? '').trim())
  if (!m) return null
  const hook = (m[1].split('/').pop() ?? m[1]).replace(/\.(py|sh|mjs|js|ts)$/, '')
  // The row is already red and already says it was blocked; a second "Blocked:" in the
  // text just costs width on the one line that carries the reason.
  return { hook, reason: m[2].replace(/^Blocked:\s*/, '').trim() }
}

/** What a notice row calls itself, matching how the terminal weights each level. */
const NOTICE_LABEL: Record<'info' | 'notice' | 'suggestion' | 'warning', string> = {
  info: 'Note',
  notice: 'Note',
  suggestion: 'Tip',
  warning: 'Warning'
}

/** Events that prove the API answered, so an open retry streak is over. */
const SETTLES_RETRY = new Set<ChatEvent['kind']>([
  'assistant_text',
  'thinking',
  'tool_use',
  'tool_output',
  'tool_result'
])

/** Every still-running tool in a turn that died — the results are never coming. */
const failRunning = (entries: ChatState['workEntries']): ChatState['workEntries'] =>
  entries.map((w) =>
    w.toolLifecycleStatus === 'running' ? { ...w, toolLifecycleStatus: 'failed' as const } : w
  )

// Pure reducer. `now` is the timestamp to stamp new rows with (injected so this
// stays testable and deterministic); the renderer passes new Date().toISOString().
export function reduceChat(prev: ChatState, input: ChatInput, now: string): ChatState {
  const state =
    input.type === 'event' && SETTLES_RETRY.has(input.event.kind) ? settleRetry(prev) : prev

  if (input.type === 'bash') {
    const bashTurnId = state.turnCount ? `turn-${state.turnCount}` : null
    const body = [input.stdout, input.stderr]
      .map((t) => t.trim())
      .filter(Boolean)
      .join('\n')
    return {
      ...state,
      // End the assistant bubble: anything the agent says next is a new thought,
      // not a continuation of what it was saying before you interrupted with a shell.
      currentAssistantId: null,
      currentThinkingId: null,
      workEntries: [
        ...state.workEntries,
        {
          id: uid(),
          createdAt: now,
          turnId: bashTurnId,
          label: 'Shell',
          command: input.command,
          detail: body || `(no output, exit ${input.code})`,
          toolTitle: 'Bash',
          tone: input.code === 0 ? 'tool' : 'error',
          toolLifecycleStatus: input.code === 0 ? 'completed' : 'failed'
        }
      ]
    }
  }

  if (input.type === 'resolvePermission') {
    return {
      ...state,
      pendingPermissions: state.pendingPermissions.filter((p) => p.requestId !== input.requestId)
    }
  }

  if (input.type === 'answer') {
    return {
      ...state,
      currentAssistantId: null, // end the current bubble so later text starts fresh
      messages: [
        ...state.messages,
        {
          id: uid(),
          role: 'user',
          text: input.text,
          turnId: state.turnCount ? `turn-${state.turnCount}` : null,
          streaming: false,
          createdAt: now,
          updatedAt: now
        }
      ]
    }
  }

  if (input.type === 'user') {
    const turnId = `turn-${state.turnCount + 1}`
    return {
      ...state,
      turnCount: state.turnCount + 1,
      currentAssistantId: null,
      // A new turn can't rescue the last one's retries — don't let its first token
      // settle a streak that belongs to history.
      currentRetry: {},
      outputTokens: 0,
      thinkingTokens: 0,
      messages: [
        ...state.messages,
        {
          id: uid(),
          role: 'user',
          text: input.text,
          turnId,
          streaming: false,
          createdAt: now,
          updatedAt: now,
          attachments: input.attachments?.length ? input.attachments : undefined
        }
      ]
    }
  }

  const e = input.event
  const turnId = state.turnCount ? `turn-${state.turnCount}` : null

  switch (e.kind) {
    case 'turn_started':
      return { ...state, currentProviderTurnId: e.providerTurnId }

    case 'artifact':
      return state.artifacts.some((artifact) => artifact.id === e.artifact.id)
        ? state
        : { ...state, artifacts: [...state.artifacts, e.artifact] }
    case 'session':
      return {
        ...state,
        sessionId: e.sessionId,
        model: e.model || state.model,
        slashCommands: e.slashCommands?.length ? e.slashCommands : state.slashCommands,
        mcpServers: e.mcpServers?.length ? e.mcpServers : state.mcpServers
      }

    case 'session_title':
      return state

    case 'thinking': {
      if (state.currentThinkingId) {
        return {
          ...state,
          workEntries: state.workEntries.map((w) =>
            w.id === state.currentThinkingId ? { ...w, detail: (w.detail ?? '') + e.text } : w
          )
        }
      }
      const id = uid()
      return {
        ...state,
        currentThinkingId: id,
        currentAssistantId: null,
        workEntries: [
          ...state.workEntries,
          {
            id,
            createdAt: now,
            turnId,
            label: 'Thinking',
            detail: e.text,
            tone: 'thinking',
            toolLifecycleStatus: 'completed'
          }
        ]
      }
    }

    case 'assistant_text': {
      if (state.currentAssistantId) {
        return {
          ...state,
          currentThinkingId: null,
          messages: state.messages.map((m) =>
            m.id === state.currentAssistantId ? { ...m, text: m.text + e.text, updatedAt: now } : m
          )
        }
      }
      const id = uid()
      return {
        ...state,
        currentThinkingId: null,
        currentAssistantId: id,
        messages: [
          ...state.messages,
          {
            id,
            role: 'assistant',
            text: e.text,
            turnId,
            providerTurnId: e.providerTurnId ?? state.currentProviderTurnId ?? undefined,
            streaming: true,
            createdAt: now,
            updatedAt: now
          }
        ]
      }
    }

    case 'plan_update':
      return {
        ...state,
        tasks: e.plan.map((item, index) => ({
          key: `codex-plan-${index}`,
          id: index + 1,
          subject: item.step,
          status: item.status === 'inProgress' ? 'in_progress' : item.status
        }))
      }

    case 'tool_use':
      // Idempotent by tool id: a tool_use can arrive twice — the transcript hydrated at
      // mount overlaps the same still-streaming turn's live stream. If we already have
      // this tool (as a work row OR a task), skip it; otherwise it duplicates the row +
      // task and trips React's "two children with the same key" warning.
      if (
        e.id &&
        (state.workEntries.some((w) => w.id === e.id) || state.tasks.some((t) => t.key === e.id))
      )
        return state
      // Task/todo tools drive the checklist widget, not a generic work row.
      if (TASK_TOOLS.has(e.name))
        return {
          ...state,
          currentAssistantId: null,
          currentThinkingId: null,
          tasks: tasksFromToolUse(state.tasks, e.name, e.id, e.input)
        }
      // End the current assistant bubble so any text after this tool starts a new
      // message — keeps text/tool/text interleaving in true chronological order.
      return {
        ...state,
        currentAssistantId: null,
        currentThinkingId: null,
        workEntries: [
          ...state.workEntries,
          {
            id: e.id || uid(),
            createdAt: now,
            turnId,
            label: e.name,
            toolTitle: e.name,
            command: commandOf(e.name, e.input),
            changedFiles: changedFilesOf(e.name, e.input),
            // startLine rides along inside toolData rather than as its own WorkLogEntry
            // field: the entry type is vendored from t3 and kept field-compatible, and
            // this is a property of the tool call, which is exactly what toolData holds.
            toolData:
              e.startLine && e.input && typeof e.input === 'object'
                ? { ...(e.input as Record<string, unknown>), startLine: e.startLine }
                : e.input,
            tone: 'tool',
            toolLifecycleStatus: 'running',
            parentToolUseId: e.parentToolUseId ?? null
          }
        ]
      }

    case 'tool_result': {
      // Bind the real task id from a "Task #N created" result onto its create.
      const created = /Task #(\d+) created/.exec(e.content)
      const tasks = created
        ? state.tasks.map((t) => (t.key === e.toolUseId ? { ...t, id: Number(created[1]) } : t))
        : state.tasks
      const updated = state.workEntries.map((w) =>
        w.id === e.toolUseId
          ? {
              ...w,
              detail: e.content,
              tone: e.isError ? ('error' as const) : ('tool' as const),
              toolLifecycleStatus: e.isError ? ('failed' as const) : ('completed' as const)
            }
          : w
      )
      // One of OUR hooks refused the call. As a plain failed tool row that reads as the
      // command breaking, with the reason folded away in the expander — but it is not a
      // failure, it is a house rule, and the reason is the whole point. Give it its own
      // branded row: a notice prints its text on the collapsed line and stays outside
      // both the turn fold and the "+N more" collapse.
      const hook = hookRefusal(e.content)
      return {
        ...state,
        tasks,
        workEntries: hook
          ? [
              ...updated,
              {
                id: uid(),
                createdAt: now,
                turnId,
                label: `WUPHFtree · ${hook.hook}`,
                detail: hook.reason,
                tone: 'error',
                toolLifecycleStatus: 'completed'
              }
            ]
          : updated
      }
    }

    case 'tool_output':
      return {
        ...state,
        workEntries: state.workEntries.map((w) =>
          w.id === e.toolUseId ? { ...w, detail: (w.detail ?? '') + e.content } : w
        )
      }

    case 'background_tasks_changed': {
      const startedAt = new Map(state.backgroundTasks.map((task) => [task.taskId, task.startedAt]))
      return {
        ...state,
        backgroundTasks: e.tasks.map((task) => ({
          ...task,
          startedAt: startedAt.get(task.taskId) ?? now
        }))
      }
    }

    case 'permission_request':
      return {
        ...state,
        pendingPermissions: [
          ...state.pendingPermissions,
          {
            requestId: e.requestId,
            toolName: e.toolName,
            title: e.title,
            input: e.input,
            questions: e.questions,
            approvalType: e.approvalType,
            availableDecisions: e.availableDecisions
          }
        ]
      }

    case 'api_retry': {
      const detail = [
        e.error,
        `attempt ${e.attempt}/${e.maxRetries}`,
        e.delayMs > 0 ? `retrying in ${Math.max(1, Math.round(e.delayMs / 1000))}s` : null
      ]
        .filter(Boolean)
        .join(' · ')
      const key = e.source ?? ''
      const r = state.currentRetry[key]
      // Attempts of one streak fold into a single row that counts up — ten rows for
      // one stalled request would bury the turn's actual work.
      if (r)
        return {
          ...state,
          currentRetry: {
            ...state.currentRetry,
            [key]: { ...r, attempt: e.attempt, label: e.error }
          },
          workEntries: state.workEntries.map((w) => (w.id === r.id ? { ...w, detail } : w))
        }
      const id = uid()
      return {
        ...state,
        // The failed attempt's partial prose is dead — the retry re-streams the whole
        // message, so close the bubble rather than let the two run together.
        currentAssistantId: null,
        currentThinkingId: null,
        currentRetry: { ...state.currentRetry, [key]: { id, attempt: e.attempt, label: e.error } },
        workEntries: [
          ...state.workEntries,
          {
            id,
            createdAt: now,
            turnId,
            label: e.source ? `${e.source} API error` : 'API error',
            detail,
            tone: 'error'
          }
        ]
      }
    }

    case 'usage':
      return {
        ...state,
        outputTokens: e.outputTokens ?? state.outputTokens,
        thinkingTokens: e.thinkingTokens ?? state.thinkingTokens
      }

    case 'notice': {
      // A warning reads as a failure; everything quieter is a note. Both are notice
      // rows, so they stay out of the turn fold and print their text on the line.
      const last = state.workEntries[state.workEntries.length - 1]
      if (last && last.detail === e.text) return state
      return {
        ...state,
        workEntries: [
          ...state.workEntries,
          {
            id: uid(),
            createdAt: now,
            turnId,
            label: NOTICE_LABEL[e.level],
            detail: e.text,
            tone: e.level === 'warning' ? 'error' : 'info',
            toolLifecycleStatus: 'completed'
          }
        ]
      }
    }

    case 'result':
    case 'done':
      // Turn settled — finalize the streaming assistant message + record context.
      // Any still-open prompt is moot once the turn ends (the agent moved on).
      return {
        ...state,
        currentAssistantId: null,
        // A streak still open at the turn boundary never recovered — leave the row red.
        currentRetry: {},
        workEntries:
          e.kind === 'result' && e.isError ? failRunning(state.workEntries) : state.workEntries,
        pendingPermissions: e.kind === 'done' ? [] : state.pendingPermissions,
        contextTokens:
          e.kind === 'result' ? (e.contextTokens ?? state.contextTokens) : state.contextTokens,
        contextWindow:
          e.kind === 'result' ? (e.contextWindow ?? state.contextWindow) : state.contextWindow,
        costUsd: e.kind === 'result' ? state.costUsd + (e.costUsd ?? 0) : state.costUsd,
        currentProviderTurnId: e.kind === 'done' ? null : state.currentProviderTurnId,
        messages: state.messages.map((m) =>
          m.id === state.currentAssistantId ? { ...m, streaming: false, updatedAt: now } : m
        )
      }

    case 'turn_diff':
      // The turn's git-checkpoint changed-files summary — attached to its
      // terminal assistant row by deriveMessagesTimelineRows.
      return {
        ...state,
        turnDiffSummaries: { ...state.turnDiffSummaries, [e.summary.turnId]: e.summary }
      }

    case 'queue_changed':
    case 'integrations_changed':
      return state

    case 'error': {
      // The same failure can arrive twice — once as the CLI's synthetic notice, once
      // in the result's error list. Two identical red rows say nothing extra.
      const last = state.workEntries[state.workEntries.length - 1]
      if (last && last.tone === 'error' && last.detail === e.message)
        return { ...state, currentRetry: {}, pendingPermissions: [] }
      return {
        ...state,
        currentRetry: {},
        pendingPermissions: [],
        // The turn died here; anything still marked running is never coming back, and
        // a stuck running row keeps the session reading as busy long after it stopped.
        workEntries: [
          ...failRunning(state.workEntries),
          { id: uid(), createdAt: now, turnId, label: 'Error', detail: e.message, tone: 'error' }
        ]
      }
    }
  }
}

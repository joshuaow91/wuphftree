import { randomUUID } from 'crypto'
import { readFileSync } from 'fs'
import { BrowserWindow } from 'electron'
import { IPC } from '@shared/ipc'
import type {
  AgentModelOption,
  AgentState,
  AskQuestion,
  ClaudeBackgroundTask,
  ChatEvent,
  ChatPermissionDecision,
  PermissionRequestEvent
} from '@shared/types'
import { checkpointService } from '../git/CheckpointService'
import { createWuphftreeToolServer, safetyPreToolUse } from './wuphftreeTools'
import { loadUserMcpServers } from './userMcpServers'
import type {
  CanUseTool,
  PermissionMode,
  PermissionResult,
  Query,
  SDKMessage,
  SDKUserMessage
} from '@anthropic-ai/claude-agent-sdk'

// Chat-mode backend: drive claude through the Claude Agent SDK (`query`) instead
// of a one-shot `claude -p`. The SDK is bidirectional — its `canUseTool` callback
// lets us surface permission prompts, AskUserQuestion, and plan approval to the
// renderer and answer them — which one-shot stdout parsing could never do.
//
// Streaming-input mode: ONE long-lived query per session, fed user turns through
// an async-generator input queue. Keeping the query alive (vs. a fresh query per
// turn) is what unlocks the SDK's live control methods — graceful interrupt that
// leaves the stream steerable, and mid-turn setModel / setPermissionMode — none of
// which a single-shot query exposes. The consume loop runs for the session's whole
// life; each `result` message is a turn boundary (emit done + turn diff there).
// This is the alternate backend to the node-pty terminal — same agent, structured
// events + interactive control instead of a raw TUI.

interface PendingPermission {
  resolve: (r: PermissionResult) => void
  toolName: string
  input: Record<string, unknown>
  /** The emitted permission_request payload, retained so a pane that remounts
   *  after missing the live event can rehydrate the card. */
  request: PermissionRequestEvent
}
// Per-turn scratch, held on the session while a turn is in flight.
interface ActiveTurn {
  turnId?: string
  checkpointKey: string
  cwd: string
  ctx: TurnCtx
  /** The turn's assistant prose, accumulated from the stream so the sidebar can say
   *  how it ended. Only the first line is ever shown, but deltas arrive mid-word so
   *  the whole thing has to be joined before it can be split. */
  text: string
}
interface Session {
  query: Query
  pending: Map<string, PendingPermission>
  /** Push the next user turn into the query's input stream. */
  push: (msg: SDKUserMessage) => void
  /** Close the input stream, ending the query (app quit / session teardown). */
  close: () => void
  sessionId?: string
  activeTurn: ActiveTurn | null
  /** Authoritative replace-set from Claude's background_tasks_changed event. */
  backgroundTasks: ClaudeBackgroundTask[]
}
const sessions = new Map<string, Session>()
// In-flight startSession promises, keyed by chatId. Reserved synchronously so two
// turns racing for a not-yet-built session don't each spin up a query (the loser's
// would be orphaned — never in `sessions`, unreachable by interrupt/kill).
const starting = new Map<string, Promise<Session>>()

async function getOrStartSession(
  chatId: string,
  cwd: string,
  resumeId?: string,
  opts?: { model?: string; effort?: string; permissionMode?: string; newSession?: boolean }
): Promise<Session> {
  const live = sessions.get(chatId)
  if (live) return live
  const inflight = starting.get(chatId)
  if (inflight) return inflight
  const p = startSession(chatId, cwd, resumeId, opts)
  starting.set(chatId, p)
  try {
    return await p
  } finally {
    starting.delete(chatId)
  }
}

// An async iterable the SDK pulls user turns from, plus imperative push/close. The
// generator parks on a promise when the buffer drains and resumes when push/close
// wakes it — so the query stays open across idle time between turns.
function createInputStream(): {
  stream: AsyncGenerator<SDKUserMessage>
  push: (msg: SDKUserMessage) => void
  close: () => void
} {
  const buffer: SDKUserMessage[] = []
  let wake: (() => void) | null = null
  let closed = false
  const stream = (async function* (): AsyncGenerator<SDKUserMessage> {
    while (true) {
      while (buffer.length) yield buffer.shift() as SDKUserMessage
      if (closed) return
      await new Promise<void>((resolve) => {
        wake = resolve
      })
    }
  })()
  return {
    stream,
    push(msg) {
      buffer.push(msg)
      wake?.()
      wake = null
    },
    close() {
      closed = true
      wake?.()
      wake = null
    }
  }
}

function userTurn(text: string): SDKUserMessage {
  return {
    type: 'user',
    message: { role: 'user', content: text },
    parent_tool_use_id: null
  } as SDKUserMessage
}

function emit(chatId: string, event: ChatEvent): void {
  for (const w of BrowserWindow.getAllWindows())
    w.webContents.send(IPC.chat.event, { chatId, event })
}

const EFFORT_LEVELS = new Set(['low', 'medium', 'high', 'xhigh', 'max'])
/** Map a composer effort value → SDK query options (subscription-served; no API billing).
 *  '' → model default; 'off' → thinking disabled; a level → adaptive thinking at that effort. */
function reasoningOptions(effort?: string): {
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max'
  thinking?: { type: 'adaptive' } | { type: 'disabled' }
} {
  if (!effort) return {}
  if (effort === 'off') return { thinking: { type: 'disabled' } }
  if (EFFORT_LEVELS.has(effort))
    return {
      effort: effort as 'low' | 'medium' | 'high' | 'xhigh' | 'max',
      thinking: { type: 'adaptive' }
    }
  return {}
}

// Broadcast a session's live agent state, keyed by its claude sessionId, so the
// sidebar reflects working/blocked/idle WITHOUT a mounted pane. (A pane, when open,
// reports the same via its own event stream — this just closes the background gap.)
function emitStatus(chatId: string, state: AgentState, note?: string): void {
  const sessionId = sessions.get(chatId)?.sessionId ?? chatId
  for (const w of BrowserWindow.getAllWindows())
    w.webContents.send(IPC.chat.status, { sessionId, state, note })
}

/** One line, collapsed and clipped — the sidebar row is ~200px and a note that wraps
 *  or carries a newline would break the row's height, not just look untidy. */
function oneLine(text: string, max = 90): string {
  const line =
    text
      .trim()
      .split('\n')
      .find((l) => l.trim().length > 0) ?? ''
  const clean = line.trim().replace(/\s+/g, ' ')
  return clean.length > max ? clean.slice(0, max - 1).trimEnd() + '…' : clean
}

/** What the session is waiting on, phrased as the thing it wants to do. */
function permissionNote(
  toolName: string,
  title: string | undefined,
  input: Record<string, unknown>,
  questions?: AskQuestion[]
): string {
  // A question outranks the tool name: its text IS the ask, where "AskUserQuestion"
  // is the mechanism and tells you nothing.
  if (questions?.length) return oneLine(questions[0].question || questions[0].header)
  const cmd = typeof input.command === 'string' ? input.command : null
  if (cmd) return oneLine(`Run: ${cmd}`)
  const file = typeof input.file_path === 'string' ? input.file_path : null
  if (file) return oneLine(`${toolName}: ${file.split('/').slice(-2).join('/')}`)
  return oneLine(title || toolName)
}

/** 28_700 → "28.7k". The terminal's own shortening for the working line. */
function tokens(n: number): string {
  if (n < 1000) return String(n)
  const k = n / 1000
  return `${k < 100 ? k.toFixed(1) : Math.round(k)}k`
}

// Seen, considered, and deliberately not shown — so the log below stays a list of
// things nobody has looked at yet.
const IGNORED = new Set(['hook_started', 'hook_progress', 'mirror_error'])

/** First non-empty line, clipped — hook output can be a page of it. */
function firstLine(text: string, max = 120): string {
  const line =
    (text ?? '')
      .split('\n')
      .find((l) => l.trim())
      ?.trim() ?? ''
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

// Every SDK message type this switch doesn't name is invisible to the pane — which
// is how a three-minute retry storm went unnoticed for months. New message types
// ship with the CLI, so say so once per type rather than dropping them in silence.
const seenUnhandled = new Set<string>()
function unhandled(msg: SDKMessage): void {
  const key = `${msg.type}${'subtype' in msg && msg.subtype ? `/${msg.subtype}` : ''}`
  if (seenUnhandled.has(key)) return
  seenUnhandled.add(key)
  console.log(`[chat] unhandled SDK message: ${key}`)
}

// Where an edit's hunk starts in the file, so the chat diff can carry real line-number
// gutters the way the terminal does. The terminal has this for free because the CLI
// holds the file; the renderer has neither the file nor disk access, and the Edit tool
// result is a bare "has been updated successfully" with no offsets in it. Main does
// have the file — and at THIS moment, before the edit is applied, it still contains
// `old_string`, so its position is the answer.
//
// Read synchronously and only for edit tools: it runs once per edit call, on a file
// the agent is about to rewrite (so it is in the page cache), and making it async would
// reorder tool_use events against the stream.
function hunkStartLine(name: string, file: string | undefined, input: unknown): number | undefined {
  if (!file || (name !== 'Edit' && name !== 'MultiEdit' && name !== 'Write')) return undefined
  const inp = (input ?? {}) as { old_string?: unknown; edits?: { old_string?: unknown }[] }
  const first = name === 'MultiEdit' ? inp.edits?.[0]?.old_string : inp.old_string
  // A Write creates or replaces the whole file: the hunk is the file.
  if (name === 'Write') return 1
  if (typeof first !== 'string' || !first) return undefined
  try {
    const body = readFileSync(file, 'utf8')
    const at = body.indexOf(first)
    // Edit requires old_string to be unique, so a second hit means the file moved on
    // (a queued edit already applied). Better no gutters than wrong ones.
    if (at < 0 || body.indexOf(first, at + 1) >= 0) return undefined
    return body.slice(0, at).split('\n').length
  } catch {
    return undefined
  }
}

/** "529 Overloaded" / "rate limit" / "connection error" — the terminal's phrasing. */
function retryLabel(status: number | null, error: string): string {
  const word = error.replace(/_/g, ' ')
  const named = word.charAt(0).toUpperCase() + word.slice(1)
  return status ? `${status} ${named}` : `${named} (no response)`
}

function toText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content))
    return content
      .map((c) => (typeof c === 'string' ? c : ((c as { text?: string })?.text ?? '')))
      .join('')
  return JSON.stringify(content)
}

// AskUserQuestion's input carries the choices; normalize them for the renderer.
function parseQuestions(input: Record<string, unknown>): AskQuestion[] | undefined {
  const raw = Array.isArray(input.questions) ? (input.questions as Record<string, unknown>[]) : null
  if (!raw) return undefined
  return raw.map((q, i) => ({
    id: typeof q.question === 'string' && q.question ? q.question : `q-${i}`,
    header: typeof q.header === 'string' ? q.header : `Question ${i + 1}`,
    question: typeof q.question === 'string' ? q.question : '',
    options: Array.isArray(q.options)
      ? (q.options as Record<string, unknown>[]).map((o) => ({
          label: typeof o.label === 'string' ? o.label : '',
          description: typeof o.description === 'string' ? o.description : ''
        }))
      : [],
    multiSelect: q.multiSelect === true
  }))
}

// Per-turn scratch: the running context size, tracked from assistant-message
// usage (the result's usage is CUMULATIVE across the turn's API round-trips, so
// summing it over-counts wildly — a multi-tool turn would exceed 100%).
interface TurnCtx {
  contextTokens?: number
  /** Output tokens from assistant messages already finished this turn. The live
   *  count is this plus the in-flight message's delta usage — a turn is several API
   *  round-trips and each one's usage restarts at zero. */
  outputTokens?: number
  /** Absolute file paths the turn's tools touched — scopes the turn-end
   *  checkpoint to only the repos actually edited, not every repo under cwd. */
  touched: Set<string>
}

// A turn that dies on an API error should still end with a terminal `result`, but
// when it doesn't the turn stays open: the composer never unlocks and the only way
// out is closing the session. Give the result a few seconds, then force the turn
// closed — same shape as the interrupt watchdog. A result that does arrive clears
// activeTurn first, so this is a no-op on the normal path.
const ERROR_SETTLE_MS = 8000
function armErrorWatchdog(chatId: string): void {
  const session = sessions.get(chatId)
  const turn = session?.activeTurn
  if (!session || !turn) return
  setTimeout(() => {
    if (sessions.get(chatId) === session && session.activeTurn === turn)
      void endTurn(chatId, session)
  }, ERROR_SETTLE_MS)
}

function handleMessage(chatId: string, msg: SDKMessage, ctx: TurnCtx): void {
  switch (msg.type) {
    case 'system':
      if (msg.subtype === 'init')
        emit(chatId, {
          kind: 'session',
          sessionId: msg.session_id,
          model: msg.model,
          // The SDK advertises its available slash commands (built-ins + custom
          // .claude/commands + skills) in the init message — surface them for the
          // composer's "/" menu.
          slashCommands: msg.slash_commands,
          // MCP servers + their connection state at init, for the status widget.
          mcpServers: msg.mcp_servers
        })
      // A retryable API failure (529, rate limit, dropped connection). The CLI
      // handles the backoff itself and only says so through these frames — they
      // are NOT part of any assistant message, so without this branch a three-
      // minute retry storm is invisible to the pane.
      else if (msg.subtype === 'api_retry') {
        const label = retryLabel(msg.error_status, msg.error)
        emit(chatId, {
          kind: 'api_retry',
          attempt: msg.attempt,
          maxRetries: msg.max_retries,
          delayMs: msg.retry_delay_ms,
          status: msg.error_status,
          error: label
        })
        // The sidebar has no timeline to read, so give it the reason in its note.
        emitStatus(chatId, 'working', `${label} · retrying ${msg.attempt}/${msg.max_retries}`)
      }
      // Everything below is a message ABOUT the run that the terminal renders inline
      // and the pane used to drop on the floor.
      else if (msg.subtype === 'thinking_tokens')
        emit(chatId, { kind: 'usage', thinkingTokens: msg.estimated_tokens })
      else if (msg.subtype === 'informational')
        emit(chatId, { kind: 'notice', level: msg.level, text: msg.content })
      else if (msg.subtype === 'notification')
        emit(chatId, {
          kind: 'notice',
          level: msg.priority === 'high' || msg.priority === 'immediate' ? 'warning' : 'notice',
          text: msg.text
        })
      else if (msg.subtype === 'background_tasks_changed') {
        const tasks = msg.tasks
          .filter((task) => !task.ambient)
          .map((task) => ({
            taskId: task.task_id,
            taskType: task.task_type,
            description: task.description
          }))
        const session = sessions.get(chatId)
        if (session) session.backgroundTasks = tasks
        emit(chatId, { kind: 'background_tasks_changed', tasks })
        if (tasks.length)
          emitStatus(
            chatId,
            'working',
            `Waiting for ${tasks.length} background task${tasks.length === 1 ? '' : 's'}`
          )
        else if (session?.pending.size) emitStatus(chatId, 'blocked')
        else emitStatus(chatId, session?.activeTurn ? 'working' : 'idle')
      } else if (msg.subtype === 'permission_denied')
        emit(chatId, {
          kind: 'notice',
          level: 'warning',
          // The classifier's own words when it has any — "auto mode denied this" with
          // no reason is the part that makes an auto-denied turn baffling.
          text: `Denied: ${msg.tool_name}${msg.decision_reason ? ` — ${msg.decision_reason}` : ''}${
            msg.decision_reason_type ? ` (${msg.decision_reason_type})` : ''
          }`
        })
      else if (msg.subtype === 'compact_boundary')
        emit(chatId, {
          kind: 'notice',
          level: 'notice',
          text: `Compacted context (${msg.compact_metadata.trigger}): ${tokens(
            msg.compact_metadata.pre_tokens
          )} → ${tokens(msg.compact_metadata.post_tokens ?? 0)}`
        })
      else if (msg.subtype === 'model_refusal_fallback')
        emit(chatId, {
          kind: 'notice',
          level: 'warning',
          text: `${msg.original_model} refused this turn — retried on ${msg.fallback_model}`
        })
      // A local slash command's output (/usage, /cost…) is assistant-style text in the
      // terminal. The composer can run these, so its answer belongs in the transcript.
      else if (msg.subtype === 'local_command_output')
        emit(chatId, { kind: 'assistant_text', text: msg.content })
      else if (msg.subtype === 'status') {
        if (msg.compact_error)
          emit(chatId, {
            kind: 'notice',
            level: 'warning',
            text: `Compaction failed: ${msg.compact_error}`
          })
        // Compaction takes a while and streams nothing; the boundary message that
        // follows carries the numbers. 'requesting' fires on every API call — noise.
        else if (msg.status === 'compacting')
          emit(chatId, { kind: 'notice', level: 'notice', text: 'Compacting context…' })
      }
      // A hook that failed is worth a line — it silently changed what the agent saw
      // or did. A hook that worked is not: the formatter runs on every edit.
      else if (msg.subtype === 'hook_response') {
        if (msg.outcome === 'error' || (msg.exit_code ?? 0) > 1)
          emit(chatId, {
            kind: 'notice',
            level: 'warning',
            text: `Hook ${msg.hook_name} (${msg.hook_event}) failed${
              msg.exit_code ? ` with exit ${msg.exit_code}` : ''
            }${firstLine(msg.stderr || msg.output) ? `: ${firstLine(msg.stderr || msg.output)}` : ''}`
          })
      } else if (!IGNORED.has(msg.subtype)) unhandled(msg)
      break

    case 'stream_event': {
      // Token-by-token text + thinking (streamed so thinking lands before text).
      // NOTE: these emit with no parent_tool_use_id gate, which is only safe
      // because we DON'T set `forwardSubagentText` — so subagent text/thinking is
      // suppressed and only its tool_use/tool_result blocks arrive (contiguously,
      // which the timeline's subagent nesting relies on). Enabling that option
      // would leak subagent prose into the transcript AND break the nesting.
      const ev = msg.event
      // The turn's running output count. Only content_block_delta was ever read here,
      // so the "↓ 28.7k tokens" the terminal shows had no source in the pane.
      if (ev.type === 'message_delta') {
        const out = (ev.usage as { output_tokens?: number | null } | undefined)?.output_tokens
        if (typeof out === 'number')
          emit(chatId, { kind: 'usage', outputTokens: (ctx.outputTokens ?? 0) + out })
      }
      if (ev.type === 'content_block_delta') {
        if (ev.delta.type === 'text_delta' && ev.delta.text) {
          emit(chatId, { kind: 'assistant_text', text: ev.delta.text })
          const t = sessions.get(chatId)?.activeTurn
          // Capped: only the opening line is ever rendered, and a long turn would
          // otherwise hold its entire prose in memory for one sidebar row.
          if (t && t.text.length < 400) t.text += ev.delta.text
        } else if (ev.delta.type === 'thinking_delta' && ev.delta.thinking)
          emit(chatId, { kind: 'thinking', text: ev.delta.thinking })
      }
      break
    }

    case 'assistant': {
      // The context size after this call = its total input (fresh + cached). The
      // last such value in the turn is the real "context used".
      const au = msg.message.usage as
        | {
            input_tokens?: number
            cache_read_input_tokens?: number
            cache_creation_input_tokens?: number
          }
        | undefined
      const outDone = (msg.message.usage as { output_tokens?: number } | undefined)?.output_tokens
      if (typeof outDone === 'number') ctx.outputTokens = (ctx.outputTokens ?? 0) + outDone
      if (au)
        ctx.contextTokens =
          (au.input_tokens ?? 0) +
          (au.cache_read_input_tokens ?? 0) +
          (au.cache_creation_input_tokens ?? 0)
      // Synthetic assistant messages are built by the CLI, not the model — an
      // exhausted-retry "API Error: 529 Overloaded" notice, a refusal fallback.
      // They never stream deltas, so the text-only path below (which assumes
      // stream_event already carried the prose) dropped them entirely: the turn
      // ended with the pane showing nothing at all.
      const synthetic = msg.message.model === '<synthetic>' || !!msg.error
      // Text already streamed via stream_event; emit only the tool calls here.
      for (const block of msg.message.content) {
        if (synthetic && typeof block === 'object' && block.type === 'text' && block.text) {
          // An error notice reads as a failure row; any other synthetic text is
          // still Claude talking, so it stays prose.
          if (msg.error || /^api error/i.test(block.text)) {
            emit(chatId, { kind: 'error', message: block.text })
            armErrorWatchdog(chatId)
          } else emit(chatId, { kind: 'assistant_text', text: block.text })
          continue
        }
        if (typeof block === 'object' && block.type === 'tool_use') {
          // ExitPlanMode / AskUserQuestion are surfaced as interactive cards via
          // canUseTool, not as tool rows — skip their duplicate timeline bubble.
          if (block.name === 'ExitPlanMode' || block.name === 'AskUserQuestion') continue
          if (block.name.endsWith('present_artifact')) {
            const artifact = block.input as Record<string, unknown>
            if (typeof artifact.uri === 'string' && typeof artifact.title === 'string') {
              emit(chatId, {
                kind: 'artifact',
                artifact: {
                  id: block.id,
                  title: artifact.title,
                  uri: artifact.uri,
                  kind: String(artifact.kind ?? 'file') as import('@shared/types').ArtifactKind,
                  description:
                    typeof artifact.description === 'string' ? artifact.description : undefined,
                  mimeType: typeof artifact.mimeType === 'string' ? artifact.mimeType : undefined
                }
              })
            }
            continue
          }
          const inp = block.input as { file_path?: unknown; path?: unknown } | undefined
          const fp = typeof inp?.file_path === 'string' ? inp.file_path : undefined
          const p = typeof inp?.path === 'string' ? inp.path : undefined
          if (fp) ctx.touched.add(fp)
          else if (p) ctx.touched.add(p)
          emit(chatId, {
            kind: 'tool_use',
            id: block.id,
            name: block.name,
            input: block.input,
            // Set when this tool call is from a subagent — the parent Agent tool's
            // id, so the UI can nest it under that subagent.
            parentToolUseId: msg.parent_tool_use_id ?? null,
            startLine: hunkStartLine(block.name, fp, block.input)
          })
        }
      }
      break
    }

    case 'user': {
      const content = msg.message.content
      if (Array.isArray(content))
        for (const block of content) {
          if (typeof block === 'object' && block.type === 'tool_result')
            emit(chatId, {
              kind: 'tool_result',
              toolUseId: block.tool_use_id,
              content: toText(block.content),
              isError: !!block.is_error
            })
        }
      break
    }

    case 'result': {
      // Use the turn's last assistant-message context, not the result's summed
      // usage (which double-counts every tool round-trip).
      const contextTokens = ctx.contextTokens
      const contextWindow = msg.modelUsage
        ? Object.values(msg.modelUsage)[0]?.contextWindow
        : undefined
      // An errored turn carries its reason here and nowhere else. The result event
      // itself renders no row, so without this the turn just stops.
      if (msg.subtype !== 'success')
        for (const line of msg.errors ?? [])
          if (line.trim()) emit(chatId, { kind: 'error', message: line })
      emit(chatId, {
        kind: 'result',
        text: msg.subtype === 'success' ? msg.result : '',
        isError: msg.is_error,
        costUsd: msg.total_cost_usd,
        contextTokens,
        contextWindow
      })
      break
    }

    // A subagent's own API retries. Its prose never reaches this stream, so a
    // subagent stuck in a 529 loop showed only as an Agent row that never finished.
    case 'tool_progress': {
      const r = msg.subagent_retry
      if (r)
        emit(chatId, {
          kind: 'api_retry',
          attempt: r.attempt,
          maxRetries: r.max_retries,
          delayMs: r.retry_delay_ms,
          status: r.error_status,
          error: retryLabel(r.error_status, r.error_category),
          source: msg.subagent_type || msg.tool_name
        })
      break
    }

    case 'rate_limit_event': {
      const info = msg.rate_limit_info
      if (info.status !== 'allowed')
        emit(chatId, { kind: 'notice', level: 'warning', text: rateLimitText(info) })
      break
    }

    case 'prompt_suggestion':
      emit(chatId, { kind: 'notice', level: 'suggestion', text: msg.suggestion })
      break

    default:
      unhandled(msg)
  }
}

/** "Approaching your five-hour limit (92% used)" — plain, and only when it matters. */
function rateLimitText(info: {
  status: string
  rateLimitType?: string
  utilization?: number
  resetsAt?: number
}): string {
  const window = (info.rateLimitType ?? 'usage').replace(/_/g, ' ')
  const pct = typeof info.utilization === 'number' ? ` (${Math.round(info.utilization)}% used)` : ''
  const resets = info.resetsAt
    ? ` · resets ${new Date(info.resetsAt * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
    : ''
  return info.status === 'rejected'
    ? `Rate limit reached on your ${window} limit${resets}`
    : `Approaching your ${window} limit${pct}${resets}`
}

export async function sendChatTurn(
  chatId: string,
  cwd: string,
  text: string,
  resumeId?: string,
  opts?: {
    model?: string
    effort?: string
    permissionMode?: string
    turnId?: string
    checkpointKey?: string
    newSession?: boolean
  }
): Promise<void> {
  // Reuse the live streaming query for this session if one exists; else start it.
  const session = await getOrStartSession(chatId, cwd, resumeId, opts)

  // Checkpoint the pre-turn state so the turn's changed-files card diffs exactly
  // what THIS turn changed (best-effort — never block the turn on git).
  const checkpointKey = opts?.checkpointKey || session.sessionId || resumeId || chatId
  if (opts?.turnId) {
    try {
      await checkpointService.captureBaseline(checkpointKey, cwd, opts.turnId)
    } catch {
      /* checkpoint capture is best-effort */
    }
  }
  // Mark the turn active BEFORE feeding input, so the consume loop attributes the
  // turn's messages (context, touched files) to it.
  session.activeTurn = {
    turnId: opts?.turnId,
    checkpointKey,
    cwd,
    ctx: { touched: new Set() },
    text: ''
  }
  session.push(userTurn(text))
  emitStatus(chatId, 'working')
}

let modelCatalog: AgentModelOption[] | null = null

export async function claudeUsage(): Promise<unknown> {
  const live = sessions.values().next().value as Session | undefined
  const input = createInputStream()
  const q = live?.query ?? (await import('@anthropic-ai/claude-agent-sdk')).query({
    prompt: input.stream,
    options: { persistSession: false, tools: [], mcpServers: {}, settingSources: [] }
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const usage = q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET
    if (typeof usage !== 'function') throw new Error('This Claude SDK does not expose plan usage.')
    return await Promise.race([
      usage.call(q, { skipBehaviors: true }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Claude usage request timed out.')), 20_000)
      })
    ])
  } finally {
    clearTimeout(timer)
    input.close()
    if (!live) q.close()
  }
}

// The composer's model list, read from the SDK instead of a hardcoded array so a newly
// released model shows up without editing this repo. supportedModels() is a control
// request, and those only exist on a live streaming query — hence the throwaway session,
// which is torn down in the finally. Cached: the catalog can't change while we're running,
// and spawning a CLI process every time the picker opens would be wasteful.
export async function claudeModels(): Promise<AgentModelOption[]> {
  if (modelCatalog) return modelCatalog
  const { query } = await import('@anthropic-ai/claude-agent-sdk')
  const input = createInputStream()
  const q = query({ prompt: input.stream, options: { permissionMode: 'default' } })
  try {
    const models = await q.supportedModels()
    const mapped: AgentModelOption[] = models.map((m) => ({
      value: m.value,
      label: m.displayName || m.value,
      description: m.description || undefined,
      efforts: m.supportsEffort ? (m.supportedEffortLevels ?? []) : [],
      serviceTiers: []
    }))
    // Only cache a real answer — an empty list means the call half-failed, and caching
    // that would leave the picker permanently empty until the app restarts.
    if (mapped.length) modelCatalog = mapped
    return mapped
  } catch (error) {
    console.warn('[claude] supportedModels failed; composer falls back to its static list', error)
    return []
  } finally {
    void q.interrupt().catch(() => {})
    input.close()
  }
}

// Create the persistent query for a session and start its consume loop. The loop
// lives as long as the query does (many turns); each `result` closes out a turn.
async function startSession(
  chatId: string,
  cwd: string,
  resumeId?: string,
  opts?: { model?: string; effort?: string; permissionMode?: string; newSession?: boolean }
): Promise<Session> {
  const { query } = await import('@anthropic-ai/claude-agent-sdk')
  const pending = new Map<string, PendingPermission>()
  const input = createInputStream()

  // The agent asks to run a tool → surface it to the renderer and block on the
  // user's decision (unless bypassPermissions, where the SDK never calls us).
  const canUseTool: CanUseTool = (toolName, toolInput, options) => {
    const requestId = options.requestId || randomUUID()
    const questions = toolName === 'AskUserQuestion' ? parseQuestions(toolInput) : undefined
    // Retain the full payload on the pending entry so a pane remounting after the
    // live event fired (a background session) can rehydrate this exact card.
    const request: PermissionRequestEvent = {
      kind: 'permission_request',
      requestId,
      toolName,
      title: options.title,
      input: toolInput,
      questions
    }
    emit(chatId, request)
    emitStatus(chatId, 'blocked', permissionNote(toolName, options.title, toolInput, questions))
    return new Promise<PermissionResult>((resolve) => {
      pending.set(requestId, { resolve, toolName, input: toolInput, request })
      options.signal.addEventListener(
        'abort',
        () => {
          if (pending.delete(requestId)) resolve({ behavior: 'deny', message: 'Interrupted.' })
        },
        { once: true }
      )
    })
  }

  const permissionMode = (opts?.permissionMode as PermissionMode) || 'default'
  const q: Query = query({
    prompt: input.stream,
    options: {
      cwd,
      ...(opts?.model ? { model: opts.model } : {}),
      // Reasoning effort (subscription-served, no separate API billing): 'off' disables
      // extended thinking; a level enables adaptive thinking at that effort. Empty leaves
      // the model's default. Applied at query construction (takes effect for the session).
      ...reasoningOptions(opts?.effort),
      // A new session's id isn't on disk yet — pin it via sessionId (create), not
      // resume (which errors). Established sessions resume. (SDK: sessionId and
      // resume are mutually exclusive.)
      ...(resumeId ? (opts?.newSession ? { sessionId: resumeId } : { resume: resumeId }) : {}),
      permissionMode,
      ...(permissionMode === 'bypassPermissions' ? { allowDangerouslySkipPermissions: true } : {}),
      includePartialMessages: true,
      canUseTool,
      systemPrompt: {
        type: 'preset',
        preset: 'claude_code',
        append: [
          'WUPHFtree owns this session’s dev servers. Reuse the managed stack. Do not start, stop, or restart servers from the shell unless the user explicitly asks.',
          'To open the local app, call mcp__wuphftree__open_preview. WUPHFtree resolves the managed preview URL and loads it in this session’s Browser tab. The tool acknowledges the request while WUPHFtree opens the page.',
          'Use the agent-browser MCP tools for the WUPHFtree Browser tab. After requesting the preview, call browser_snapshot to inspect the current page. If it is still loading, check again before interacting. If WUPHFtree reports a preview error, report it without guessing a URL or port.',
          'Use browser_click and browser_type to interact, browser_screenshot to capture the page, and browser_navigate when you have an explicit destination URL.'
        ].join('\n')
      },
      settingSources: ['user', 'project', 'local'],
      // The user's own MCP servers (from ~/.claude.json — the CLI's "User MCPs")
      // plus WUPHFtree's cockpit tools. settingSources doesn't cover ~/.claude.json and
      // this option REPLACES (not merges), so we load the user's servers ourselves
      // to reach terminal parity. wuphftree goes last so a user server can't shadow it.
      mcpServers: { ...loadUserMcpServers(cwd), wuphftree: createWuphftreeToolServer(resumeId) },
      // Safety gate: hard-block destructive shell commands regardless of mode.
      hooks: { PreToolUse: [{ hooks: [safetyPreToolUse] }] }
    }
  })

  const session: Session = {
    query: q,
    pending,
    push: input.push,
    close: input.close,
    sessionId: resumeId,
    activeTurn: null,
    backgroundTasks: []
  }
  sessions.set(chatId, session)

  // Long-lived consume loop: one iteration per SDK message across the whole session.
  void (async () => {
    try {
      for await (const msg of q) {
        if (msg.type === 'system' && msg.subtype === 'init') session.sessionId = msg.session_id
        // The result is the turn boundary. Make it idempotent: a duplicate/late
        // result (or one after a watchdog force-closed the turn) has no activeTurn,
        // so we ignore it rather than emit a bogus result event + a second `done`.
        if (msg.type === 'result') {
          if (!session.activeTurn) continue
          handleMessage(chatId, msg, session.activeTurn.ctx)
          await endTurn(chatId, session)
          continue
        }
        // Non-result messages only arrive inside a turn; fall back to a throwaway
        // ctx if one ever slips through between turns.
        handleMessage(chatId, msg, session.activeTurn?.ctx ?? { touched: new Set() })
      }
    } catch (err) {
      emit(chatId, { kind: 'error', message: (err as Error).message })
    } finally {
      // The query ended (input closed or fatal error) — drop the session so the
      // next turn rebuilds it (resuming from disk). If a turn was mid-flight, close
      // it out so the UI unblocks; if it died idle, no `done` is owed (nothing is
      // waiting) — emitting one could race a just-started next turn's `busy`.
      if (sessions.get(chatId) === session && session.backgroundTasks.length) {
        session.backgroundTasks = []
        emit(chatId, { kind: 'background_tasks_changed', tasks: [] })
        if (!session.activeTurn) emitStatus(chatId, 'idle')
      }
      if (session.activeTurn) await endTurn(chatId, session)
      // Identity guard: a re-opened pane may have already put a fresh session under
      // this chatId — don't delete someone else's session.
      if (sessions.get(chatId) === session) sessions.delete(chatId)
    }
  })()

  return session
}

// Close out the in-flight turn: capture its diff checkpoint and signal `done`.
async function endTurn(chatId: string, session: Session): Promise<void> {
  const turn = session.activeTurn
  session.activeTurn = null
  if (turn?.turnId) {
    try {
      const summary = await checkpointService.captureTurn(
        turn.checkpointKey,
        turn.cwd,
        turn.turnId,
        [...turn.ctx.touched]
      )
      emit(chatId, { kind: 'turn_diff', summary })
    } catch {
      /* checkpoint capture is best-effort */
    }
  }
  emit(chatId, { kind: 'done' })
  if (session.backgroundTasks.length)
    emitStatus(
      chatId,
      'working',
      `Waiting for ${session.backgroundTasks.length} background task${session.backgroundTasks.length === 1 ? '' : 's'}`
    )
  else emitStatus(chatId, 'idle', turn?.text ? oneLine(turn.text) : undefined)
}

export function currentBackgroundTasks(chatId: string): ClaudeBackgroundTask[] {
  return sessions.get(chatId)?.backgroundTasks ?? []
}

// Live model switch — takes effect on the next turn of the running session. No-op
// when no session is live; the next turn's query is built from the renderer's
// current model regardless.
export async function setChatModel(chatId: string, model: string): Promise<void> {
  const session = sessions.get(chatId)
  if (!session) return
  try {
    await session.query.setModel(model || undefined)
  } catch {
    /* control call best-effort */
  }
}

// Live permission-mode switch on the running session.
export async function setChatPermissionMode(chatId: string, mode: string): Promise<void> {
  const session = sessions.get(chatId)
  if (!session) return
  try {
    await session.query.setPermissionMode((mode || 'default') as PermissionMode)
  } catch {
    /* control call best-effort */
  }
}

// The permission_request cards a session is currently blocked on. A pane that was
// unmounted when the request fired (background session) pulls these on remount to
// rebuild the cards the live event stream skipped.
export function outstandingPermissions(chatId: string): PermissionRequestEvent[] {
  const session = sessions.get(chatId)
  if (!session) return []
  return [...session.pending.values()].map((p) => p.request)
}

// The renderer answered a permission_request — resolve the blocked canUseTool.
export function respondPermission(
  chatId: string,
  requestId: string,
  decision: ChatPermissionDecision
): void {
  const session = sessions.get(chatId)
  const p = session?.pending.get(requestId)
  if (!session || !p) return
  session.pending.delete(requestId)
  // Answered — back to working unless still blocked on another request.
  emitStatus(chatId, session.pending.size ? 'blocked' : 'working')

  if (decision.behavior === 'deny') {
    p.resolve({ behavior: 'deny', message: 'The user declined this action.' })
    return
  }
  if (p.toolName === 'AskUserQuestion' && decision.answers) {
    p.resolve({
      behavior: 'allow',
      updatedInput: { questions: p.input.questions, answers: decision.answers }
    })
    return
  }
  if (p.toolName === 'ExitPlanMode') {
    // Approving the plan exits plan mode so the agent implements it in the same turn
    // (verified: ExitPlanMode → Write follows). Which mode it lands in is the user's
    // pick, matching the terminal's plan prompt; acceptEdits remains the default so a
    // decision without a mode behaves as before.
    p.resolve({
      behavior: 'allow',
      updatedInput: p.input,
      updatedPermissions: [
        { type: 'setMode', mode: decision.mode ?? 'acceptEdits', destination: 'session' }
      ]
    })
    return
  }
  p.resolve({ behavior: 'allow', updatedInput: p.input })
}

// Send a message INTO the turn that is already running, the way typing at the terminal
// does. The CLI folds a queued user message into the live query as a `queued_command`
// attachment rather than holding it for the next turn — measured, not assumed: a push
// 6s into a three-sleep task reached the model at 8.1s and it abandoned the remaining
// sleeps, all inside one turn result.
//
// Deliberately NOT sendChatTurn. That one opens a turn: it sets activeTurn, which would
// discard the running turn's touched-file set and checkpoint key, and endTurn would then
// close out the wrong turn. Steering adds to a turn; it does not start one.
//
// Returns false when there is no live query to steer — the caller must fall back to
// queueing, or the message would be silently dropped.
export function steerChat(chatId: string, text: string): boolean {
  const session = sessions.get(chatId)
  if (!session) return false
  session.push(userTurn(text))
  return true
}

export function interruptChat(chatId: string): void {
  const session = sessions.get(chatId)
  if (!session) return
  // Deny anything waiting on the user, then gracefully interrupt the turn. Unlike an
  // AbortController, query.interrupt() leaves the streaming session alive so the next
  // turn reuses it (no --resume round-trip).
  for (const p of session.pending.values()) p.resolve({ behavior: 'deny', message: 'Interrupted.' })
  session.pending.clear()
  const interrupted = session.activeTurn
  void session.query.interrupt().catch(() => {
    /* interrupt best-effort */
  })
  // A graceful interrupt should yield a terminal `result` that closes the turn, but
  // it isn't guaranteed. Watchdog: if this exact turn is still open a few seconds
  // later, force it closed so the UI can never hang busy with the message stranded.
  if (interrupted)
    setTimeout(() => {
      if (sessions.get(chatId) === session && session.activeTurn === interrupted)
        void endTurn(chatId, session)
    }, 4000)
}

// End a single session (its pane was closed): interrupt any turn and close the
// input stream so the streaming query — and its claude subprocess — exits. Without
// this a closed chat pane would leak a running query and keep the session marked
// live in the sidebar.
export function endChat(chatId: string): void {
  const session = sessions.get(chatId)
  if (!session) return
  for (const p of session.pending.values())
    p.resolve({ behavior: 'deny', message: 'Session closed.' })
  session.pending.clear()
  void session.query.interrupt().catch(() => {})
  session.close()
  // Clear the sidebar's live state before dropping the session (after delete, the
  // sessionId is no longer resolvable from the map).
  emitStatus(chatId, 'idle')
  // Remove now so a re-open builds a fresh session; the consume loop's finally is
  // identity-guarded, so it won't clobber a replacement.
  sessions.delete(chatId)
}

export function killAllChats(): void {
  for (const session of sessions.values()) {
    for (const p of session.pending.values())
      p.resolve({ behavior: 'deny', message: 'Interrupted.' })
    void session.query.interrupt().catch(() => {})
    session.close()
  }
  sessions.clear()
}

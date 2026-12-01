import { createReadStream } from 'fs'
import { stat } from 'fs/promises'
import { createInterface } from 'readline'
import { basename } from 'path'

export interface SessionMeta {
  sessionId: string
  title: string
  cwd: string | null
  gitBranch: string | null
  startedAt: string | null
  lastActivityAt: string | null
  messageCount: number
  /** Claude Code permission mode in effect at the end of the transcript. */
  permissionMode: string | null
  /** Mid-turn RIGHT NOW, decided from the transcript rather than from output timing.
   *  A pty byte-timer can't tell a running tool from a finished turn — every pause
   *  longer than its window reads as "stopped" — which is why a session cycled
   *  working → done → idle → working while it was doing nothing but calling tools. */
  busy: boolean
  /** The pending tool is asking the USER something (a question, a plan approval), so
   *  the session is blocked on a human, not working. A terminal pane can't learn this
   *  any other way — claude's own status file only ever says idle or busy. */
  awaitingInput: boolean
  /** One line of what the session last said, or the tool it's still waiting on.
   *  Derived here rather than only from the live chat bridge so a session running in a
   *  TERMINAL pane gets the same line — and so every existing transcript has one
   *  without waiting for its next transition. */
  note: string | null
}

type JsonLine = {
  type?: string
  isMeta?: boolean
  isSidechain?: boolean
  timestamp?: string
  cwd?: string
  gitBranch?: string
  aiTitle?: string
  permissionMode?: string
  message?: { content?: unknown }
}

function extractText(content: unknown): string | null {
  if (typeof content === 'string') return content.trim() || null
  if (Array.isArray(content)) {
    for (const block of content) {
      if (block && typeof block === 'object' && (block as { type?: string }).type === 'text') {
        const text = (block as { text?: string }).text
        if (typeof text === 'string' && text.trim()) return text.trim()
      }
    }
  }
  return null
}

/** The tool calls an assistant message is making, if any. */
function toolUses(content: unknown): { name: string; input: Record<string, unknown> }[] {
  if (!Array.isArray(content)) return []
  const out: { name: string; input: Record<string, unknown> }[] = []
  for (const b of content) {
    if (!b || typeof b !== 'object') continue
    const block = b as { type?: string; name?: string; input?: unknown }
    if (block.type === 'tool_use' && typeof block.name === 'string')
      out.push({
        name: block.name,
        input:
          block.input && typeof block.input === 'object'
            ? (block.input as Record<string, unknown>)
            : {}
      })
  }
  return out
}

/** One line, collapsed and clipped — a sidebar row is ~200px, and a newline in here
 *  would change the row's height rather than merely look untidy. */
function oneLine(text: string, max = 90): string {
  const line =
    text
      .trim()
      .split('\n')
      .find((l) => l.trim().length > 0) ?? ''
  const clean = line.trim().replace(/\s+/g, ' ')
  return clean.length > max ? clean.slice(0, max - 1).trimEnd() + '…' : clean
}

/** Phrase a pending tool call as the thing the session wants to do. */
function toolNote(name: string, input: Record<string, unknown>): string {
  const cmd = typeof input.command === 'string' ? input.command : null
  if (cmd) return oneLine(`Run: ${cmd}`)
  const file = typeof input.file_path === 'string' ? input.file_path : null
  if (file) return oneLine(`${name}: ${file.split('/').slice(-2).join('/')}`)
  const q = Array.isArray(input.questions) ? (input.questions[0] as { question?: string }) : null
  if (q?.question) return oneLine(q.question)
  return oneLine(name)
}

// A user-typed entry that resolves the turn on its own. `<local-command-stdout>` is
// the CLI answering a local slash command — note we do NOT match `<command-name>`,
// because a prompt-expanding command like /ship uses the same envelope and DOES start
// a real turn; its stdout sibling is what closes the ones that don't.
const LOCAL_TURN_END = [/^\[Request interrupted/, /<local-command-stdout>/, /<bash-stdout>/]
function endsTurnLocally(text: string): boolean {
  return LOCAL_TURN_END.some((re) => re.test(text))
}

function isToolResult(content: unknown): boolean {
  return (
    Array.isArray(content) &&
    content.some(
      (b) => b && typeof b === 'object' && (b as { type?: string }).type === 'tool_result'
    )
  )
}

// Simple in-process cache so repeated reads of unchanged files are free.
// Invalidated by mtime+size; the file watcher drives re-parses on change.
// Tools whose "pending" state means a human is being waited on, not a machine.
const ASKS_THE_USER = new Set(['AskUserQuestion', 'ExitPlanMode'])

const cache = new Map<string, { mtimeMs: number; size: number; meta: SessionMeta }>()

export async function parseSessionFile(filePath: string): Promise<SessionMeta | null> {
  let st
  try {
    st = await stat(filePath)
  } catch {
    return null
  }

  const cached = cache.get(filePath)
  if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
    return cached.meta
  }

  const sessionId = basename(filePath, '.jsonl')
  let cwd: string | null = null
  let gitBranch: string | null = null
  let startedAt: string | null = null
  let lastActivityAt: string | null = null
  let aiTitle: string | null = null // last ai-title wins (titles evolve)
  let firstPrompt: string | null = null
  let messageCount = 0
  let permissionMode: string | null = null
  let lastAssistantText: string | null = null
  // A tool_use with no tool_result after it: the session is sitting on that call —
  // either waiting on you to approve it, or stopped mid-flight. Either way it's the
  // most recent thing that happened, and it's what the row should say.
  let pendingTool: { name: string; input: Record<string, unknown> } | null = null
  // The last thing that happened, so "is it mid-turn" is a state machine over the
  // transcript instead of a guess about output gaps.
  let lastEvent: 'user' | 'assistant' | 'tool_use' | 'tool_result' | null = null

  const rl = createInterface({
    input: createReadStream(filePath, { encoding: 'utf8' }),
    crlfDelay: Infinity
  })

  try {
    for await (const raw of rl) {
      const line = raw.trim()
      if (!line) continue
      let o: JsonLine
      try {
        o = JSON.parse(line)
      } catch {
        continue
      }

      if (o.timestamp) lastActivityAt = o.timestamp
      // `permission-mode` entries record a switch; user entries carry the mode in
      // effect. Either way the last one seen is the session's current mode.
      if (o.permissionMode) permissionMode = o.permissionMode

      if (o.type === 'ai-title' && o.aiTitle) {
        aiTitle = o.aiTitle
        continue
      }

      if (o.type === 'user' || o.type === 'assistant') {
        if (!o.isSidechain) messageCount++
        // Subagent chatter is deliberately excluded: its prose belongs to a nested
        // agent, not to the session you'd be clicking into.
        if (!o.isSidechain) {
          if (o.type === 'assistant') {
            const text = extractText(o.message?.content)
            if (text) {
              lastAssistantText = text
              pendingTool = null
              lastEvent = 'assistant'
            }
            const uses = toolUses(o.message?.content)
            if (uses.length) {
              pendingTool = uses[uses.length - 1]
              lastEvent = 'tool_use'
            }
          } else if (isToolResult(o.message?.content)) {
            pendingTool = null
            // A tool came back: the model has it and hasn't spoken yet, so the turn is
            // still running. This is the gap a byte-timer reads as "idle".
            lastEvent = 'tool_result'
          } else if (!o.isMeta) {
            const text = extractText(o.message?.content) ?? ''
            if (endsTurnLocally(text)) {
              // Three ways a turn ends WITHOUT the agent speaking, all of which look
              // like "the user just spoke" and would otherwise latch busy forever:
              // an ESC interrupt, and local slash commands (/model, /compact) whose
              // output is produced by the CLI without ever invoking the model.
              pendingTool = null
              lastEvent = 'assistant'
            } else {
              lastEvent = 'user'
            }
          }
        }
        if (o.type === 'user' && !o.isMeta && !o.isSidechain) {
          if (cwd === null && o.cwd) cwd = o.cwd
          if (gitBranch === null && o.gitBranch) gitBranch = o.gitBranch
          if (startedAt === null && o.timestamp) startedAt = o.timestamp
          if (firstPrompt === null) {
            const content = o.message?.content
            if (!isToolResult(content)) {
              const text = extractText(content)
              if (text) firstPrompt = text
            }
          }
        }
      }
    }
  } finally {
    rl.close()
  }

  const note = pendingTool
    ? toolNote(pendingTool.name, pendingTool.input)
    : lastAssistantText
      ? oneLine(lastAssistantText)
      : null

  // Working whenever the transcript's last word isn't the agent's: a user turn with no
  // reply yet, a tool still out, or a result the model hasn't answered. Idle only when
  // the agent spoke last and owes nothing. No clock anywhere in it.
  const busy = pendingTool !== null || lastEvent === 'user' || lastEvent === 'tool_result'
  const awaitingInput = pendingTool !== null && ASKS_THE_USER.has(pendingTool.name)

  const titleSource = aiTitle ?? firstPrompt ?? sessionId
  const title = titleSource.length > 90 ? titleSource.slice(0, 90).trimEnd() + '…' : titleSource

  const meta: SessionMeta = {
    sessionId,
    title,
    cwd,
    gitBranch,
    startedAt,
    lastActivityAt,
    messageCount,
    permissionMode,
    busy,
    awaitingInput,
    note
  }

  cache.set(filePath, { mtimeMs: st.mtimeMs, size: st.size, meta })
  return meta
}

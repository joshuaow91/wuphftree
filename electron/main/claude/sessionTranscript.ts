import { createReadStream } from 'fs'
import { createInterface } from 'readline'
import type { TranscriptItem } from '@shared/types'
import { findClaudeSessionFile } from './sessionFile'

interface Block {
  type?: string
  text?: string
  id?: string
  name?: string
  input?: unknown
  tool_use_id?: string
  content?: unknown
  is_error?: boolean
}

function blockText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content))
    return content.map((b) => (typeof b === 'string' ? b : ((b as Block)?.text ?? ''))).join('')
  return ''
}

// Replay a session's transcript into chat items (user/assistant text + tool
// calls), so switching a session to chat mode shows its full prior conversation.
// The JSONL uses the same message/content-block shape as the stream-json output.
export async function getSessionTranscript(sessionId: string): Promise<TranscriptItem[]> {
  const file = findClaudeSessionFile(sessionId)
  if (!file) return []

  const items: TranscriptItem[] = []
  const rl = createInterface({ input: createReadStream(file, { encoding: 'utf8' }) })
  for await (const line of rl) {
    if (!line.trim()) continue
    let e: {
      type?: string
      subtype?: string
      isMeta?: boolean
      isSidechain?: boolean
      isApiErrorMessage?: boolean
      message?: { role?: string; content?: unknown; model?: string }
      retryAttempt?: number
      maxRetries?: number
      retryInMs?: number
      error?: { status?: number | null; formatted?: string }
    }
    try {
      e = JSON.parse(line)
    } catch {
      continue
    }
    if (e.isMeta || e.isSidechain) continue
    // The CLI logs each retryable API failure as its own system record (the wire
    // stream calls the same thing api_retry). Replaying them is what makes a pane
    // opened after the storm show the same reason the terminal did.
    if (e.type === 'system' && e.subtype === 'api_error') {
      items.push({
        role: 'api_retry',
        attempt: e.retryAttempt ?? 0,
        maxRetries: e.maxRetries ?? 0,
        delayMs: e.retryInMs ?? 0,
        status: e.error?.status ?? null,
        error: e.error?.formatted || 'API error'
      })
      continue
    }
    const content = e.message?.content
    const blocks: Block[] = Array.isArray(content)
      ? (content as Block[])
      : typeof content === 'string'
        ? [{ type: 'text', text: content }]
        : []

    if (e.type === 'user') {
      // A user line is either a typed prompt (text) or tool results from a tool run.
      const toolResults = blocks.filter((b) => b.type === 'tool_result')
      if (toolResults.length) {
        for (const b of toolResults)
          items.push({
            role: 'tool_result',
            toolUseId: b.tool_use_id ?? '',
            content: blockText(b.content),
            isError: !!b.is_error
          })
      } else {
        const text = blockText(blocks.filter((b) => b.type === 'text' || typeof b === 'string'))
        if (text.trim()) items.push({ role: 'user', text })
      }
    } else if (e.type === 'assistant') {
      // An exhausted-retry notice is written as an ordinary assistant record, so
      // replaying it as prose made the failure read as something Claude said.
      const failed = e.isApiErrorMessage === true
      for (const b of blocks) {
        if (b.type === 'text' && b.text)
          items.push(failed ? { role: 'error', text: b.text } : { role: 'assistant', text: b.text })
        else if (b.type === 'tool_use')
          items.push({ role: 'tool_use', id: b.id ?? '', name: b.name ?? '', input: b.input })
      }
    }
  }
  return items
}

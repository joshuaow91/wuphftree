import { useEffect, useState } from 'react'
import type { Attachment } from '../chat/attachments'

// Composer follow-ups queued while a turn runs (the "pills"). Switching session
// tabs unmounts the inactive pane, so a queue held in the pane's useState would be
// lost on return — this module-level store keyed by sessionId survives the unmount.
// Ephemeral by design (mirrors openSessions.ts): it's live turn state, not a
// durable preference, so a reset on app restart is fine.

export interface QueuedMessage {
  id?: string
  text: string
  attachments: Attachment[]
}

// Shared stable reference for the empty case so a session with no queue doesn't
// hand out a fresh [] each render (would defeat downstream memoization).
const EMPTY: QueuedMessage[] = []

const store = new Map<string, QueuedMessage[]>() // sessionId -> queue
const subs = new Map<string, Set<() => void>>() // sessionId -> subscribers

function emit(sessionId: string): void {
  subs.get(sessionId)?.forEach((cb) => cb())
}

export const queuedMessages = {
  get: (sessionId: string): QueuedMessage[] => store.get(sessionId) ?? EMPTY,
  set(sessionId: string, next: QueuedMessage[]): void {
    if (next.length) store.set(sessionId, next)
    else store.delete(sessionId)
    emit(sessionId)
  },
  update(sessionId: string, fn: (q: QueuedMessage[]) => QueuedMessage[]): void {
    this.set(sessionId, fn(this.get(sessionId)))
  }
}

/** Subscribe to a session's queued messages (re-renders on change). */
export function useQueuedMessages(sessionId: string): QueuedMessage[] {
  const [, force] = useState(0)
  useEffect(() => {
    const cb = (): void => force((n) => n + 1)
    let set = subs.get(sessionId)
    if (!set) subs.set(sessionId, (set = new Set()))
    set.add(cb)
    return () => {
      set.delete(cb)
      if (!set.size) subs.delete(sessionId)
    }
  }, [sessionId])
  return queuedMessages.get(sessionId)
}

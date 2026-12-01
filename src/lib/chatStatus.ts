import { useSyncExternalStore } from 'react'
import type { AgentState } from '@shared/types'
import { sessionAlerts } from './sessionAlerts'

// Live chat-session state pushed from main (see ChatSession.emitStatus), keyed by
// claude sessionId. Unlike the pane-level status store, this reflects a session's
// working/blocked/idle even when NO pane is mounted — so the sidebar shows the true
// state of a session running in a backgrounded tab without you clicking into it.

const STORAGE_KEY = 'wuphftree-chat-status-v1'
type SavedStatus = { states: Record<string, AgentState>; notes: Record<string, string> }
function loadSaved(): SavedStatus {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Partial<SavedStatus>
    return { states: parsed.states ?? {}, notes: parsed.notes ?? {} }
  } catch {
    return { states: {}, notes: {} }
  }
}
const saved = loadSaved()
const states = new Map<string, AgentState>(Object.entries(saved.states))
// What each session last had to say. Kept in its OWN map because `states` is cleared
// the moment a session goes idle — and idle is exactly when the note (how the turn
// ended) is most worth reading. It survives until the session next speaks.
const notes = new Map<string, string>(Object.entries(saved.notes))
const subs = new Set<() => void>()
let snapshot: Record<string, AgentState> = Object.fromEntries(states)
let noteSnapshot: Record<string, string> = Object.fromEntries(notes)

function emit(): void {
  snapshot = Object.fromEntries(states)
  noteSnapshot = Object.fromEntries(notes)
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ states: snapshot, notes: noteSnapshot }))
  } catch {
    // Persistence is best-effort; live provider state remains authoritative.
  }
  for (const s of subs) s()
}

// The bridge lives in the preload, which only loads on a harness restart — guard so
// the UI degrades to "no live chat status" instead of crashing before that.
window.api.chat.onStatus?.(({ sessionId, state, note }) => {
  const prev = states.get(sessionId)
  // Undefined means "nothing new to say", not "clear it" — a working transition has no
  // note of its own, and blanking the line there would erase what the session is
  // blocked on the instant it starts thinking about it.
  if (note) notes.set(sessionId, note)
  if (state === 'done') {
    // Codex App Server has an explicit authoritative turn/completed boundary.
    // Preserve it directly instead of hoping an inferred working→idle transition
    // was observed first (backgrounded/imported Codex threads often skipped it).
    sessionAlerts.tryAdd(sessionId)
    states.set(sessionId, state)
  } else if (state === 'idle') {
    // A turn that WAS working/blocked and is now idle just finished → it needs your
    // attention (the "done" state). Raise it here, off main's authoritative transition,
    // so done fires deterministically for both open AND backgrounded sessions — the old
    // sidebar transition check missed backgrounded ones (their idle read as 'dormant').
    if (prev === 'working' || prev === 'blocked') sessionAlerts.tryAdd(sessionId)
    if (!states.delete(sessionId)) return
  } else {
    // Moved on (a new turn started) → re-arm so the next completion alerts again.
    if (state === 'working') sessionAlerts.reset(sessionId)
    if (prev === state) return
    states.set(sessionId, state)
  }
  emit()
})

export function useChatStatus(): Record<string, AgentState> {
  return useSyncExternalStore(
    (cb) => {
      subs.add(cb)
      return () => subs.delete(cb)
    },
    () => snapshot
  )
}

/** What each session last said or is waiting on, keyed by claude sessionId. */
export function useChatNotes(): Record<string, string> {
  return useSyncExternalStore(
    (cb) => {
      subs.add(cb)
      return () => subs.delete(cb)
    },
    () => noteSnapshot
  )
}

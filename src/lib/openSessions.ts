import { useEffect, useState } from 'react'

// Live status for sessions open in a harness terminal pane. claude often does NOT
// write a ~/.claude/sessions/<pid>.json for a resumed-in-pty session, so the
// sidebar's file-based liveness misses them.
//
// `busy` here means "pty bytes in the last IDLE_AFTER_MS" and is NO LONGER the
// sidebar's notion of working: output stops for the whole of a tool call, so every
// tool, subagent and pause flipped a working session to done and back. Session status
// now comes from the transcript (ClaudeSession.busy). What survives here is
// `lastActive` — which is genuinely a question about output timing — and the chat
// pane's self-reported busy/waiting via noteChat, which is not timer-derived.

export interface PaneStatus {
  /** Open in a pane (alive). */
  live: boolean
  /** Output seen very recently — claude is working / the pane is active. */
  busy: boolean
  /** Chat pane blocked on the user (AskUserQuestion / approval). */
  waiting: boolean
  /** Which renderer the pane is showing — chat drives its own busy/waiting. */
  view: 'chat' | 'terminal'
  /** Epoch ms of the last pty output (for "Nm ago"). */
  lastActive: number
}

const IDLE_AFTER_MS = 1400

let status = new Map<string, PaneStatus>() // sessionId -> status
let tid2sid = new Map<string, string>() // terminalId -> sessionId
const idleTimers = new Map<string, ReturnType<typeof setTimeout>>()
const subs = new Set<() => void>()
const emit = (): void => subs.forEach((cb) => cb())

export const openSessions = {
  has: (id: string): boolean => status.has(id),
  get: (id: string): PaneStatus | undefined => status.get(id),

  /** Set the current panes (terminalId + sessionId). Preserves prior activity. */
  setPanes(panes: { terminalId: string; sessionId: string }[]): void {
    const next = new Map<string, PaneStatus>()
    const map = new Map<string, string>()
    for (const p of panes) {
      if (!p.sessionId) continue
      if (p.terminalId) map.set(p.terminalId, p.sessionId)
      next.set(
        p.sessionId,
        status.get(p.sessionId) ?? {
          live: true,
          busy: false,
          waiting: false,
          view: 'terminal',
          lastActive: Date.now()
        }
      )
    }
    tid2sid = map
    const changed = next.size !== status.size || [...next.keys()].some((k) => !status.has(k))
    status = next
    if (changed) emit()
  },

  /** Chat pane reports its own state (no pty output to infer from). */
  noteChat(sessionId: string, next: { busy: boolean; waiting: boolean }): void {
    const s = status.get(sessionId)
    if (!s) return
    const changed = s.busy !== next.busy || s.waiting !== next.waiting || s.view !== 'chat'
    s.busy = next.busy
    s.waiting = next.waiting
    s.view = 'chat'
    s.lastActive = Date.now()
    if (changed) emit()
  },

  /** Record pty output for a terminal — marks its session busy + bumps last-active. */
  noteOutput(terminalId: string): void {
    const sid = tid2sid.get(terminalId)
    if (!sid) return
    const s = status.get(sid)
    if (!s) return
    s.lastActive = Date.now()
    // Output means a live pty — this session is showing the terminal, not chat.
    s.view = 'terminal'
    s.waiting = false
    const wasBusy = s.busy
    s.busy = true
    const t = idleTimers.get(sid)
    if (t) clearTimeout(t)
    idleTimers.set(
      sid,
      setTimeout(() => {
        const cur = status.get(sid)
        if (cur) {
          cur.busy = false
          emit()
        }
      }, IDLE_AFTER_MS)
    )
    if (!wasBusy) emit()
  }
}

/** Subscribe to pane status (re-renders on change). */
export function usePaneSessions(): Map<string, PaneStatus> {
  const [, force] = useState(0)
  useEffect(() => {
    const cb = (): void => force((n) => n + 1)
    subs.add(cb)
    return () => void subs.delete(cb)
  }, [])
  return status
}

// Renderless: publishes the current panes AND taps the pty output stream — placed
// as a child so the host component's own hooks/state are untouched (no remount).
export function OpenSessionsSync({
  panes
}: {
  panes: { terminalId: string; sessionId: string }[]
}): null {
  const key = panes
    .map((p) => `${p.terminalId}:${p.sessionId}`)
    .sort()
    .join('|')
  useEffect(() => {
    openSessions.setPanes(panes)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  // Tap output once: every pane's bytes flow through here to drive busy/idle.
  useEffect(() => window.api.terminal.onData((e) => openSessions.noteOutput(e.id)), [])
  return null
}

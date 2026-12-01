import { useEffect, useState } from 'react'
import type { ClaudeSession, SessionShipped } from '@shared/types'
import { codexSessionShipped } from '../lib/sessionPullRequests'
import { jsonEqual } from '../lib/equality'

// What each session SHIPPED, keyed by sessionId.
//
// Deliberately a separate hook from useSessionFeature, returning a separate type. That
// one answers "where does this session work right now" and may only come from the
// binding — its comment explains why a blank line beats a confident wrong answer. This
// one answers "what did it already do", which is past tense and can never imply a live
// feature. Nothing here may be used to derive a branch, a repo list, a port or a dev
// server; if you ever need one of those, it comes from the binding or not at all.
//
// Cost is bounded on purpose: only sessions currently in the list are asked, and main
// resumes each transcript scan from a byte offset (299MB of transcripts scans in 0ms
// once warm). The GitHub state behind it is batched and cached for 10 minutes there.

export type { SessionShipped }

/** A session's work has landed: something merged, and nothing still open. */
export function isShipped(s: SessionShipped | undefined): boolean {
  return !!s && s.merged.length > 0 && s.open.length === 0
}

const REFRESH_MS = 5 * 60 * 1000

export function useSessionShipped(sessions: ClaudeSession[]): Map<string, SessionShipped> {
  const [map, setMap] = useState<Map<string, SessionShipped>>(new Map())
  // Only the ids matter for when to re-fetch; the session objects churn on every
  // sidebar push and would otherwise restart this on every keystroke of output.
  const sessionKeys = sessions
    .map((s) => `${s.providerId}:${s.sessionId}`)
    .sort()
    .join(',')

  useEffect(() => {
    if (!sessionKeys) return
    let alive = true
    // Per EFFECT, not a ref. StrictMode mounts, tears down, and remounts: a
    // component-lifetime flag is left `true` by the torn-down sweep, so the remounted
    // effect's load() returns immediately and NOTHING ever sweeps. That is exactly what
    // happened — one session indexed, then silence until the 5-minute tick.
    let inFlight = false
    const sweep = async (): Promise<void> => {
      // Sequential, not Promise.all: a cold first scan can touch hundreds of megabytes,
      // and firing every session's at once would stall the main process in a burst.
      for (const key of sessionKeys.split(',')) {
        if (!alive) return
        const separator = key.indexOf(':')
        const providerId = key.slice(0, separator) as ClaudeSession['providerId']
        const id = key.slice(separator + 1)
        try {
          const next =
            providerId === 'codex'
              ? await codexSessionShipped(id)
              : await window.api.claude.sessionShipped(id, providerId)
          // Publish per session rather than once at the end: a cold sweep takes seconds,
          // and an all-or-nothing setMap means a cancelled one shows nothing at all.
          if (alive)
            setMap((prev) => (jsonEqual(prev.get(id), next) ? prev : new Map(prev).set(id, next)))
        } catch {
          /* leave this session absent rather than guessing at a state */
        }
      }
    }
    const load = async (): Promise<void> => {
      if (inFlight) return
      inFlight = true
      try {
        await sweep()
      } finally {
        inFlight = false
      }
    }
    void load()
    const iv = setInterval(() => void load(), REFRESH_MS)
    // A PR merges in the browser, not in here — re-read when the window comes back.
    const onFocus = (): void => void load()
    window.addEventListener('focus', onFocus)
    return () => {
      alive = false
      clearInterval(iv)
      window.removeEventListener('focus', onFocus)
    }
  }, [sessionKeys])

  return map
}

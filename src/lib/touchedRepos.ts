import { useSyncExternalStore } from 'react'

// Repos a chat session has actually edited, derived from its turn-diff checkpoints.
//
// It is the last fallback in `resolveSessionRepo`, and it matters for the case the
// earlier fallbacks miss: a session whose cwd is an umbrella feature directory (not a
// repo) with no linked PR yet — there is nothing else to resolve from, but the turns
// know exactly which repos got written to.
//
// It lives in a store because only ChatPane can compute it (it comes off chat state)
// while the Git view now lives in the PANE, a different branch of the tree. Passing it
// down would mean threading chat state through PaneGrid, which has no other reason to
// know what a turn diff is.

const bySession = new Map<string, string[]>()
const listeners = new Set<() => void>()
const emit = (): void => listeners.forEach((l) => l())

const same = (a: string[] | undefined, b: string[]): boolean =>
  !!a && a.length === b.length && a.every((x, i) => x === b[i])

export const touchedRepos = {
  set(sessionId: string, repos: string[]): void {
    // Identity is the subscription's cache key, so a re-publish of the same list must
    // not produce a new array — an unconditional set would re-run every subscriber's
    // effects on each turn, and GitDock's effect refetches the whole repo state.
    if (same(bySession.get(sessionId), repos)) return
    bySession.set(sessionId, repos)
    emit()
  },
  get(sessionId?: string): string[] | undefined {
    return sessionId ? bySession.get(sessionId) : undefined
  }
}

// Module scope, not inlined in the hook: useSyncExternalStore resubscribes whenever
// `subscribe` changes identity, so a fresh closure per render would tear the
// subscription down and rebuild it on every single render.
const subscribe = (cb: () => void): (() => void) => {
  listeners.add(cb)
  return () => {
    listeners.delete(cb)
  }
}

export function useTouchedRepos(sessionId?: string): string[] | undefined {
  return useSyncExternalStore(subscribe, () => (sessionId ? bySession.get(sessionId) : undefined))
}

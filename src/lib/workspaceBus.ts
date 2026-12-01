import { useSyncExternalStore } from 'react'
import type { AgentProviderId } from '@shared/types'

// The sidebar is now the workspace switcher, so it needs to know how sessions are
// grouped into windows and be able to act on them. TerminalsTab owns that state
// and publishes it here; the sidebar reads it and calls back through `actions`.

export interface WorkspaceWindow {
  id: number
  name: string
  /** Sessions sharing this window, in pane order. */
  sessionIds: string[]
  active: boolean
}

/** Where a new session lands: its own window (tab) or a split of the current one. */
export type NewSessionMode = 'tab' | 'split-cols' | 'split-rows'

export interface WorkspaceActions {
  /** Bring a session's window to front and focus its pane. */
  focus(sessionId: string): void
  /** Close a session's pane (or its window if it's the last pane). */
  close(sessionId: string): void
  /** Combine several sessions into one window in a single step. */
  mergeMany(sessionIds: string[]): void
  /** Rename a window (the group header in the sidebar). */
  rename(windowId: number, name: string): void
  /** Replace a provider thread id in-place after starting a fresh conversation. */
  rekey(oldSessionId: string, newSessionId: string): void
  /** Open the New-session picker; on submit it lands per `mode`. */
  openNewSession(mode: NewSessionMode): void
  /** Start an unbound scratch chat immediately with the chosen provider. */
  quickChat(providerId: AgentProviderId): void
  /** Open a provider-specific chat prefilled to create a schedule owned by that chat. */
  scheduleWithChat(providerId: 'claude' | 'codex'): void
  /** Open the opposing provider in the same working directory with a plan-review draft. */
  reviewPlan(providerId: 'claude' | 'codex', cwd: string, plan: string): void
  /** Open a native Codex fork as a first-class chat pane. */
  openCodexFork(sessionId: string, cwd: string): void
}

let windows: WorkspaceWindow[] = []
let lastKey = ''
// The session id of the pane that's focused in the active window — i.e. what
// you're actually looking at in the centre. Its window is the visible tab.
let focusedSessionId: string | null = null
let actions: WorkspaceActions | null = null
const subs = new Set<() => void>()

export const workspaceBus = {
  publish(next: WorkspaceWindow[]): void {
    // Publishing on every render keeps the bus correct across HMR, so skip the
    // notify when nothing actually changed.
    const key = JSON.stringify(next)
    if (key === lastKey) return
    lastKey = key
    windows = next
    for (const s of subs) s()
  },
  publishFocused(sid: string | null): void {
    if (sid === focusedSessionId) return
    focusedSessionId = sid
    for (const s of subs) s()
  },
  register(a: WorkspaceActions): void {
    actions = a
  },
  act: (): WorkspaceActions | null => actions,
  subscribe(cb: () => void): () => void {
    subs.add(cb)
    return () => subs.delete(cb)
  },
  snapshot: (): WorkspaceWindow[] => windows,
  focusedSnapshot: (): string | null => focusedSessionId
}

export function useWorkspace(): WorkspaceWindow[] {
  return useSyncExternalStore(workspaceBus.subscribe, workspaceBus.snapshot)
}

/** The session focused in the active window (what's centred on screen), or null. */
export function useWorkspaceFocused(): string | null {
  return useSyncExternalStore(workspaceBus.subscribe, workspaceBus.focusedSnapshot)
}

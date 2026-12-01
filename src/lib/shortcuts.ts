import { useEffect } from 'react'

// A single source of truth for keyboard shortcuts. Definitions (what a shortcut
// is, its keys, label, icon) live here as data so the command palette and the
// cheat-sheet can render them; the actual behaviour is supplied at runtime by
// whichever component owns the action (TerminalsTab owns split/close/focus,
// AppShell owns navigation…) via `shortcuts.register(id, fn)`. The global
// listener in AppShell matches events to definitions and invokes the registered
// handler, so keys and behaviour stay decoupled and never collide silently.

export type ShortcutScope = 'global' | 'sessions'

export interface ShortcutDef {
  id: string
  /** Chord spec: `mod` = ⌘ on macOS / Ctrl elsewhere. e.g. `mod+shift+j`. */
  keys: string
  label: string
  category: string
  /** Icon name (see components/Icon). */
  icon: string
  /** `sessions` shortcuts only fire while the Sessions tab is the active view. */
  scope?: ShortcutScope
}

// ---- The catalogue — add a row here and it shows up in the palette + sheet ----
export const SHORTCUTS: ShortcutDef[] = [
  // General
  { id: 'palette', keys: 'mod+k', label: 'Command palette', category: 'General', icon: 'command' },
  {
    id: 'jump-to-session',
    keys: 'mod+p',
    label: 'Jump to a session',
    category: 'General',
    icon: 'search'
  },
  {
    id: 'shortcuts',
    keys: 'mod+/',
    label: 'Keyboard shortcuts',
    category: 'General',
    icon: 'keyboard'
  },

  // Sessions
  {
    id: 'jump-next-waiting',
    keys: 'mod+j',
    label: 'Jump to next agent waiting on you',
    category: 'Sessions',
    icon: 'activity'
  },
  {
    id: 'jump-prev-waiting',
    keys: 'mod+shift+j',
    label: 'Jump to previous waiting agent',
    category: 'Sessions',
    icon: 'activity'
  },
  {
    id: 'new-agent',
    keys: 'mod+n',
    label: 'New agent in the focused repo',
    category: 'Sessions',
    icon: 'plus'
  },
  {
    id: 'cycle-next-pane',
    keys: 'mod+]',
    label: 'Focus next pane',
    category: 'Sessions',
    icon: 'caret',
    scope: 'sessions'
  },
  {
    id: 'cycle-prev-pane',
    keys: 'mod+[',
    label: 'Focus previous pane',
    category: 'Sessions',
    icon: 'caret',
    scope: 'sessions'
  },
  {
    id: 'split-right',
    keys: 'mod+d',
    label: 'Split pane right',
    category: 'Sessions',
    icon: 'cols',
    scope: 'sessions'
  },
  {
    id: 'split-down',
    keys: 'mod+shift+d',
    label: 'Split pane down',
    category: 'Sessions',
    icon: 'rows',
    scope: 'sessions'
  },
  {
    id: 'diff-focused',
    keys: 'mod+shift+c',
    label: 'Review changes in the focused repo',
    category: 'Sessions',
    icon: 'diff',
    scope: 'sessions'
  },
  {
    id: 'restart-agent',
    keys: 'mod+shift+r',
    label: 'Restart the focused agent',
    category: 'Sessions',
    icon: 'refresh',
    scope: 'sessions'
  },
  {
    id: 'clear-terminal',
    keys: 'mod+shift+l',
    label: 'Clear the focused terminal',
    category: 'Sessions',
    icon: 'logs',
    scope: 'sessions'
  },
  {
    id: 'find-thread',
    keys: 'mod+f',
    label: 'Find in focused thread',
    category: 'Sessions',
    icon: 'search',
    scope: 'sessions'
  },
  {
    id: 'fork-thread',
    keys: 'mod+shift+n',
    label: 'Fork focused thread',
    category: 'Sessions',
    icon: 'branch',
    scope: 'sessions'
  },
  {
    id: 'stop-turn',
    keys: 'mod+.',
    label: 'Stop focused turn',
    category: 'Sessions',
    icon: 'stop',
    scope: 'sessions'
  },
  {
    id: 'voice-input',
    keys: 'mod+shift+v',
    label: 'Toggle voice input',
    category: 'Sessions',
    icon: 'mic',
    scope: 'sessions'
  },
  {
    id: 'toggle-activity',
    keys: 'mod+shift+o',
    label: 'Toggle thread activity',
    category: 'Sessions',
    icon: 'activity',
    scope: 'sessions'
  },
  {
    id: 'open-approval',
    keys: 'mod+shift+a',
    label: 'Open pending approval',
    category: 'Sessions',
    icon: 'lock',
    scope: 'sessions'
  },
  {
    id: 'close-pane',
    keys: 'mod+w',
    label: 'Close focused pane',
    category: 'Sessions',
    icon: 'close',
    scope: 'sessions'
  },

  // Navigate
  {
    id: 'nav-group-1',
    keys: 'mod+1',
    label: 'Go to Agents',
    category: 'Navigate',
    icon: 'terminal'
  },
  { id: 'nav-group-2', keys: 'mod+2', label: 'Go to Ops', category: 'Navigate', icon: 'gauge' },
  { id: 'nav-group-3', keys: 'mod+3', label: 'Go to Data', category: 'Navigate', icon: 'database' },
  { id: 'open-issues', keys: 'mod+i', label: 'Open Issues', category: 'Navigate', icon: 'issue' },

  // View
  {
    id: 'toggle-notes',
    keys: 'mod+e',
    label: 'Open Notes',
    category: 'View',
    icon: 'notebook'
  },
  {
    id: 'theme',
    keys: 'mod+shift+t',
    label: 'Theme & appearance',
    category: 'View',
    icon: 'palette'
  },
  { id: 'settings', keys: 'mod+,', label: 'Settings', category: 'View', icon: 'cog' }
]

const byId = new Map(SHORTCUTS.map((s) => [s.id, s]))
export function shortcutFor(id: string): ShortcutDef | undefined {
  return byId.get(id)
}

// ---- Runtime handler registry -------------------------------------------------
type Handler = () => void
const handlers = new Map<string, Handler>()

export const shortcuts = {
  /** Bind an action to a shortcut id; returns an unbind for cleanup. */
  register(id: string, fn: Handler): () => void {
    handlers.set(id, fn)
    return () => {
      if (handlers.get(id) === fn) handlers.delete(id)
    }
  },
  /** Invoke a shortcut's action by id. Returns true if something handled it. */
  run(id: string): boolean {
    const fn = handlers.get(id)
    if (!fn) return false
    fn()
    return true
  },
  has(id: string): boolean {
    return handlers.has(id)
  }
}

/** React hook to bind a handler for a shortcut id for the component's lifetime. */
export function useShortcut(id: string, fn: Handler, deps: unknown[] = []): void {
  useEffect(() => shortcuts.register(id, fn), deps) // eslint-disable-line react-hooks/exhaustive-deps
}

// ---- Chord matching & display -------------------------------------------------
export function matchesChord(e: KeyboardEvent, keys: string): boolean {
  const parts = keys.toLowerCase().split('+')
  const key = parts[parts.length - 1]
  const needMod = parts.includes('mod')
  const needShift = parts.includes('shift')
  const needAlt = parts.includes('alt')
  if (needMod !== (e.metaKey || e.ctrlKey)) return false
  if (needShift !== e.shiftKey) return false
  if (needAlt !== e.altKey) return false
  return e.key.toLowerCase() === key
}

const IS_MAC = navigator.platform.toLowerCase().includes('mac')

/** Human-readable chord tokens for rendering, e.g. ['⌘','⇧','J']. */
export function chordTokens(keys: string): string[] {
  return keys.split('+').map((p) => {
    switch (p.toLowerCase()) {
      case 'mod':
        return IS_MAC ? '⌘' : 'Ctrl'
      case 'shift':
        return '⇧'
      case 'alt':
        return IS_MAC ? '⌥' : 'Alt'
      default:
        return p.toUpperCase()
    }
  })
}

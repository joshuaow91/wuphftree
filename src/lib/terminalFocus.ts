// Lets non-terminal code (keyboard nav) programmatically focus a pane's xterm.
const registry = new Map<string, () => void>()

export function registerTerminalFocus(id: string, focus: () => void): () => void {
  registry.set(id, focus)
  return () => {
    if (registry.get(id) === focus) registry.delete(id)
  }
}

export function focusTerminal(id: string): void {
  registry.get(id)?.()
}

// Same idea for CHAT panes, which have no pty/xterm — the composer registers its
// textarea focus keyed by sessionId, so keyboard pane-nav (⌥⌘arrows, ⌘]/⌘[) can drop
// the cursor straight into the chat instead of only selecting the pane.
const chatFocusers = new Map<string, () => void>()

export function registerChatFocus(sessionId: string, focus: () => void): () => void {
  chatFocusers.set(sessionId, focus)
  return () => {
    if (chatFocusers.get(sessionId) === focus) chatFocusers.delete(sessionId)
  }
}

export function focusChat(sessionId: string): void {
  chatFocusers.get(sessionId)?.()
}

// Same pattern for "clear the buffer" — the ⌘⇧L shortcut needs to reach a pane's
// xterm instance, which only TerminalPane holds.
const clearers = new Map<string, () => void>()

export function registerTerminalClear(id: string, clear: () => void): () => void {
  clearers.set(id, clear)
  return () => {
    if (clearers.get(id) === clear) clearers.delete(id)
  }
}

export function clearTerminal(id: string): void {
  clearers.get(id)?.()
}

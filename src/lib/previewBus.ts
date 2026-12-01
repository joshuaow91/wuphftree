// Fires when the user asks (from the Active Work sidebar) to open a session's dev
// preview in its own pane. PaneGrid subscribes and flips that session's pane to its
// Browser view (starting the server if needed). Renderer-only, mirroring diffBus.

type PreviewRequest = { sessionId: string; url?: string }
type Listener = (request: PreviewRequest) => void

const subs = new Set<Listener>()

export const previewBus = {
  openInSession(sessionId: string, url?: string): void {
    for (const s of subs) s({ sessionId, url })
  },
  subscribe(cb: Listener): () => void {
    subs.add(cb)
    return () => subs.delete(cb)
  }
}

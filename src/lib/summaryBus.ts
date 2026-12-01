type Listener = (sessionId: string) => void
const listeners = new Set<Listener>()

export const summaryBus = {
  toggle(sessionId: string): void {
    for (const listener of listeners) listener(sessionId)
  },
  subscribe(listener: Listener): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
}

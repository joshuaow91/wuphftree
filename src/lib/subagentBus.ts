type Router = (sessionId: string) => boolean

let router: Router | null = null

export const subagentBus = {
  setRouter(next: Router): () => void {
    router = next
    return () => {
      if (router === next) router = null
    }
  },
  open(sessionId: string): boolean {
    return router?.(sessionId) ?? false
  }
}

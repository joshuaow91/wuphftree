type SourceLocation = { sessionId: string; cwd?: string; value: string }
type Router = (location: SourceLocation) => boolean

const routers = new Set<Router>()

export const sourceBus = {
  setRouter(next: Router): () => void {
    routers.add(next)
    return () => routers.delete(next)
  },
  open(location: SourceLocation): boolean {
    for (const route of Array.from(routers).reverse()) {
      if (route(location)) return true
    }
    return false
  }
}

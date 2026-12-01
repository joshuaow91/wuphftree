export interface FileLocation {
  path: string
  line?: number
  column?: number
  cwd?: string
  sessionId?: string
}

type Router = (location: FileLocation) => boolean

const routers = new Set<Router>()

export const fileBus = {
  setRouter(next: Router): () => void {
    routers.add(next)
    return () => routers.delete(next)
  },
  open(location: FileLocation): boolean {
    for (const route of Array.from(routers).reverse()) {
      if (route(location)) return true
    }
    return false
  }
}

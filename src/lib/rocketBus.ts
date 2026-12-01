// Fires the launch/crash rocket flourish when a dev server starts or stops.
export type RocketKind = 'launch' | 'crash'
type Listener = (kind: RocketKind) => void

const subs = new Set<Listener>()

export const rocketBus = {
  fire(kind: RocketKind): void {
    for (const s of subs) s(kind)
  },
  subscribe(cb: Listener): () => void {
    subs.add(cb)
    return () => subs.delete(cb)
  }
}

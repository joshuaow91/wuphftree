export class SideTerminalStore {
  private readonly ids = new Map<number, string>()
  private readonly starts = new Map<number, Promise<string | undefined>>()
  private readonly cancelled = new Set<number>()

  get(paneId: number): string | undefined {
    return this.ids.get(paneId)
  }

  async open(
    paneId: number,
    create: () => Promise<string>,
    kill: (id: string) => void
  ): Promise<string | undefined> {
    const existing = this.ids.get(paneId)
    if (existing) return existing
    const pending = this.starts.get(paneId)
    if (pending) return pending

    this.cancelled.delete(paneId)
    const start = Promise.resolve()
      .then(create)
      .then((id): string | undefined => {
        if (this.cancelled.delete(paneId)) {
          kill(id)
          return undefined
        }
        this.ids.set(paneId, id)
        return id
      })
      .finally(() => {
        this.starts.delete(paneId)
      })
    this.starts.set(paneId, start)
    return start
  }

  close(paneId: number, kill: (id: string) => void): void {
    this.cancelled.add(paneId)
    const id = this.ids.get(paneId)
    if (id) kill(id)
    this.ids.delete(paneId)
  }

  disposeMissing(livePaneIds: Set<number>, kill: (id: string) => void): void {
    for (const paneId of new Set([...this.ids.keys(), ...this.starts.keys()])) {
      if (!livePaneIds.has(paneId)) this.close(paneId, kill)
    }
  }

  disposeAll(kill: (id: string) => void): void {
    for (const paneId of new Set([...this.ids.keys(), ...this.starts.keys()])) {
      this.close(paneId, kill)
    }
  }
}

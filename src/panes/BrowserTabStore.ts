import type { BrowserTab } from './BrowserWorkspace'

export class BrowserTabStore {
  private readonly tabs = new Map<number, BrowserTab[]>()
  private readonly active = new Map<number, number>()
  private readonly nextId = new Map<number, number>()

  restore(paneId: number, tabs: BrowserTab[], activeId?: number): void {
    this.tabs.set(paneId, tabs)
    const active = tabs.find((tab) => tab.id === activeId) ?? tabs[0]
    if (active) this.active.set(paneId, active.id)
    else this.active.delete(paneId)
    this.nextId.set(
      paneId,
      Math.max(this.nextId.get(paneId) ?? 0, ...tabs.map((tab) => tab.id + 1))
    )
  }

  getTabs(paneId: number): BrowserTab[] {
    return this.tabs.get(paneId) ?? []
  }

  getActive(paneId: number): number | undefined {
    return this.active.get(paneId)
  }

  add(paneId: number, url = 'about:blank'): number {
    const id = this.nextId.get(paneId) ?? 0
    this.nextId.set(paneId, id + 1)
    this.tabs.set(paneId, [
      ...this.getTabs(paneId),
      { id, url, title: url === 'about:blank' ? 'New tab' : url }
    ])
    this.active.set(paneId, id)
    return id
  }

  ensure(paneId: number, url = 'about:blank'): number {
    const activeId = this.active.get(paneId)
    if (activeId != null && this.getTabs(paneId).some((tab) => tab.id === activeId)) {
      return activeId
    }
    const first = this.getTabs(paneId)[0]
    if (first) {
      this.active.set(paneId, first.id)
      return first.id
    }
    return this.add(paneId, url)
  }

  select(paneId: number, id: number): void {
    if (this.getTabs(paneId).some((tab) => tab.id === id)) this.active.set(paneId, id)
  }

  update(paneId: number, id: number, patch: Partial<Omit<BrowserTab, 'id'>>): void {
    this.tabs.set(
      paneId,
      this.getTabs(paneId).map((tab) => (tab.id === id ? { ...tab, ...patch } : tab))
    )
  }

  remove(paneId: number, id: number): void {
    this.tabs.set(
      paneId,
      this.getTabs(paneId).filter((tab) => tab.id !== id)
    )
    if (this.active.get(paneId) === id) this.active.delete(paneId)
  }
}

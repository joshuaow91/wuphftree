// A per-turn checkpoint diff source: the session id + turnId to fetch from.
export interface DiffTurnSource {
  key: string
  turnId: string
  cwd?: string
}

// Lets the sidebar / chat card request a diff view: openTab opens the diff dock
// on a repo path, optionally pre-selecting a file (absolute path — DiffPanel
// suffix-matches it against the change list). When `turnSource` is given the
// dock renders that turn's frozen checkpoint diff instead of live git. openModal
// pops a quick diff modal for a path.
type TabCb = (path: string, file?: string, turnSource?: DiffTurnSource) => void
type ModalCb = (path: string, title: string) => void
// Given an openTab request, route it into the owning session's Diff tab. Returns
// true if a pane claimed it — then the fallback dock (onTab) is skipped.
type PaneRouter = (path: string, file?: string, turnSource?: DiffTurnSource) => boolean

const tabSubs = new Set<TabCb>()
const modalSubs = new Set<ModalCb>()
const paneRouters = new Set<PaneRouter>()

export const diffBus = {
  onTab(cb: TabCb): () => void {
    tabSubs.add(cb)
    return () => tabSubs.delete(cb)
  },
  // PaneGrid registers this so a diff opens in the session's own Diff tab; when no
  // open pane matches the request it returns false and the dock (onTab) handles it.
  setPaneRouter(fn: PaneRouter): () => void {
    paneRouters.add(fn)
    return () => paneRouters.delete(fn)
  },
  openTab(path: string, file?: string, turnSource?: DiffTurnSource): void {
    for (const route of Array.from(paneRouters).reverse()) {
      if (route(path, file, turnSource)) return
    }
    tabSubs.forEach((cb) => cb(path, file, turnSource))
  },
  onModal(cb: ModalCb): () => void {
    modalSubs.add(cb)
    return () => modalSubs.delete(cb)
  },
  openModal(path: string, title: string): void {
    modalSubs.forEach((cb) => cb(path, title))
  }
}

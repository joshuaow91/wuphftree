// Routes "open link in new tab" requests to the tab-group that owns the webview
// the link came from — so a link clicked inside the Issues view opens a tab in
// the Issues view, not the separate Browser workspace.

export interface BrowserGroup {
  /** Does the given webContents id belong to one of this group's webviews? */
  ownsWc: (id: number) => boolean
  /** Open a new tab in this group. */
  addTab: (url: string, sourceId: number) => void
}

const groups = new Set<BrowserGroup>()

export const browserRouter = {
  register(g: BrowserGroup): () => void {
    groups.add(g)
    return () => groups.delete(g)
  },
  dispatch(url: string, sourceId: number): void {
    // A link from an unowned source (no group claims it) no-ops now that the
    // Browser workspace is gone — owned webviews (Issues/MyPRs/Datadog) still route.
    for (const g of groups) {
      if (g.ownsWc(sourceId)) {
        g.addTab(url, sourceId)
        return
      }
    }
  }
}

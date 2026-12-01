import type { GhPullRequest } from '@shared/types'
type Handler = (pr: GhPullRequest) => void
const subs = new Set<Handler>()

// The dock's My PRs panel lists your PRs; clicking one shows its detail in the
// main area (the My PRs tab). Both the tab and the shell listen here.
export const prBus = {
  open(pr: GhPullRequest): void {
    for (const h of subs) h(pr)
  },
  subscribe(h: Handler): () => void {
    subs.add(h)
    return () => subs.delete(h)
  }
}

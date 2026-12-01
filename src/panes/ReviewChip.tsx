import { useEffect, useState } from 'react'
import type { AgentProviderId, GreptileReview, SessionRef } from '@shared/types'
import { buildReviewInject } from '../lib/reviewInject'
import { sessionPullRequests } from '../lib/sessionPullRequests'

// A one-click affordance above the composer: when the session's PRs have unresolved
// Greptile comments, it surfaces the count and injects the fix-and-reply prompt in a
// single click — no drawer, no tab navigation (the fast path). Browsing/resolving
// individual threads still lives in the Git drawer's Review tab.
export function ReviewChip({
  sessionId,
  providerId,
  onInject
}: {
  sessionId?: string
  providerId?: AgentProviderId
  onInject: (text: string) => void
}): JSX.Element | null {
  const [items, setItems] = useState<{ pr: SessionRef; rev: GreptileReview }[]>([])

  useEffect(() => {
    if (!sessionId) return
    let alive = true
    const load = (): void => {
      void sessionPullRequests(sessionId, providerId).then(async (open) => {
        if (!alive) return
        const revs = await Promise.all(
          open.map((pr) =>
            window.api.github
              .prGreptile(pr.repo, pr.number)
              .then((rev) => ({ pr, rev }))
              .catch(() => null)
          )
        )
        if (!alive) return
        setItems(revs.filter((x): x is { pr: SessionRef; rev: GreptileReview } => x != null))
      })
    }
    load()
    // Poll so a freshly-posted review surfaces without reopening the session.
    const iv = setInterval(load, 90000)
    return () => {
      alive = false
      clearInterval(iv)
    }
  }, [providerId, sessionId])

  const unresolved = items.reduce(
    (n, { rev }) => n + rev.threads.filter((t) => !t.isResolved).length,
    0
  )
  if (unresolved === 0) return null

  return (
    <button
      type="button"
      className="review-chip"
      title="Add every unresolved review comment to the composer for the agent to fix"
      onClick={() => {
        const prompt = buildReviewInject(items)
        if (prompt) onInject(prompt)
      }}
    >
      ✦ <span>{unresolved}</span>
    </button>
  )
}

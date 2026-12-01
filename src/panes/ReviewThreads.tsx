import { useCallback, useEffect, useState } from 'react'
import { marked } from 'marked'
import type { AgentProviderId, GreptileReview, GreptileThread, SessionRef } from '@shared/types'
import { Icon } from '../components/Icon'
import { buildReviewInject } from '../lib/reviewInject'
import { sessionPullRequests } from '../lib/sessionPullRequests'

// The session's code-review data and its one thread renderer.
//
// This used to be a self-contained panel with its own per-PR tab strip, because it
// was one tab of a drawer that showed a single PR at a time. The Git pane renders a
// card PER PR and nests that PR's threads inside it — with several PRs in flight, a
// separate review section can't tell you which PR a finding belongs to — so the tab
// strip is gone and what's left is the reusable parts: the fetch/resolve/defer state
// machine and the thread itself. Nothing here renders a layout; the pane owns that.

export interface SessionReviews {
  /** The session's open PRs, enriched (closed/phantom ones dropped). */
  prs: SessionRef[]
  reviews: Record<string, GreptileReview>
  loading: boolean
  /** Unresolved threads across every PR. */
  unresolved: number
  /** The fix-and-reply prompt for one thread, one PR, or all of them; null when
   *  there is nothing unresolved to say. */
  injectFor: (scope?: { pr: SessionRef; thread?: GreptileThread }) => string | null
  /** Re-read the session's PRs and their Greptile reviews. The Git pane's refresh
   *  reloaded git status and diffs while review state stayed on whatever was fetched
   *  at mount, so a review posted after you opened the pane never appeared. */
  refresh: () => void
}

export const reviewKey = (r: SessionRef): string => `${r.repo}#${r.number}`

export function useSessionReviews(
  sessionId?: string,
  providerId?: AgentProviderId
): SessionReviews {
  const [prs, setPrs] = useState<SessionRef[]>([])
  const [reviews, setReviews] = useState<Record<string, GreptileReview>>({})
  const [loading, setLoading] = useState(true)
  // Bumped by refresh(); the PR list keys off it, and the review fetch keys off the PRs.
  const [nonce, setNonce] = useState(0)
  const refresh = useCallback(() => setNonce((n) => n + 1), [])

  // The session's PRs (enriched so we skip closed/phantom ones).
  useEffect(() => {
    if (!sessionId) {
      setPrs([])
      setLoading(false)
      return
    }
    let alive = true
    void sessionPullRequests(sessionId, providerId).then((links) => {
      if (!alive) return
      setPrs(links)
    })
    return () => {
      alive = false
    }
  }, [providerId, sessionId, nonce])

  // Greptile review per PR.
  useEffect(() => {
    let alive = true
    setLoading(true)
    void Promise.all(
      prs.map((r) =>
        window.api.github
          .prGreptile(r.repo, r.number)
          .then((rev) => [reviewKey(r), rev] as const)
          .catch(() => null)
      )
    ).then((entries) => {
      if (!alive) return
      const map: Record<string, GreptileReview> = {}
      for (const e of entries) if (e) map[e[0]] = e[1]
      setReviews(map)
      setLoading(false)
    })
    return () => {
      alive = false
    }
  }, [prs])

  const unresolved = prs.reduce(
    (n, pr) => n + (reviews[reviewKey(pr)]?.threads.filter((t) => !t.isResolved).length ?? 0),
    0
  )

  // One builder for all three scopes so the prompt the agent gets is byte-identical
  // whichever button produced it — buildReviewInject stays the single source.
  const injectFor = useCallback(
    (scope?: { pr: SessionRef; thread?: GreptileThread }): string | null => {
      if (!scope) {
        const items = prs
          .map((pr) => ({ pr, rev: reviews[reviewKey(pr)] }))
          .filter((x): x is { pr: SessionRef; rev: GreptileReview } => x.rev != null)
        return buildReviewInject(items)
      }
      const rev = reviews[reviewKey(scope.pr)]
      if (!rev) return null
      if (!scope.thread) return buildReviewInject([{ pr: scope.pr, rev }])
      return buildReviewInject([{ pr: scope.pr, rev: { ...rev, threads: [scope.thread] } }])
    },
    [prs, reviews]
  )

  return { prs, reviews, loading, unresolved, injectFor, refresh }
}

// Greptile prefixes its findings with a severity ("**P1**", "logic: P2"). The API
// gives us no severity field, so the chip only appears when the body states one —
// inventing a level would be worse than showing none.
const SEVERITY = /\bP([123])\b/
// …and once it's a chip, printing it again as the first words of the body is noise.
const stripSeverity = (md: string): string => md.replace(/^\s*\**P[123]\**\s*[:—-]?\s*/, '')

/** A review thread as it READS: severity, location, body — plus whatever the host can
 *  offer to DO about it. Split out because the dock shows the same finding with no
 *  session behind it: "Fix & reply" injects into a session's composer and Resolve/Defer
 *  belong next to it, so the dock passes no actions rather than growing a second,
 *  slightly-different thread. */
export function ReviewThreadCard({
  thread,
  actions
}: {
  thread: GreptileThread
  /** The action row, rendered at the foot of the card. Omitted = read-only. */
  actions?: JSX.Element
}): JSX.Element {
  const c = thread.comments[0]
  const sev = SEVERITY.exec(c?.body ?? '')?.[1]
  return (
    <div className={`gd-thr${thread.isResolved ? ' resolved' : ''}`}>
      <div className="gd-thr-head">
        {sev && <span className={`gd-sev p${sev}`}>P{sev}</span>}
        {c?.path && (
          <span className="grd-loc">
            {c.path}
            {c.line != null ? `:${c.line}` : ''}
          </span>
        )}
        {c?.url && (
          <button className="grd-open" onClick={() => void window.api.system.openExternal(c.url)}>
            open <Icon name="external" size={11} />
          </button>
        )}
      </div>
      <div
        className="grd-body md-body"
        dangerouslySetInnerHTML={{
          __html: marked.parse(sev ? stripSeverity(c?.body || '') : c?.body || '', {
            async: false
          }) as string
        }}
      />
      {actions}
    </div>
  )
}

import type { GreptileReview, SessionRef } from '@shared/types'

// Greptile bodies embed "Fix in Claude Code" badges and long context URLs — strip
// them so an injected review reads as prose.
export function cleanComment(md: string): string {
  return md
    .replace(/!?\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/https?:\/\/[^\s)]*greptile[^\s)]*/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

// Build the composer prompt that hands a session's unresolved Greptile comments to
// the agent to fix and reply on the PR. Accepts one or many PRs (the Review tab's
// "Address all" passes one; the composer chip passes every PR with findings).
// Returns null when there's nothing unresolved.
export function buildReviewInject(items: { pr: SessionRef; rev: GreptileReview }[]): string | null {
  const blocks: string[] = []
  for (const { pr, rev } of items) {
    // One line per unresolved THREAD (its lead comment, matching the Review panel),
    // so the line count equals the chip's unresolved count and no thread is dropped
    // to empty (fall back to the raw body / a placeholder) — no silent no-op click.
    const lines = rev.threads
      .filter((t) => !t.isResolved)
      .map((t, i) => {
        const c = t.comments[0]
        const text =
          cleanComment(c?.body || '') || (c?.body || '').trim() || '(see thread on the PR)'
        return `${i + 1}. ${c?.path ? `${c.path}:${c.line ?? '?'} — ` : ''}${text}`
      })
    if (lines.length)
      blocks.push(`On ${pr.repo} PR #${pr.number} (${pr.url}):\n${lines.join('\n')}`)
  }
  if (!blocks.length) return null
  return (
    `Address these Greptile review comments and determine validity.\n\n${blocks.join('\n\n')}\n\n` +
    `For each, fix it if it's valid, then reply on the PR comment thread with the disposition ` +
    `(fixed / stale / doesn't apply) and a brief reason.`
  )
}

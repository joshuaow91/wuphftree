import type { AgentProviderId, SessionRef, SessionShipped } from '@shared/types'

/**
 * Resolve every open PR owned by a session. Transcript links are useful for PRs the
 * user pasted, but an agent-created PR may never occur in a user message (Codex's
 * link parser intentionally ignores assistant research). Bound worktrees are the
 * authoritative second source. Match it against the shared authored-PR index first;
 * `gh pr view` is only the fallback for merged/closed history absent from that index.
 */
async function sessionPullRequestRefs(
  sessionId: string,
  providerId?: AgentProviderId
): Promise<SessionRef[]> {
  const binding = await window.api.sessionBinding.get(sessionId).catch(() => null)
  const provider = providerId ?? binding?.providerId
  const linked = await window.api.claude.sessionLinks(sessionId, provider).catch(() => [])
  const enriched = linked.length
    ? await window.api.github.enrichLinks(linked).catch(() => linked)
    : []

  const [repos, authored] = await Promise.all([
    window.api.worktree.listRepos().catch(() => []),
    window.api.github.myPRsAll().catch(() => [])
  ])
  const bound = await Promise.all(
    Object.entries(binding?.worktrees ?? {}).map(async ([name, path]) => {
      const repo = repos.find((r) => r.name === name)?.nameWithOwner
      if (!repo) return null
      const branch = await window.api.worktree.branchOf(path).catch(() => null)
      const indexed = authored.find((pr) => pr.repo === repo && pr.headRefName === branch)
      if (indexed)
        return {
          kind: 'pr' as const,
          repo,
          number: indexed.number,
          url: indexed.url,
          state: indexed.state,
          isDraft: indexed.isDraft
        }

      const status = await window.api.gitdock.status(path).catch(() => null)
      if (!status?.pr) return null
      return {
        kind: 'pr' as const,
        repo,
        number: status.pr.number,
        url: status.pr.url,
        state: status.pr.state,
        isDraft: status.pr.isDraft
      }
    })
  )

  const unique = new Map<string, SessionRef>()
  for (const ref of [...enriched, ...bound]) {
    if (ref?.kind === 'pr') unique.set(`${ref.repo}#${ref.number}`, ref)
  }
  return [...unique.values()]
}

export async function sessionPullRequests(
  sessionId: string,
  providerId?: AgentProviderId
): Promise<SessionRef[]> {
  return (await sessionPullRequestRefs(sessionId, providerId)).filter(
    (ref) => ref.state !== 'CLOSED' && ref.state !== 'MERGED'
  )
}

/** Codex has no Claude-style `pr-link` transcript records. Its binding is therefore
 * the authoritative evidence for PRs it created, supplemented by provider links. */
export async function codexSessionShipped(sessionId: string): Promise<SessionShipped> {
  const refs = await sessionPullRequestRefs(sessionId, 'codex')
  return {
    merged: refs.filter((ref) => ref.state === 'MERGED'),
    closed: refs.filter((ref) => ref.state === 'CLOSED'),
    open: refs.filter((ref) => ref.state !== 'MERGED' && ref.state !== 'CLOSED')
  }
}

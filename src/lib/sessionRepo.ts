import type { Repo } from '@shared/types'

// Resolve the local repo a session is working in — the same way the old sidebar
// "Review changes" did: the session's linked PR (else issue) mapped to a local
// checkout, falling back to the repo containing its cwd. This is what makes the
// Diff tab and the Git dock work for umbrella-cwd sessions, where the real repo
// (e.g. example_dashboard) is only known via the linked PR/issue, not the cwd path.
export async function resolveSessionRepo(
  sessionId: string | null | undefined,
  cwd: string | null | undefined,
  repos: Repo[],
  /** Absolute repo paths the session has actually edited (from turn-diff
   *  summaries) — the reliable signal for an umbrella-cwd session with no PR yet. */
  touchedRepos?: string[]
): Promise<string | null> {
  const cwdRepo =
    (cwd && repos.find((r) => cwd === r.path || cwd.startsWith(r.path + '/'))?.path) || null
  // Deterministic first: a bound session's worktree IS the repo it's working in — no
  // PR/transcript/dirty-tree inference needed. Single-repo binding → that worktree;
  // multi-repo → the one containing the cwd. Absent/unmatched → fall through to the
  // legacy inference chain below (nothing that works today regresses).
  if (sessionId) {
    try {
      const binding = await window.api.sessionBinding.ensure(sessionId, cwd ?? '')
      if (binding) {
        const paths = Object.values(binding.worktrees)
        if (paths.length === 1) return paths[0]
        const match = paths.find((p) => cwd === p || (cwd && cwd.startsWith(p + '/')))
        if (match) return match
      }
    } catch {
      /* binding unavailable — fall through to inference */
    }
  }
  if (sessionId) {
    try {
      const refs = await window.api.claude.sessionLinks(sessionId)
      const enriched = refs.length ? await window.api.github.enrichLinks(refs) : refs
      const prs = enriched.filter((r) => r.kind === 'pr')
      const cand = prs.length ? prs : enriched.filter((r) => r.kind === 'issue')
      const repoPath = cand
        .map((r) => repos.find((x) => x.nameWithOwner === r.repo)?.path)
        .find(Boolean)
      if (repoPath) return repoPath
    } catch {
      /* no links / offline — fall through */
    }
  }
  // The repo the session actually edited — covers an umbrella cwd + no-PR-yet
  // session. Prefer one we know locally; else the first touched.
  const pick = (paths: string[]): string | undefined =>
    paths.find((p) => repos.some((r) => r.path === p)) ?? paths[0]
  if (touchedRepos?.length) return pick(touchedRepos) ?? cwdRepo
  // Fallback to the persisted checkpoint index — resolves even for a session
  // replayed from history (no live turn-diffs this app run).
  if (sessionId) {
    try {
      const persisted = await window.api.gitdock.sessionRepos(sessionId)
      if (persisted.length) return pick(persisted) ?? cwdRepo
    } catch {
      /* checkpoints unavailable — fall through to cwd */
    }
  }
  // Ground truth: the repos the session's Edit/Write tool calls actually touched,
  // parsed from its transcript. Deterministic and retroactive — covers a session
  // whose edits were made in the terminal or replayed from history (empty turn-
  // diffs/checkpoints), where the dirty-tree fallback below would guess wrong.
  if (sessionId) {
    try {
      const edited = await window.api.claude.sessionEditedFiles(sessionId)
      const counts = new Map<string, number>()
      for (const fp of edited) {
        const repo = repos.find((r) => fp === r.path || fp.startsWith(r.path + '/'))
        if (repo) counts.set(repo.path, (counts.get(repo.path) ?? 0) + 1)
      }
      if (counts.size) return [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0]
    } catch {
      /* transcript unavailable — fall through */
    }
  }
  // Last resort for an umbrella cwd (no repo of its own): the session edited a
  // sub-repo but has no PR, no live turn-diffs, no captured checkpoints, and no
  // transcript edits we could map to a known repo. Resolve from the working tree —
  // a child repo under cwd with uncommitted changes is likely the one it changed.
  if (!cwdRepo && cwd) {
    try {
      const dirty = await window.api.gitdock.dirtyRepos(cwd)
      if (dirty.length) return pick(dirty) ?? null
    } catch {
      /* git unavailable — fall through */
    }
  }
  return cwdRepo
}

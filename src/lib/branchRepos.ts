import type { Repo, SessionBinding } from '@shared/types'

/**
 * Every repo that has `branch` checked out — in a linked worktree or its own main
 * checkout — asked of git rather than of our own records.
 *
 * The session binding is written at two moments only: session start, and the sidebar's
 * "add repo to this feature" action. When the AGENT creates a worktree itself mid-session
 * (`git worktree add`, which is routine), nothing tells the app, so the binding freezes at
 * whatever it knew at launch. Measured case: session c7bbe484 recorded
 * `['example_dashboard']` while example_server sat on the same branch with 7 uncommitted
 * files — invisible to the Git pane, and one "Commit all" away from shipping half a
 * feature.
 *
 * Derived state can't drift like that: a worktree either is on the branch or isn't.
 *
 * A default branch is deliberately never matched. Every repo has main checked out
 * somewhere, so scanning for it would claim the whole machine belongs to the session.
 */
export async function reposOnBranch(
  branch: string,
  repos: Repo[]
): Promise<{ name: string; path: string }[]> {
  if (!branch) return []
  const found = await Promise.all(
    repos.map(async (r) => {
      try {
        const st = await window.api.branch.status(r.path, false)
        // "main" is not a feature; matching it would return every repo.
        if (branch === st.defaultBranch) return null
        const b = st.branches.find((x) => x.name === branch)
        if (!b) return null
        // A linked worktree reports its own path; the main checkout reports none, and
        // only counts when the branch is actually the one checked out there.
        const path = b.worktreePath ?? (b.current ? st.path : null)
        return path ? { name: st.repo, path } : null
      } catch {
        return null
      }
    })
  )
  return found.filter((x): x is { name: string; path: string } => x !== null)
}

/** Union two repo lists, keyed by path, sorted by name. */
export function mergeRepos(
  a: { name: string; path: string }[],
  b: { name: string; path: string }[]
): { name: string; path: string }[] {
  const byPath = new Map<string, { name: string; path: string }>()
  for (const r of [...a, ...b]) if (!byPath.has(r.path)) byPath.set(r.path, r)
  return [...byPath.values()].sort((x, y) => x.name.localeCompare(y.name))
}

/**
 * Write the discovered truth back into the session's binding.
 *
 * Fixing only the readers leaves every OTHER consumer — the sidebar's repo rows, cleanup,
 * shipped-detection — reading the same stale record. Healing it here turns the binding
 * from a hand-maintained log of two events (session start, sidebar add-repo) into a cache
 * of state derived from git.
 *
 * Deliberately additive, and deliberately never CREATES a binding: bindings exist only for
 * sessions started as a bound feature (7 of ~147), and minting one for every session whose
 * Git tab is opened would change what "bound" means. A repo whose worktree has since been
 * removed keeps its entry — cleanup owns removal, and dropping it here would race that.
 */
export async function healBinding(
  sessionId: string | undefined,
  branch: string | null,
  found: { name: string; path: string }[]
): Promise<void> {
  if (!sessionId) return
  const b: SessionBinding | undefined | null = await window.api.sessionBinding
    .get(sessionId)
    .catch(() => null)
  if (!b) return
  const worktrees = { ...b.worktrees }
  let changed = false
  for (const r of found) {
    if (worktrees[r.name] !== r.path) {
      worktrees[r.name] = r.path
      changed = true
    }
  }
  // The recorded branch goes stale on a wip -> feature rename; the live one is truth.
  const nextBranch = branch || b.branch
  if (nextBranch !== b.branch) changed = true
  if (!changed) return
  await window.api.sessionBinding
    .set({ sessionId, branch: nextBranch, worktrees })
    .catch(() => undefined)
}

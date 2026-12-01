import type { Repo } from '@shared/types'
import { resolveSessionRepo } from './sessionRepo'

// One deterministic answer to "what is this session working on" — the branch (the key
// that matches its dev stacks) and the repo worktree path(s) (what its diff shows).
// All four session surfaces (chat is intrinsic; diff, logs, browser) resolve identity
// through THIS, instead of each guessing differently.
export interface SessionContext {
  /** The feature branch the session runs on — matches its dev stacks by branch. */
  branch: string | null
  /** The repo worktree path(s) the session works in: one for a single-repo session,
   *  N for a bound multi-repo feature. */
  repoPaths: string[]
}

// Resolution order, most authoritative first:
//   1. An explicit/derived SessionBinding — the session was created bound, or its cwd
//      is a worktree the resolver could derive one from.
//   2. The session's recorded transcript branch → the worktree(s) checked out on it.
//      This is what makes EXISTING sessions deterministic: a session that ran on a
//      feature branch resolves to that branch's worktree, not the main checkout's
//      unrelated dirty state (the wrong-diff bug).
//   3. The legacy repo-inference chain (PR/issue → touched → checkpoints → transcript
//      edits → dirty tree), then the branch of whatever it resolves.
// Put the worktree that contains the pane cwd first, so a multi-repo feature's Diff
// (which takes repoPaths[0]) shows the repo you're actually in — matching the old
// resolveSessionRepo cwd-match. Logs use the full set regardless of order.
function orderByCwd(paths: string[], cwd: string | null | undefined): string[] {
  const match = paths.find((p) => cwd === p || (cwd != null && cwd.startsWith(p + '/')))
  return match ? [match, ...paths.filter((p) => p !== match)] : paths
}

async function resolveInner(
  sessionId: string | null | undefined,
  cwd: string | null | undefined,
  repos: Repo[],
  opts?: { gitBranch?: string | null; touchedRepos?: string[] }
): Promise<SessionContext> {
  if (sessionId) {
    try {
      const b = await window.api.sessionBinding.ensure(sessionId, cwd ?? '')
      if (b) {
        const repoPaths = orderByCwd(Object.values(b.worktrees), cwd)
        // The worktree's branch can DRIFT after the binding is written: an unnamed
        // session gets a generated `feature/wip-…` branch that the agent (or a git op)
        // later renames to the real feature branch. Dev stacks report the LIVE branch,
        // so read it back from the worktree and prefer it over the recorded branch —
        // otherwise Logs/Diff/Browser filter by the stale name and miss the running
        // stacks entirely.
        const live = repoPaths[0] ? await window.api.worktree.branchOf(repoPaths[0]) : null
        return { branch: live || b.branch, repoPaths }
      }
    } catch {
      /* binding unavailable — fall through */
    }
  }

  // An umbrella-cwd session records gitBranch === 'HEAD' (its cwd isn't a git repo), and
  // main/master aren't a feature (the shared canonical checkout) — treat all three as
  // "no branch signal", so we resolve the branch from the session's actual repo instead
  // of filtering dev stacks by the non-branch 'HEAD'.
  const br = opts?.gitBranch
  const featureBranch = br && br !== 'HEAD' && br !== 'main' && br !== 'master' ? br : null
  if (featureBranch) {
    const onBranch = repos.flatMap((r) =>
      r.worktrees.filter((w) => w.branch === featureBranch).map((w) => w.path)
    )
    if (onBranch.length) return { branch: featureBranch, repoPaths: orderByCwd(onBranch, cwd) }
  }

  const repoPath = await resolveSessionRepo(sessionId, cwd, repos, opts?.touchedRepos)
  const branch = featureBranch || (repoPath ? await window.api.worktree.branchOf(repoPath) : null)
  return { branch, repoPaths: repoPath ? [repoPath] : [] }
}

// Last good result per session. The step-3 heuristic chain (PR links over the network,
// a racing `git status` for dirty-tree) can transiently resolve NOTHING on a re-resolve
// — which would blank a session's Logs/Diff/Browser after you switch away and back. Keep
// the last non-empty result rather than regress to empty. (Phase 2's explicit binding is
// step 1, so once a session is bound this cache just mirrors the authoritative answer.)
const lastGood = new Map<string, SessionContext>()

export async function resolveSessionContext(
  sessionId: string | null | undefined,
  cwd: string | null | undefined,
  repos: Repo[],
  opts?: { gitBranch?: string | null; touchedRepos?: string[] }
): Promise<SessionContext> {
  const ctx = await resolveInner(sessionId, cwd, repos, opts)
  if (!sessionId) return ctx
  if (ctx.branch || ctx.repoPaths.length) {
    lastGood.set(sessionId, ctx)
    return ctx
  }
  return lastGood.get(sessionId) ?? ctx
}

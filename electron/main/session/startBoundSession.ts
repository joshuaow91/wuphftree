import { randomUUID } from 'crypto'
import { join } from 'path'
import { git, tryGit } from '../git/exec'
import { detectDefaultBranch } from '../git/defaultBranch'
import { codeRoot, featureDirFor, addFeatureWorktree, removeWorktree } from '../git/WorktreeService'
import { sessionBindings } from './SessionBindingStore'
import type { AgentProviderId, StartBoundInput, StartBoundResult } from '@shared/types'

// Create a BOUND session: cut a worktree per repo on one feature branch (off each
// repo's current origin/<default> — the base-branch correctness fix), write the
// SessionBinding, and hand back the pinned session id + the feature-dir cwd to launch
// at. Because the id is generated here (and passed to `claude --session-id`), the
// binding is authoritative from the first message — no cwd/transcript guessing.

function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 50) || 'feature'
  )
}

function branchFor(input: StartBoundInput, sessionId: string): string {
  if (input.branch?.trim()) return input.branch.trim()
  if (input.name?.trim()) return `feature/${slugify(input.name)}`
  return `feature/wip-${sessionId.slice(0, 8)}`
}

// The base ref to cut the feature branch from: the remote default (so it's off the
// latest origin/<default>), falling back to the local default, then HEAD, when the
// remote ref isn't present (a repo with no remote, or one never fetched).
async function resolveBase(repoPath: string): Promise<string> {
  const def = await detectDefaultBranch(repoPath, { fallback: 'main' })
  if (def && (await tryGit(repoPath, ['rev-parse', '--verify', `origin/${def}`])) !== null)
    return `origin/${def}`
  if (def && (await tryGit(repoPath, ['rev-parse', '--verify', def])) !== null) return def
  return 'HEAD'
}

// Serialize by branch so two rapid creations of the same feature don't race the same
// worktrees. NOTE: a deduped concurrent call joins the FIRST call's result (same
// sessionId/cwd) — fine for the single-modal UI, where true concurrency can't happen.
const inFlight = new Map<string, Promise<StartBoundResult>>()

export async function startBoundSession(input: StartBoundInput): Promise<StartBoundResult> {
  const sessionId = randomUUID()
  const branch = branchFor(input, sessionId)

  const running = inFlight.get(branch)
  if (running) return running

  const task = (async (): Promise<StartBoundResult> => {
    const worktrees: Record<string, string> = {}
    const created: { repoPath: string; path: string }[] = []
    try {
      for (const repoName of input.repos) {
        const repoPath = join(codeRoot(), repoName)
        // Fetch so the branch cuts off the CURRENT origin/<default>, not a stale base.
        await git(repoPath, ['fetch', 'origin', '--quiet']).catch(() => {
          /* offline — resolveBase falls back to the local base */
        })
        const wt = await addFeatureWorktree(repoPath, branch, await resolveBase(repoPath))
        created.push({ repoPath, path: wt.path })
        worktrees[repoName] = wt.path
      }
      sessionBindings.set({ sessionId, providerId: input.providerId, branch, worktrees })
      return { sessionId, branch, cwd: featureDirFor(branch), worktrees }
    } catch (e) {
      // A mid-loop failure would leave orphaned worktrees under the feature dir and
      // poison a retry with the same name (dest already exists). Roll them back.
      for (const c of created) await removeWorktree(c.repoPath, c.path, true).catch(() => {})
      throw e
    }
  })()

  inFlight.set(branch, task)
  try {
    return await task
  } finally {
    inFlight.delete(branch)
  }
}

// Pull a repo into an existing bound feature: cut its worktree on the feature branch
// (feature-dir layout, off origin/<default>) and record it on the session's binding, so
// the session's diff/logs/browser now cover that repo too.
export async function addRepoToFeature(
  sessionId: string,
  branch: string,
  repoName: string,
  providerId?: AgentProviderId
): Promise<void> {
  const existing = sessionBindings.get(sessionId)
  const repoPath = join(codeRoot(), repoName)
  await git(repoPath, ['fetch', 'origin', '--quiet']).catch(() => {
    /* offline — resolveBase falls back to the local base */
  })
  const wt = await addFeatureWorktree(repoPath, branch, await resolveBase(repoPath))
  if (existing) sessionBindings.addWorktree(sessionId, repoName, wt.path)
  // Scratch sessions do not have a binding yet. Adding their first repo promotes the
  // existing conversation into a normal bound feature instead of requiring the user
  // to start over just to gain Diff/Logs/Browser and multi-repo support. Persist only
  // after worktree creation succeeds, so a git failure cannot leave a phantom binding.
  else sessionBindings.set({ sessionId, providerId, branch, worktrees: { [repoName]: wt.path } })
}

import type { CleanupPreflight, CleanupRepo } from '@shared/types'
import { alertDialog, confirmDialog } from '../components/Confirm'
import { shortRepo } from './featureActions'

// "This shipped — tidy it up": stop its dev servers, close the session, remove its
// worktrees, delete its local branches. One click, one confirm, and the confirm states
// everything that is about to be destroyed before any of it is.
//
// Nothing here touches a remote. Deleting a branch means deleting it from this machine.

/** Repos safe to delete a branch for, and the reasons the others were left alone. */
function partition(pre: CleanupPreflight): { go: CleanupRepo[]; skipped: string[] } {
  const go: CleanupRepo[] = []
  const skipped: string[] = []
  for (const r of pre.repos) {
    if (!r.branch) {
      skipped.push(`${shortRepo(r.repo)}: no branch resolved`)
    } else if (r.otherSession) {
      skipped.push(`${shortRepo(r.repo)}: ${r.branch} belongs to another session too`)
    } else if (r.aheadOfPr) {
      // Commits exist locally that the merged PR never contained. With squash-merging
      // git can't tell you this — only the SHA comparison can — and it's the one case
      // where deleting really would lose work.
      skipped.push(`${shortRepo(r.repo)}: ${r.branch} differs from the commit its PR merged`)
    } else if (r.prUnknown && r.ownCommits !== 0) {
      // No PR AND commits of its own: real work that never shipped. Not ours to bin.
      skipped.push(`${shortRepo(r.repo)}: no merged PR came from ${r.branch}`)
    } else {
      // Falls through when the PR proves it, OR when the branch is empty — a repo
      // pulled into the feature only to run the stack has no PR and no commits, and
      // leaving it behind is what makes cleanup feel half-done.
      go.push(r)
    }
  }
  return { go, skipped }
}

function describe(pre: CleanupPreflight, go: CleanupRepo[], skipped: string[]): string {
  const lines: string[] = []
  if (go.length) {
    lines.push('Delete locally:')
    for (const r of go)
      lines.push(
        `  ${shortRepo(r.repo)} — ${r.branch}${r.worktreePath ? ' + worktree' : ''}` +
          (r.prUnknown ? '  (no commits of its own)' : '')
      )
  }
  // Real unfinished work is the only thing that earns a warning. Local config is
  // expected to be dirty — flipping WorkOS or Mongo does it every time — so it gets a
  // count, not an alarm, or the alarm would fire on every cleanup and mean nothing.
  const source = go.flatMap((r) => r.sourceFiles.map((f) => `${shortRepo(r.repo)}/${f}`))
  if (source.length) {
    lines.push('', `Uncommitted changes that will be lost (${source.length}):`)
    for (const f of source.slice(0, 8)) lines.push(`  ${f}`)
    if (source.length > 8) lines.push(`  …and ${source.length - 8} more`)
  }
  const config = go.reduce((n, r) => n + r.configFiles.length, 0)
  if (config)
    lines.push(
      '',
      `${config} local config file${config === 1 ? '' : 's'} also discarded (.env, IDE settings).`
    )
  if (skipped.length) {
    lines.push('', 'Left alone:')
    for (const s of skipped) lines.push(`  ${s}`)
  }
  if (pre.note) lines.push('', pre.note)
  lines.push('', 'The session is closed, not deleted — its transcript stays searchable.')
  return lines.join('\n')
}

export interface CleanupDeps {
  /** Stop any dev server running in these worktrees. */
  stopServers: (cwds: string[]) => Promise<void>
  /** Close the session's pane. Killing the process is not enough — the sidebar lists a
   *  session while EITHER its process is live or a pane holds it, so a cleaned-up
   *  session with an open pane stays on screen as a row with nothing left to do. */
  closePane: (sessionId: string) => void
  /** Re-read the branch index once the deletes land. */
  refresh: () => void
}

/**
 * Returns true when anything was actually cleaned up.
 *
 * Order is load-bearing: git refuses to remove a worktree that a live process is
 * sitting inside, so the session has to die before the worktree goes, and the worktree
 * before the branch.
 */
export async function cleanupShipped(
  sessionId: string,
  title: string,
  deps: CleanupDeps
): Promise<boolean> {
  let pre: CleanupPreflight
  try {
    pre = await window.api.claude.cleanupPreflight(sessionId)
  } catch (e) {
    void alertDialog('Could not check what to clean up', e instanceof Error ? e.message : String(e))
    return false
  }

  if (pre.blocked.length) {
    void alertDialog('Cleanup blocked', pre.blocked.join('\n'))
    return false
  }

  const { go, skipped } = partition(pre)
  const ok = await confirmDialog({
    title: `Clean up "${title}"?`,
    detail: describe(pre, go, skipped),
    confirmLabel: go.length ? 'Close and delete' : 'Close session',
    danger: true
  })
  if (!ok) return false

  // 1. Stop every server owned by the session, including repos whose branch is kept.
  // Worktree removal must wait until the listener is confirmed closed.
  try {
    await deps.stopServers(
      pre.repos.map((repo) => repo.worktreePath).filter((path): path is string => !!path)
    )
  } catch (error) {
    void alertDialog(
      'Could not stop dev servers',
      error instanceof Error ? error.message : String(error)
    )
    return false
  }

  // 2. Kill the session. Must precede the worktree removal.
  try {
    await window.api.claude.killSession(sessionId)
  } catch {
    /* already dead — carry on to the disk cleanup, which is the point */
  }

  const failures: string[] = []
  for (const r of go) {
    // 3. Worktree, then 4. branch.
    if (r.worktreePath) {
      try {
        // force: a plain remove refuses a dirty worktree, which is the normal case
        // here — the confirm has already listed what's being discarded.
        await window.api.worktree.remove(r.repoPath, r.worktreePath, true)
      } catch (e) {
        failures.push(`${shortRepo(r.repo)}: worktree — ${e instanceof Error ? e.message : e}`)
        continue // its branch is still checked out there; deleting it would fail anyway
      }
    }
    try {
      // force=true deliberately: squash-merging means git will NEVER see these as
      // merged, so its own check would refuse every time. The evidence that this is
      // safe is the merged PR plus the SHA match, both established in preflight.
      const res = await window.api.branch.delete(r.repoPath, [r.branch as string], true)
      for (const f of res.failed) failures.push(`${shortRepo(r.repo)}: ${f.error}`)
    } catch (e) {
      failures.push(`${shortRepo(r.repo)}: branch — ${e instanceof Error ? e.message : e}`)
    }
  }

  // --- The binding.
  // Removing it wholesale was wrong: a SKIPPED repo is not a failure, so a session whose
  // server branch was left alone (nothing merged from it) still lost the binding, and
  // its surviving worktree was orphaned — owned by nothing, invisible as a feature.
  // Keep whatever survived; only forget the binding when nothing is left to own.
  const cleaned = new Set(
    go
      .filter((r) => !failures.some((f) => f.startsWith(shortRepo(r.repo) + ':')))
      .map((r) => r.repo)
  )
  const survivors = pre.repos.filter((r) => !cleaned.has(r.repo))
  try {
    if (!survivors.length) {
      // Left behind, it would hard-block any future session reusing the branch name via
      // preflight's "bound to another session" check.
      await window.api.sessionBinding.remove(sessionId)
    } else {
      const binding = await window.api.sessionBinding.get(sessionId)
      if (binding) {
        const worktrees: Record<string, string> = {}
        for (const r of survivors) if (r.worktreePath) worktrees[r.repo] = r.worktreePath
        await window.api.sessionBinding.set({ ...binding, worktrees })
      }
    }
  } catch {
    /* best effort — a stale binding is recoverable, a failed cleanup report is not */
  }

  // The process is dead; the pane is what keeps the row on screen.
  deps.closePane(sessionId)
  deps.refresh()
  if (failures.length) void alertDialog('Some cleanup did not finish', failures.join('\n'))
  return true
}

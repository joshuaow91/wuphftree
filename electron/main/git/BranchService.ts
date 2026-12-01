import { statSync, unlinkSync } from 'fs'
import { join } from 'path'
import { git, tryGit } from './exec'
import { detectDefaultBranch } from './defaultBranch'
import type { BranchDeleteResult, BranchInfo, GitDockCommit, RepoBranchStatus } from '@shared/types'

const delay = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

// index.lock's mtime is stamped when it's created and doesn't refresh while an
// operation holds it, so age is only a heuristic for "abandoned." A live git write
// finishes in well under a second; even a big checkout/add rarely holds the lock
// this long. We stay deliberately conservative — the transient contention the
// retry loop below is really for never lives anywhere near this — so that we only
// ever unlink a lock a crashed/killed git left behind, not one a slow live git
// (e.g. an external terminal command) still owns.
const STALE_LOCK_MS = 60_000

// git status --porcelain XY codes for an unmerged path.
const UNMERGED_XY = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'])

// Best-effort removal of an abandoned <git-dir>/index.lock so a following index
// write can proceed. A lock younger than the threshold (a live git may hold it) or
// a missing lock is left untouched.
function removeStaleIndexLock(gitDir: string): void {
  const lock = join(gitDir, 'index.lock')
  try {
    if (Date.now() - statSync(lock).mtimeMs < STALE_LOCK_MS) return
    unlinkSync(lock)
  } catch {
    // No lock, or it vanished / couldn't be stat'd between the check and now.
  }
}

// `git stash push` writes the index, so it fails with "could not write index" when
// another git process holds <git-dir>/index.lock — contention the harness itself
// can trigger by fetching/statusing the same repo in parallel. That's transient, so
// retry through it (the common case), and additionally clear a lock old enough to
// be a dead process's leftover. A failed stash never creates a stash entry, so the
// working tree is left exactly as it was.
async function stashBeforePull(repoPath: string, gitDir: string | null): Promise<void> {
  const args = ['stash', 'push', '-m', 'harness: auto-stash before pull']
  if (gitDir) removeStaleIndexLock(gitDir)
  const backoff = [150, 400, 800]
  for (let attempt = 0; ; attempt++) {
    try {
      await git(repoPath, args)
      return
    } catch (e) {
      const err = ((e as { stderr?: string }).stderr ?? (e as Error).message).toLowerCase()
      // "could not write index" is NOT reliably contention — git says exactly that for an
      // index with unmerged entries, which retrying can never fix. A real lock failure
      // names the lock file. Anything mentioning a merge is permanent: fail fast so the
      // caller reports the actual reason instead of a lock red herring.
      const lockContention =
        err.includes('index.lock') ||
        (err.includes('could not write index') && !/needs merge|unmerged/.test(err))
      if (!lockContention || attempt >= backoff.length) throw e
      await delay(backoff[attempt])
      if (gitDir) removeStaleIndexLock(gitDir) // the holder may have died mid-wait
    }
  }
}

// The commits on the current branch's upstream that aren't on HEAD — exactly what
// a fast-forward pull would bring in. Empty when up to date or there's no upstream.
export async function behindCommits(repoPath: string): Promise<GitDockCommit[]> {
  const out = await tryGit(repoPath, ['log', 'HEAD..@{u}', '--format=%h%x1f%s%x1f%cr', '-n', '20'])
  if (!out) return []
  return out
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [sha, subject, when] = line.split('\x1f')
      return { sha, subject: subject ?? '', when: when ?? '' }
    })
}

// BranchService always wants a concrete branch, so it falls back to 'main'.
const detectDefault = async (repoPath: string): Promise<string> =>
  (await detectDefaultBranch(repoPath, { fallback: 'main' })) ?? 'main'

// branch name -> secondary worktree path (main checkout excluded).
async function worktreeBranchMap(repoPath: string): Promise<Map<string, string>> {
  const porcelain = (await tryGit(repoPath, ['worktree', 'list', '--porcelain'])) ?? ''
  const map = new Map<string, string>()
  let path = ''
  for (const line of porcelain.split('\n')) {
    if (line.startsWith('worktree ')) path = line.slice(9).trim()
    else if (line.startsWith('branch refs/heads/')) {
      const name = line.slice('branch refs/heads/'.length).trim()
      if (path && path !== repoPath) map.set(name, path)
    }
  }
  return map
}

export async function branchStatus(repoPath: string, fetch = true): Promise<RepoBranchStatus> {
  if (fetch) await tryGit(repoPath, ['fetch', '--prune', '--quiet'])

  const def = await detectDefault(repoPath)
  const current = (await tryGit(repoPath, ['symbolic-ref', '--short', 'HEAD'])) ?? '(detached)'

  // Branch -> secondary-worktree path (the main checkout, path === repoPath, is
  // excluded — that branch is just "current", not a removable worktree).
  const wtBranches = await worktreeBranchMap(repoPath)

  // Branches merged into the remote's default tip.
  const mergedRaw =
    (await tryGit(repoPath, [
      'branch',
      '--merged',
      `origin/${def}`,
      '--format=%(refname:short)'
    ])) ?? ''
  const merged = new Set(
    mergedRaw
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean)
  )

  const raw = await git(repoPath, [
    'for-each-ref',
    '--format=%(refname:short)\t%(upstream:track)\t%(upstream:short)',
    'refs/heads'
  ])
  const branches: BranchInfo[] = raw
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [name, track, upstream] = line.split('\t')
      return {
        name,
        current: name === current,
        isDefault: name === def,
        gone: track === '[gone]',
        merged: merged.has(name) && name !== def,
        upstream: upstream || null,
        worktree: wtBranches.has(name),
        worktreePath: wtBranches.get(name)
      }
    })

  const behind =
    Number((await tryGit(repoPath, ['rev-list', '--count', `${def}..origin/${def}`])) ?? '0') || 0

  return {
    repo: repoPath.split('/').pop() ?? repoPath,
    path: repoPath,
    defaultBranch: def,
    currentBranch: current,
    defaultBehind: behind,
    branches
  }
}

// Fast-forward the local default branch from origin. If it's the checked-out
// branch we pull; otherwise update the ref in place without switching.
export async function pullDefault(repoPath: string): Promise<void> {
  const def = await detectDefault(repoPath)
  const current = await tryGit(repoPath, ['symbolic-ref', '--short', 'HEAD'])
  await tryGit(repoPath, ['fetch', '--prune', '--quiet'])
  if (current === def) {
    // Use an explicit fast-forward merge rather than `git pull` (which honors a
    // user's pull.rebase=true and errors cryptically on a dirty tree).
    const porcelain = ((await tryGit(repoPath, ['status', '--porcelain'])) ?? '').trim()
    // Untracked files ('??') don't block a fast-forward; tracked edits can. A dirty
    // dev config (local WorkOS/Mongo overrides that never get committed) is the
    // usual culprit here, and it's always there — so stash it, fast-forward, then
    // restore, instead of refusing the pull every time.
    // An unmerged index makes `git stash` fail permanently — git reports "could not
    // write index", which reads exactly like lock contention and is not. This is
    // reachable from our OWN flow: a conflicted `stash pop` below leaves the repo like
    // this, and every later pull then failed with a message about index.lock that sent
    // people hunting a race that was never there. Name the file instead.
    const conflicted = porcelain
      .split('\n')
      .filter((l) => UNMERGED_XY.has(l.slice(0, 2)))
      .map((l) => l.slice(3))
    if (conflicted.length) {
      const name = repoPath.split('/').pop() ?? repoPath
      throw new Error(
        `${name}: unresolved merge conflict in ${conflicted.join(', ')} — nothing was pulled. ` +
          `Resolve the file, \`git add\` it (or \`git reset\` it), then pull again. ` +
          `If a "harness: auto-stash before pull" entry is still in \`git stash list\`, its ` +
          `contents are the other half of that conflict.`
      )
    }
    const hasTrackedEdits = porcelain.split('\n').some((l) => l && !l.startsWith('??'))
    if (!hasTrackedEdits) {
      await git(repoPath, ['merge', '--ff-only', `origin/${def}`])
      return
    }
    // Errors here name the repo so a "Pull all" batch can report which repo failed
    // and move on to the rest, instead of one repo aborting the whole run.
    const repo = repoPath.split('/').pop() ?? repoPath
    const gitDir = await tryGit(repoPath, ['rev-parse', '--absolute-git-dir'])
    try {
      await stashBeforePull(repoPath, gitDir)
    } catch (e) {
      // Stash never got made (it failed before writing a stash entry), so the tree
      // is untouched — surface a repo-scoped, actionable reason and pull nothing.
      const reason = ((e as { stderr?: string }).stderr ?? (e as Error).message).trim()
      const lockPath = gitDir ? join(gitDir, 'index.lock') : '.git/index.lock'
      throw new Error(
        `${repo}: couldn't stash local changes before pulling — ${reason || 'git could not write the index'}. ` +
          `If no git process is running, remove ${lockPath} and retry.`
      )
    }
    try {
      await git(repoPath, ['merge', '--ff-only', `origin/${def}`])
    } catch (e) {
      // Not a fast-forward (local commits diverged from origin). Put the changes
      // back and report — nothing was pulled.
      await tryGit(repoPath, ['stash', 'pop'])
      const reason = ((e as { stderr?: string }).stderr ?? (e as Error).message).trim()
      throw new Error(
        `${repo}: ${reason || `can't fast-forward ${def} — it has diverged from origin.`}`
      )
    }
    try {
      await git(repoPath, ['stash', 'pop'])
    } catch {
      // The pull landed, but the restored changes overlap the incoming ones.
      throw new Error(
        `${repo}: pulled ${def}, but restoring your local changes hit a conflict. ` +
          `Your changes are SAFE — a conflicted pop keeps the stash, so they are still in ` +
          `"harness: auto-stash before pull". Resolve the marked file(s), then drop that ` +
          `stash. Until you do, pulling this repo will keep failing.`
      )
    }
  } else {
    const remote = `origin/${def}`
    const canFastForward =
      (await tryGit(repoPath, ['merge-base', '--is-ancestor', def, remote])) !== null
    if (canFastForward) {
      await git(repoPath, ['branch', '--force', def, remote])
      return
    }

    // Squash merges leave the local feature commit and the remote squash commit
    // with different IDs even though the patch is already upstream. In that case
    // it is safe to realign the local default ref. Preserve genuinely local work.
    const cherry = await tryGit(repoPath, ['cherry', remote, def])
    const localOnly = cherry?.trim().split('\n').filter(Boolean) ?? []
    if (localOnly.length > 0 && localOnly.every((line) => line.startsWith('- '))) {
      await git(repoPath, ['branch', '--force', def, remote])
      return
    }

    const repo = repoPath.split('/').pop() ?? repoPath
    throw new Error(
      `${repo}: can't fast-forward ${def} because it contains local commits that are not on ${remote}. ` +
        `Push or preserve those commits before resetting the branch.`
    )
  }
}

// Switch the main checkout to a branch (e.g. back to main/master). Fails on a
// dirty tree or if the branch is checked out in another worktree — surfaced.
export async function checkoutBranch(repoPath: string, branch: string): Promise<void> {
  await git(repoPath, ['checkout', branch])
}

// Whether a branch has effectively shipped into the default branch — true for a
// classic merge (branch is an ancestor) AND for a squash/rebase merge, which
// `git branch -d` misses because the branch's commits aren't ancestors. The
// squash test rolls the branch's whole diff into one commit off the merge-base
// and asks (by patch-id) whether that change already exists in the base.
async function isEffectivelyMerged(repoPath: string, branch: string): Promise<boolean> {
  const def = await detectDefault(repoPath)
  for (const base of [`origin/${def}`, def]) {
    if (!(await tryGit(repoPath, ['rev-parse', '--verify', '--quiet', base]))) continue
    // --is-ancestor exits 0 (empty stdout) when true, non-zero when false.
    if ((await tryGit(repoPath, ['merge-base', '--is-ancestor', branch, base])) !== null)
      return true
    const mergeBase = await tryGit(repoPath, ['merge-base', base, branch])
    const tree = await tryGit(repoPath, ['rev-parse', `${branch}^{tree}`])
    if (!mergeBase || !tree) continue
    const dummy = await tryGit(repoPath, ['commit-tree', tree, '-p', mergeBase, '-m', '_'])
    if (!dummy) continue
    // `git cherry` prints '- <sha>' when an equivalent patch is already in base.
    const cherry = await tryGit(repoPath, ['cherry', base, dummy])
    if (cherry && cherry.trim().startsWith('-')) return true
  }
  return false
}

export async function deleteBranches(
  repoPath: string,
  names: string[],
  force = true
): Promise<BranchDeleteResult> {
  const wt = await worktreeBranchMap(repoPath)
  const mainCurrent = await tryGit(repoPath, ['symbolic-ref', '--short', 'HEAD'])
  const def = await detectDefault(repoPath)
  const deleted: string[] = []
  const failed: { name: string; error: string }[] = []
  for (const name of names) {
    try {
      // A branch checked out in a worktree can't be deleted until the worktree is
      // removed — do that first (force discards its uncommitted changes).
      const wtPath = wt.get(name)
      if (wtPath) {
        await git(repoPath, ['worktree', 'remove', '--force', wtPath])
      } else if (name === mainCurrent && name !== def) {
        // Checked out in the MAIN checkout: git won't delete the branch you're on.
        // Switch that checkout to the default branch first. No --force, so the
        // user's uncommitted changes move with it (git refuses only if they'd
        // conflict with the switch, which then surfaces as this branch's failure).
        await git(repoPath, ['checkout', def])
      }
      try {
        await git(repoPath, ['branch', force ? '-D' : '-d', name])
      } catch (e) {
        const err = ((e as { stderr?: string }).stderr ?? (e as Error).message).trim()
        // `git branch -d` reports a squash/rebase-merged branch as "not fully
        // merged" because its commits aren't ancestors of the default. If the work
        // has actually shipped there, delete it rather than surfacing a false
        // warning. Genuinely unmerged branches still fail and prompt for force.
        if (
          !force &&
          /not fully merged/i.test(err) &&
          (await isEffectivelyMerged(repoPath, name))
        ) {
          await git(repoPath, ['branch', '-D', name])
        } else {
          throw e
        }
      }
      deleted.push(name)
    } catch (e) {
      failed.push({
        name,
        error: ((e as { stderr?: string }).stderr ?? (e as Error).message).trim()
      })
    }
  }
  await tryGit(repoPath, ['worktree', 'prune'])
  return { deleted, failed }
}

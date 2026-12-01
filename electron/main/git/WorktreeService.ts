import { statSync } from 'fs'
import { readdir, rmdir } from 'fs/promises'
import { homedir } from 'os'
import { getSettings } from '../settings/SettingsStore'
import { dirname, join, resolve } from 'path'
import { git, tryGit } from './exec'
import { detectDefaultBranch } from './defaultBranch'
import { reusableWorktreeAt } from './worktreeReuse'
import type { Repo, Worktree } from '@shared/types'

// Root that the sidebar scans for repos. Matches the user's code directory.
// The directory to scan for repos = the user's configured code dir (defaults to
// ~/Documents/Code), so a coworker whose repos live elsewhere still gets them.
export function codeRoot(): string {
  return getSettings().defaultSessionDir || join(homedir(), 'Documents', 'Code')
}
const worktreeRoot = (): string => join(codeRoot(), '.worktrees')

// branchOf now lives in ./exec (the canonical session↔stack key); re-exported here so
// existing importers (the worktree IPC) keep resolving it from WorktreeService.
export { branchOf } from './exec'

function parseNameWithOwner(remoteUrl: string | null): string | null {
  if (!remoteUrl) return null
  // git@github.com:owner/name.git  |  https://github.com/owner/name(.git)
  const m = remoteUrl.match(/[:/]([^/:]+\/[^/]+?)(?:\.git)?$/)
  return m ? m[1] : null
}

function parseWorktreeList(porcelain: string): Worktree[] {
  const trees: Worktree[] = []
  let cur: Partial<Worktree> & { path?: string } = {}
  const flush = (): void => {
    if (cur.path) {
      trees.push({
        path: cur.path,
        branch: cur.branch ?? null,
        head: cur.head ?? null,
        isMain: trees.length === 0,
        locked: cur.locked ?? false
      })
    }
    cur = {}
  }
  for (const line of porcelain.split('\n')) {
    if (line.startsWith('worktree ')) {
      flush()
      cur.path = line.slice('worktree '.length)
    } else if (line.startsWith('HEAD ')) {
      cur.head = line.slice('HEAD '.length)
    } else if (line.startsWith('branch ')) {
      cur.branch = line.slice('branch '.length).replace('refs/heads/', '')
    } else if (line === 'detached') {
      cur.branch = null
    } else if (line.startsWith('locked')) {
      cur.locked = true
    }
  }
  flush()
  return trees
}

async function loadRepo(name: string, path: string): Promise<Repo> {
  const [remote, branch, wtList, defaultBranch] = await Promise.all([
    tryGit(path, ['remote', 'get-url', 'origin']),
    tryGit(path, ['rev-parse', '--abbrev-ref', 'HEAD']),
    tryGit(path, ['worktree', 'list', '--porcelain']),
    detectDefaultBranch(path)
  ])
  return {
    name,
    path,
    nameWithOwner: parseNameWithOwner(remote),
    currentBranch: branch,
    defaultBranch,
    worktrees: wtList ? parseWorktreeList(wtList) : []
  }
}

// A main checkout has `.git` as a directory; a linked worktree has it as a file.
function isMainCheckout(path: string): boolean {
  try {
    return statSync(join(path, '.git')).isDirectory()
  } catch {
    return false
  }
}

export async function discoverRepos(): Promise<Repo[]> {
  let entries
  try {
    entries = await readdir(codeRoot(), { withFileTypes: true })
  } catch {
    return []
  }
  const repos = await Promise.all(
    entries
      .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
      .map((e) => ({ name: e.name, path: join(codeRoot(), e.name) }))
      // Only main checkouts: a linked worktree has `.git` as a FILE (gitdir
      // pointer), not a directory — those appear under their parent's worktree
      // list instead of as their own top-level repo.
      .filter(({ path }) => isMainCheckout(path))
      .map(({ name, path }) => loadRepo(name, path))
  )
  repos.sort((a, b) => a.name.localeCompare(b.name))
  return repos
}

function sanitizeBranchForPath(branch: string): string {
  return branch.replace(/[^\w.-]+/g, '-')
}

// The feature-dir (branch-first) worktree root for a branch: `.worktrees/<branch>/`.
// A bound multi-repo session's cwd — each repo's worktree lands at
// `.worktrees/<branch>/<repo>`, so the whole feature is under one dir.
export function featureDirFor(branch: string): string {
  return join(worktreeRoot(), sanitizeBranchForPath(branch))
}

// Create (or reuse) a worktree for `branch` at an explicit `dest`. Shared by the
// per-repo `.worktrees/<repo>/<branch>` layout and the feature-dir
// `.worktrees/<branch>/<repo>` layout.
async function createWorktreeAt(
  repoPath: string,
  branch: string,
  dest: string,
  fromRef?: string
): Promise<Worktree> {
  const registered = parseWorktreeList(await git(repoPath, ['worktree', 'list', '--porcelain']))
  const reusable = reusableWorktreeAt(registered, dest, branch)
  if (reusable) return reusable

  const branchExists =
    (await tryGit(repoPath, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`])) !== null

  if (branchExists) {
    // git won't let a worktree use a branch that's already checked out in the
    // main checkout. If that's where it is, move the main checkout to the default
    // branch first to free it (no --force, so uncommitted changes move with it).
    const mainCurrent = await tryGit(repoPath, ['symbolic-ref', '--short', 'HEAD'])
    if (mainCurrent === branch) {
      const def = await detectDefaultBranch(repoPath)
      if (def && def !== branch) await git(repoPath, ['checkout', def])
    }
    await git(repoPath, ['worktree', 'add', dest, branch])
  } else {
    await git(repoPath, ['worktree', 'add', '-b', branch, dest, fromRef || 'HEAD'])
  }

  const list = parseWorktreeList(await git(repoPath, ['worktree', 'list', '--porcelain']))
  return (
    list.find((w) => w.path === dest) ?? {
      path: dest,
      branch,
      head: null,
      isMain: false,
      locked: false
    }
  )
}

export async function addWorktree(
  repoPath: string,
  branch: string,
  fromRef?: string
): Promise<Worktree> {
  const repoName = repoPath.split('/').filter(Boolean).pop() ?? 'repo'
  return createWorktreeAt(
    repoPath,
    branch,
    join(worktreeRoot(), repoName, sanitizeBranchForPath(branch)),
    fromRef
  )
}

// A repo's worktree under a feature dir (`.worktrees/<branch>/<repo>`) — for a bound
// multi-repo session whose cwd is that feature dir.
export async function addFeatureWorktree(
  repoPath: string,
  branch: string,
  fromRef?: string
): Promise<Worktree> {
  const repoName = repoPath.split('/').filter(Boolean).pop() ?? 'repo'
  return createWorktreeAt(repoPath, branch, join(featureDirFor(branch), repoName), fromRef)
}

export async function removeWorktree(
  repoPath: string,
  worktreePath: string,
  force = false
): Promise<void> {
  // Plain remove refuses a dirty/locked worktree; force discards its changes and
  // removes it anyway (after the user confirms). Prune cleans stale entries.
  await git(repoPath, ['worktree', 'remove', ...(force ? ['--force'] : []), worktreePath])
  if (force) await tryGit(repoPath, ['worktree', 'prune'])
  await dropEmptyFeatureDir(worktreePath)
}

// `git worktree remove` deletes `.worktrees/<feature>/<repo>` and leaves the feature
// dir behind. Nothing else ever removed it, so every cleaned-up multi-repo feature
// left an empty folder — eighteen of them had piled up before anyone noticed.
//
// Scoped to the feature-dir layout on purpose: a worktree created the sibling way
// (`<codeRoot>/<repo>-<name>`) has the code root as its parent, and rmdir must never
// be pointed at that. rmdir itself is the second guard — it refuses a non-empty
// directory, so a sibling repo's worktree still in there keeps the dir alive.
async function dropEmptyFeatureDir(worktreePath: string): Promise<void> {
  const parent = dirname(resolve(worktreePath))
  if (dirname(parent) !== worktreeRoot()) return
  try {
    await rmdir(parent)
  } catch {
    /* not empty (another repo's worktree lives here) or already gone */
  }
}

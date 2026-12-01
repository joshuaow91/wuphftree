import type {
  Worktree,
  WorktreeCleanupEntry,
  WorktreeCleanupResult,
  WorktreeCleanupStatus
} from '@shared/types'
import { devStack } from '../devstack/DevStackService'
import { getSettings, setSettings } from '../settings/SettingsStore'
import { sessionBindings } from '../session/SessionBindingStore'
import { changedFiles, preflightCleanup } from '../session/sessionCleanup'
import { deleteBranches } from './BranchService'
import { detectDefaultBranch } from './defaultBranch'
import { tryGit } from './exec'
import { discoverRepos, removeWorktree } from './WorktreeService'

let running = false
let lastRunAt: number | null = null
let lastResults: WorktreeCleanupResult[] = []
let anchor = Date.now()
let inactive = new Set<string>()

function unsafeReason(
  pre: Awaited<ReturnType<typeof preflightCleanup>>,
  discardLocalChanges: boolean
): string | null {
  if (pre.blocked.length) return pre.blocked.join('; ')
  for (const repo of pre.repos) {
    if (repo.otherSession) return `${repo.repo}: also belongs to another session`
    if (discardLocalChanges) continue
    if (repo.sourceFiles.length || repo.configFiles.length)
      return `${repo.repo}: uncommitted changes`
    if (!repo.branch) return `${repo.repo}: branch could not be resolved`
    if (repo.aheadOfPr) return `${repo.repo}: local tip differs from its merged PR`
    if (repo.prUnknown && repo.ownCommits !== 0) return `${repo.repo}: branch is not proven merged`
  }
  return null
}

/** Automation stays safe; confirmed archived deletion can discard local work. */
export async function cleanupSessionWorktrees(
  sessionId: string,
  discardLocalChanges = false
): Promise<WorktreeCleanupResult> {
  const binding = sessionBindings.get(sessionId)
  const base = {
    sessionId,
    branch: binding?.branch ?? null,
    worktrees: Object.keys(binding?.worktrees ?? {}).length
  }
  if (!binding) return { ...base, status: 'skipped', detail: 'no bound worktrees' }

  try {
    const pre = await preflightCleanup(sessionId, !discardLocalChanges)
    const reason = unsafeReason(pre, discardLocalChanges)
    if (reason) return { ...base, status: 'skipped', detail: reason }

    await Promise.all(
      pre.repos
        .map((repo) => repo.worktreePath)
        .filter((path): path is string => !!path)
        .map((path) => devStack.stop(path))
    )
    const survivors: Record<string, string> = {}
    const branchFailures: string[] = []
    for (const repo of pre.repos) {
      try {
        if (repo.worktreePath)
          await removeWorktree(repo.repoPath, repo.worktreePath, discardLocalChanges)
      } catch (error) {
        if (repo.worktreePath) survivors[repo.repo] = repo.worktreePath
        continue
      }
      if (repo.branch) {
        const deleted = await deleteBranches(repo.repoPath, [repo.branch], true)
        if (deleted.failed.length) branchFailures.push(`${repo.repo}: ${deleted.failed[0].error}`)
        else devStack.releaseBranch(repo.branch)
      }
    }
    if (Object.keys(survivors).length) {
      sessionBindings.set({ ...binding, worktrees: survivors })
      return { ...base, status: 'error', detail: 'some worktrees could not be removed' }
    }
    sessionBindings.remove(sessionId)
    return {
      ...base,
      status: 'cleaned',
      detail: branchFailures.length
        ? `worktrees removed; local branches left: ${branchFailures.join('; ')}`
        : 'removed safe worktrees and local branches'
    }
  } catch (error) {
    return {
      ...base,
      status: 'error',
      detail: error instanceof Error ? error.message : String(error)
    }
  }
}

export function setInactiveWorktreeSessions(sessionIds: Iterable<string>): void {
  inactive = new Set(sessionIds)
}

async function entries(): Promise<WorktreeCleanupEntry[]> {
  const bindings = sessionBindings.all()
  const owners = new Map(
    bindings.flatMap((binding) =>
      Object.values(binding.worktrees).map((path) => [path, binding.sessionId] as const)
    )
  )
  return (await discoverRepos()).flatMap((repo) =>
    repo.worktrees
      .filter((worktree) => !worktree.isMain)
      .map((worktree) => {
        const sessionId = owners.get(worktree.path) ?? null
        return {
          repo: repo.name,
          path: worktree.path,
          branch: worktree.branch,
          sessionId,
          group: sessionId ? (inactive.has(sessionId) ? 'archived' : 'active') : 'unbound'
        }
      })
  )
}

async function cleanupUnbound(
  repoPath: string,
  worktree: Worktree
): Promise<WorktreeCleanupResult> {
  const base = { sessionId: '', branch: worktree.branch, worktrees: 1 }
  if (!worktree.branch) return { ...base, status: 'skipped', detail: 'detached worktree' }
  const readable = await tryGit(worktree.path, ['status', '--porcelain'])
  if (readable === null || (await changedFiles(worktree.path)).length)
    return { ...base, status: 'skipped', detail: 'uncommitted changes or unreadable worktree' }
  const def = await detectDefaultBranch(repoPath)
  const own = def && (await tryGit(worktree.path, ['rev-list', '--count', `${def}..HEAD`]))
  if (own !== '0') return { ...base, status: 'skipped', detail: 'branch contains unbound commits' }
  try {
    await devStack.stop(worktree.path)
    await removeWorktree(repoPath, worktree.path)
    const deleted = await deleteBranches(repoPath, [worktree.branch], true)
    if (!deleted.failed.length) devStack.releaseBranch(worktree.branch)
    return { ...base, status: 'cleaned', detail: 'removed empty unbound worktree' }
  } catch (error) {
    return {
      ...base,
      status: 'error',
      detail: error instanceof Error ? error.message : String(error)
    }
  }
}

export async function runWorktreeCleanup(): Promise<WorktreeCleanupResult[]> {
  if (running) return lastResults
  running = true
  try {
    const results: WorktreeCleanupResult[] = []
    for (const binding of sessionBindings.all()) {
      if (!inactive.has(binding.sessionId)) continue
      results.push(await cleanupSessionWorktrees(binding.sessionId))
    }
    const bindings = new Set(
      sessionBindings.all().flatMap((binding) => Object.values(binding.worktrees))
    )
    for (const repo of await discoverRepos())
      for (const worktree of repo.worktrees)
        if (!worktree.isMain && !bindings.has(worktree.path))
          results.push(await cleanupUnbound(repo.path, worktree))
    lastResults = results
    lastRunAt = Date.now()
    anchor = lastRunAt
    setSettings({ lastWorktreeCleanupAt: lastRunAt })
    return results
  } finally {
    running = false
  }
}

export async function worktreeCleanupStatus(): Promise<WorktreeCleanupStatus> {
  const bindings = sessionBindings.all()
  const found = await entries()
  return {
    interval: getSettings().autoCleanupWorktrees,
    lastRunAt,
    running,
    bindings: bindings.length,
    worktrees: found.length,
    entries: found,
    results: lastResults
  }
}

export function registerWorktreeCleanupSchedule(): void {
  lastRunAt = getSettings().lastWorktreeCleanupAt || null
  anchor = lastRunAt ?? Date.now()
  const runIfDue = (): void => {
    const interval = getSettings().autoCleanupWorktrees
    const period = interval === 'daily' ? 86_400_000 : interval === 'weekly' ? 604_800_000 : 0
    if (period && !running && Date.now() - anchor >= period) void runWorktreeCleanup()
  }
  setTimeout(runIfDue, 15_000)
  setInterval(() => {
    runIfDue()
  }, 10 * 60_000)
}

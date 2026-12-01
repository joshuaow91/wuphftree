import { ipcMain } from 'electron'
import { IPC } from '@shared/ipc'
import type { BranchDeleteResult, Repo, RepoBranchStatus, Worktree } from '@shared/types'
import { addWorktree, branchOf, discoverRepos, removeWorktree } from './WorktreeService'
import { devStack } from '../devstack/DevStackService'
import {
  behindCommits,
  branchStatus,
  checkoutBranch,
  deleteBranches,
  pullDefault
} from './BranchService'
import {
  cleanupSessionWorktrees,
  runWorktreeCleanup,
  worktreeCleanupStatus
} from './WorktreeCleanup'

export function registerWorktreeIpc(): void {
  ipcMain.handle(IPC.worktree.listRepos, (): Promise<Repo[]> => discoverRepos())

  ipcMain.handle(
    IPC.worktree.add,
    (_e, repoPath: string, branch: string, fromRef?: string): Promise<Worktree> =>
      addWorktree(repoPath, branch, fromRef)
  )

  ipcMain.handle(
    IPC.worktree.remove,
    (_e, repoPath: string, worktreePath: string, force?: boolean): Promise<void> =>
      removeWorktree(repoPath, worktreePath, force)
  )

  ipcMain.handle(IPC.worktree.branchOf, (_e, cwd: string): Promise<string | null> => branchOf(cwd))
  ipcMain.handle(IPC.worktree.cleanupStatus, () => worktreeCleanupStatus())
  ipcMain.handle(IPC.worktree.cleanupRun, () => runWorktreeCleanup())
  ipcMain.handle(IPC.worktree.cleanupSession, (_e, sessionId: string) =>
    cleanupSessionWorktrees(sessionId)
  )

  ipcMain.handle(
    IPC.branch.status,
    (_e, repoPath: string, fetch?: boolean): Promise<RepoBranchStatus> =>
      branchStatus(repoPath, fetch)
  )
  ipcMain.handle(IPC.branch.pullDefault, (_e, repoPath: string): Promise<void> =>
    pullDefault(repoPath)
  )
  ipcMain.handle(IPC.branch.behindCommits, (_e, repoPath: string) => behindCommits(repoPath))
  ipcMain.handle(IPC.branch.checkout, (_e, repoPath: string, branch: string): Promise<void> =>
    checkoutBranch(repoPath, branch)
  )
  ipcMain.handle(
    IPC.branch.delete,
    async (_e, repoPath: string, names: string[], force?: boolean): Promise<BranchDeleteResult> => {
      const res = await deleteBranches(repoPath, names, force)
      // A deleted branch gives its proxy slug and ports back to the pools. Both are
      // fixed-size, and holding a slot for a branch that no longer exists eventually
      // pushes a live branch onto an unregistered proxy host where WorkOS sign-in
      // fails. Only the ones that actually went — a failed delete keeps its slot.
      const failed = new Set(res.failed.map((f) => f.name))
      for (const name of names) if (!failed.has(name)) devStack.releaseBranch(name)
      return res
    }
  )
}

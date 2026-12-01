import { resolve } from 'path'
import type { Worktree } from '@shared/types'

export function reusableWorktreeAt(
  worktrees: Worktree[],
  destination: string,
  branch: string
): Worktree | undefined {
  const existing = worktrees.find((worktree) => resolve(worktree.path) === resolve(destination))
  if (!existing) return undefined
  if (existing.branch !== branch)
    throw new Error(
      `Worktree destination ${destination} already uses ${existing.branch ?? 'a detached HEAD'}, not ${branch}.`
    )
  return existing
}

import { basename, dirname, resolve } from 'path'
import { tryGit } from '../git/exec'
import { DEFAULT_BRANCHES } from '../git/defaultBranch'
import { sessionBindings } from './SessionBindingStore'
import type { SessionBinding } from '@shared/types'

// The default branch is never bound — a session on main/master (or the main checkout)
// stays on canonical ports and the current cwd-based inference.
// Resolver git: trimmed stdout, or '' on any failure (a missing repo is a normal case
// here, not an error to surface).
const git = async (cwd: string, args: string[]): Promise<string> => (await tryGit(cwd, args)) ?? ''

// Return a session's binding, deriving + caching one from its cwd when the cwd is a
// linked git worktree on a non-default branch. This unifies "record on creation" and
// "backfill existing": any session whose cwd is a worktree gets a binding the first
// time it's asked for; everything else (main checkout, umbrella, default branch)
// returns undefined and keeps today's cwd/transcript inference.
export async function ensureBinding(
  sessionId: string,
  cwd: string
): Promise<SessionBinding | undefined> {
  const existing = sessionBindings.get(sessionId)
  if (existing) return existing
  if (!cwd) return undefined

  // A linked worktree's git-dir (…/.git/worktrees/<name>) differs from its common-dir
  // (…/.git); a main checkout's are the same. Resolve both against cwd so the compare
  // works whether git returns relative or absolute paths.
  const gitDir = await git(cwd, ['rev-parse', '--git-dir'])
  const commonDir = await git(cwd, ['rev-parse', '--git-common-dir'])
  if (!gitDir || !commonDir) return undefined
  if (resolve(cwd, gitDir) === resolve(cwd, commonDir)) return undefined // main checkout, not a worktree

  const branch = await git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'])
  if (!branch || branch === 'HEAD' || DEFAULT_BRANCHES.has(branch)) return undefined

  const top = (await git(cwd, ['rev-parse', '--show-toplevel'])) || cwd
  // common-dir is <repo>/.git, so its parent's basename is the repo name.
  const repo = basename(dirname(resolve(cwd, commonDir)))
  return sessionBindings.set({ sessionId, branch, worktrees: { [repo]: top } })
}

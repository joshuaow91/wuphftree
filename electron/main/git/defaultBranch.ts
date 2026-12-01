import { tryGit } from './exec'

// One home for "what is this repo's default/trunk branch." Previously five copies
// probed it differently (local refs/heads vs remote refs/remotes/origin) with
// divergent fallbacks (null vs 'main') — a latent bug: a master repo (example_server,
// example_form) whose local `main` happened to exist would resolve to 'main'. This
// superset probe fixes that for every caller.

// Names treated as a repo's default/trunk branch. A session on one of these stays on
// canonical ports and today's cwd-based inference — it isn't "a feature".
export const DEFAULT_BRANCHES = new Set(['main', 'master'])

export function isDefaultBranch(branch: string | null | undefined): boolean {
  return !!branch && DEFAULT_BRANCHES.has(branch)
}

/**
 * The repo's default branch NAME (no remote prefix). Order: origin/HEAD's symref
 * (authoritative) → remote `origin/main|master` (worktrees / never-fetched HEAD, where
 * a local main/master may not exist) → local `main|master` (a purely-local repo) →
 * `fallback` (default null).
 */
export async function detectDefaultBranch(
  repoPath: string,
  opts?: { fallback?: string | null }
): Promise<string | null> {
  const fallback = opts?.fallback ?? null
  const sym = await tryGit(repoPath, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])
  if (sym) return sym.replace(/^origin\//, '')
  for (const b of ['main', 'master'])
    if (
      (await tryGit(repoPath, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${b}`])) !==
      null
    )
      return b
  for (const b of ['main', 'master'])
    if ((await tryGit(repoPath, ['show-ref', '--verify', '--quiet', `refs/heads/${b}`])) !== null)
      return b
  return fallback
}

/**
 * The default branch as an origin-qualified diff base ref, e.g. 'origin/main'. For the
 * Changes tab's "vs default" view. Falls back to 'HEAD' when no origin default is found.
 */
export async function defaultBase(repoPath: string): Promise<string> {
  const head = await tryGit(repoPath, ['rev-parse', '--abbrev-ref', 'origin/HEAD'])
  if (head && head !== 'origin/HEAD') return head
  for (const b of ['main', 'master'])
    if (await tryGit(repoPath, ['rev-parse', '--verify', `origin/${b}`])) return `origin/${b}`
  return 'HEAD'
}

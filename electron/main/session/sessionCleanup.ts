import { readFileSync } from 'fs'
import { dirname, join, resolve } from 'path'
import { tryGit } from '../git/exec'
import { detectDefaultBranch } from '../git/defaultBranch'
import { sessionBindings } from './SessionBindingStore'
import { prHead } from '../github/GitHubService'
import { getSessionShipped } from '../claude/sessionShipped'
import type { CleanupPreflight, CleanupRepo } from '@shared/types'

// Everything the "clean up a shipped session" confirm has to state BEFORE anything is
// deleted. Gathered in main because it's git + gh + the binding store; the renderer
// already owns every verb that executes it (stop stack, kill session, remove worktree,
// delete branch), so this adds one read and no new mutation path.
//
// Scope comes from the BINDING, never from the shipped PRs. Which branch a session
// works in is the present-tense question the binding exists to answer; inferring it
// from a PR is exactly the guess that would eventually delete someone else's branch.
// A session with no binding therefore has nothing to remove but itself — which is also
// true in practice: an unbound session works in the main checkout, where there is no
// worktree to remove and switching the checkout off its branch is not something to
// automate behind one click.

// Uncommitted files that are SUPPOSED to be uncommitted. Flipping WorkOS or Mongo
// between dev and prod dirties exactly these, so counting them as unfinished work
// would fire the warning on every single cleanup — and a warning that always fires is
// one you learn to click through before the day it matters.
const LOCAL_CONFIG = [
  /(^|\/)\.env(\.|$)/,
  /(^|\/)development\.xml$/,
  /(^|\/)\.idea\//,
  /(^|\/)\.vscode\//,
  /(^|\/)\.DS_Store$/,
  /(^|\/)local\.properties$/,
  // The worktree-setup hook rewrites both of these in every worktree it creates, so
  // without them the confirm called almost every cleanup "unfinished work" — the
  // always-fires warning this list exists to prevent.
  /(^|\/)\.husky\//,
  /(^|\/)application-development\.properties$/
]

function isLocalConfig(path: string): boolean {
  return LOCAL_CONFIG.some((re) => re.test(path))
}

const MANAGED_HOOK_MARKERS = [
  'wuphftree:prod-cred-guard',
  'wuphftree:vite-dev-proxy-guard'
]

function normalizeManagedRuntimeFile(path: string, text: string): string {
  if (/(^|\/)\.husky\/pre-commit$/.test(path)) {
    let normalized = text
    for (const marker of MANAGED_HOOK_MARKERS) {
      const escaped = marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      normalized = normalized.replace(
        new RegExp(`\\n?# >>> ${escaped} >>>[\\s\\S]*?# <<< ${escaped} <<<\\n?`, 'g'),
        '\n'
      )
    }
    return normalized.replace(/\n{3,}/g, '\n\n').trim()
  }

  const keys = /(^|\/)\.env\.local$/.test(path)
    ? ['VITE_WORKOS_CLIENT_ID']
    : /(^|\/)application-development\.properties$/.test(path)
      ? [
          'example.values.workosClientId',
          'example.values.workosApiKey',
          'example.values.workosOrganizationId',
          'example.mongo.connection-string'
        ]
      : []
  if (!keys.length) return text
  const keySet = new Set(keys)
  return text
    .split('\n')
    .map((line) => {
      const match = /^\s*#?\s*([^=\s]+)\s*=\s*(.*)$/.exec(line)
      return match && keySet.has(match[1]) ? `${match[1]}=${match[2].trim()}` : line
    })
    .join('\n')
}

export function isOnlyManagedRuntimeChange(
  path: string,
  committed: string,
  current: string
): boolean {
  return normalizeManagedRuntimeFile(path, committed) === normalizeManagedRuntimeFile(path, current)
}

/** `git status --porcelain` paths, with the status prefix stripped. */
export async function changedFiles(cwd: string): Promise<string[]> {
  const out = await tryGit(cwd, ['status', '--porcelain'])
  if (!out) return []
  const files = out
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const p = l.slice(2).trim()
      // Renames read "old -> new"; the new path is the one that exists.
      const arrow = p.indexOf(' -> ')
      return arrow >= 0 ? p.slice(arrow + 4) : p
    })
  const unmanaged: string[] = []
  for (const path of files) {
    const committed = await tryGit(cwd, ['show', `HEAD:${path}`])
    let current: string | null = null
    try {
      current = readFileSync(join(cwd, path), 'utf8')
    } catch {
      /* deleted, binary, or unreadable remains a real change */
    }
    if (
      committed === null ||
      current === null ||
      !isOnlyManagedRuntimeChange(path, committed, current)
    )
      unmanaged.push(path)
  }
  return unmanaged
}

export async function preflightCleanup(
  sessionId: string,
  checkMerged = true
): Promise<CleanupPreflight> {
  const binding = sessionBindings.get(sessionId)
  const shipped = checkMerged ? await getSessionShipped(sessionId) : { merged: [] }
  const blocked: string[] = []
  const repos: CleanupRepo[] = []

  if (!binding) {
    return {
      sessionId,
      repos: [],
      blocked: [],
      note: 'No worktree recorded for this session — cleanup will just close it.'
    }
  }

  // A branch another session is bound to is not ours to delete, whatever its PRs say.
  const others = sessionBindings.all().filter((b) => b.sessionId !== sessionId)

  for (const [repo, worktreePath] of Object.entries(binding.worktrees)) {
    // The repo to run `git -C` against for the branch delete. It CANNOT be the worktree:
    // that directory is removed first, and git then fails with ENOENT on its own cwd.
    // A linked worktree's common-dir is <mainRepo>/.git, so its parent is the root.
    const commonDir = await tryGit(worktreePath, ['rev-parse', '--git-common-dir'])
    const repoPath = commonDir ? dirname(resolve(worktreePath, commonDir)) : worktreePath
    // The LIVE branch, not the recorded one: a feature/wip-* → real-name rename leaves
    // binding.branch stale, and deleting a stale name would either no-op or hit the
    // wrong branch.
    const branch = (await tryGit(worktreePath, ['rev-parse', '--abbrev-ref', 'HEAD'])) || null
    const files = branch ? await changedFiles(worktreePath) : []
    const sourceFiles = files.filter((f) => !isLocalConfig(f))
    const configFiles = files.filter(isLocalConfig)

    // Squash-merging means ancestry can never tell "these commits were squashed in"
    // from "these are new since the merge" — every branch looks unmerged forever. So
    // compare SHAs instead: the local tip against the head the PR was merged from.
    //
    // The PR has to be this REPO's (SessionRef.repo is owner/name, the binding keys on
    // the folder) and provably this BRANCH's (its headRefName must match) — otherwise
    // we'd be checking the local branch against an unrelated PR's head and calling a
    // mismatch "unshipped work".
    let aheadOfPr = false
    let prNumber: number | null = null
    let prUnknown = false
    if (branch && checkMerged) {
      const forRepo = shipped.merged
        .filter((r) => r.repo.split('/').pop() === repo)
        .sort((a, b) => b.number - a.number)
      const tip = await tryGit(worktreePath, ['rev-parse', 'HEAD'])
      let matched = false
      for (const r of forRepo) {
        const head = await prHead(r.repo, r.number)
        if (!head || head.headRefName !== branch) continue
        matched = true
        prNumber = r.number
        // Only claim "ahead" when both SHAs are known: an unknown must neither
        // authorise a delete nor block one on a guess.
        // No tip means no evidence. Treat it as unproven rather than as agreement:
        // the whole point of the SHA check is that squash-merging leaves git unable to
        // vouch for this branch by any other means.
        if (!tip) matched = false
        else if (head.oid && tip !== head.oid) aheadOfPr = true
        break
      }
      // No merged PR was ever opened FROM this branch. The session shipped something,
      // but not from here — so this branch is unproven on PR evidence alone.
      if (!matched) prUnknown = true
    }

    // Commits this branch has that the trunk doesn't. Zero means the branch holds
    // nothing: a repo pulled into a feature only to run the stack while testing another
    // repo's PR never gets commits of its own, and deleting it cannot lose work. That
    // distinction is what separates "scratch" from "real work that never shipped" —
    // without it, cleanup leaves half the mess behind on every multi-repo feature.
    let ownCommits = 0
    if (branch && checkMerged) {
      const def = await detectDefaultBranch(repoPath, { fallback: 'main' })
      const n = def
        ? await tryGit(worktreePath, ['rev-list', '--count', `${def}..${branch}`])
        : null
      // Unknown counts as "has work": never let a failed probe authorise a delete.
      ownCommits = n === null ? -1 : Number(n) || 0
    }

    const clash = others.find(
      (b) =>
        (branch && b.branch === branch) ||
        Object.values(b.worktrees).some((path) => resolve(path) === resolve(worktreePath))
    )
    if (clash)
      blocked.push(`${repo}: ${branch} is also bound to session ${clash.sessionId.slice(0, 8)}`)

    repos.push({
      repo,
      repoPath,
      worktreePath,
      branch,
      configFiles,
      sourceFiles,
      aheadOfPr,
      prUnknown,
      ownCommits,
      prNumber,
      otherSession: clash?.sessionId ?? null
    })
  }

  return { sessionId, repos, blocked }
}

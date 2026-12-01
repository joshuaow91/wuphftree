import { useState } from 'react'
import type { AgentProviderId, Repo } from '@shared/types'
import type { BranchIndex, BranchRow } from './useBranchIndex'
import type { ContextMenuItem } from '../components/ContextMenu'
import { gitBusy } from '../lib/gitBusy'
import { alertDialog, confirmDialog } from '../components/Confirm'
import { launchClaude } from '../lib/launchClaude'
import { rocketBus } from '../lib/rocketBus'
import { useSettings } from '../lib/settingsStore'
import { readyWebApps } from './previewReadiness'

// Vocabulary and row-shaping shared by the two surfaces that render a feature: the
// Active-work section (RepoTree) and the session rows (Sidebar). One implementation,
// so a repo can't be named one thing in one list and another in the other.

// A "feature" = a branch name shared across repos (the multi-repo-branch convention:
// same name in every affected repo). Strip the type prefix and lift a leading ticket
// number so the feature reads as its human slug + a #id.
const BRANCH_PREFIX = /^(feature|feat|fix|bugfix|hotfix|chore|release|refactor|exp|experiment)\//i

export function featureOf(branch: string): { branch: string; name: string; ticket?: string } {
  const slug = branch.replace(BRANCH_PREFIX, '')
  const m = slug.match(/^(\d+)-(.+)$/)
  return { branch, name: m ? m[2] : slug, ticket: m ? m[1] : undefined }
}

export function isDoNotMerge(title?: string): boolean {
  return !!title && /^\s*\[(do not merge|dnm|wip)\]/i.test(title)
}

export function displayRepo(name: string): string {
  return name
}

export function shortRepo(repo: string): string {
  return displayRepo(repo).replace(/^example[_-]/i, '')
}

// Which editor `openInEditor` will open: the main process detects a Gradle/Maven
// repo and opens IntelliJ, everything else VS Code. Every Java server here ends in
// `_server`/`-server`, so match that for an accurate tooltip without a per-row IPC.
export function editorForRepo(repo: string): string {
  return /(?:_|-)server$/.test(repo) ? 'IntelliJ' : 'VS Code'
}

/** Repos whose dev stack is launched against a WorkOS environment. */
export const WORKOS_REPOS = new Set(['example_server', 'example_dashboard'])

// `checkedOut` and `openPrs` are two lenses over the same branches, so a branch that
// is both checked out AND has an open PR appears in both — folding them without this
// merge renders that repo twice in one feature. Each lens carries only the fields it
// knows about, so the merge unions them rather than picking a winner.
export function mergeBranchRows(...lists: BranchRow[][]): BranchRow[] {
  const byRepoBranch = new Map<string, BranchRow>()
  for (const r of lists.flat()) {
    const k = `${r.repo} ${r.branch}`
    const prev = byRepoBranch.get(k)
    if (!prev) {
      byRepoBranch.set(k, r)
      continue
    }
    byRepoBranch.set(k, {
      ...prev,
      pr: prev.pr ?? r.pr,
      dirty: prev.dirty ?? r.dirty,
      worktree: prev.worktree || r.worktree,
      merged: prev.merged || r.merged,
      servingPort: prev.servingPort ?? r.servingPort
    })
  }
  return [...byRepoBranch.values()]
}

/** Serving first, then dirty, then worktrees — most-live first, then by repo name. */
export function sortFeatureEntries(entries: BranchRow[]): BranchRow[] {
  const rank = (r: BranchRow): number =>
    r.servingPort != null ? 0 : r.dirty ? 1 : r.worktree ? 2 : 3
  return [...entries].sort((a, b) => rank(a) - rank(b) || a.repo.localeCompare(b.repo))
}

// The verbs a BRANCH row supports. Lives here for the same reason the feature verbs
// do: both surfaces that render a repo-on-a-branch — the Repos tree and a session's
// expanded repo list — have to offer the same menu, and these delete worktrees and
// branches, so a divergence between the two lists is expensive rather than untidy.
export function branchMenuItems(row: BranchRow, run: FeatureActions['run']): ContextMenuItem[] {
  return [
    ...(row.inMain
      ? []
      : [
          {
            label: row.remoteOnly ? 'Fetch & check out in main' : 'Check out in main',
            icon: 'branch',
            onClick: () =>
              void run(row.key, async () => {
                // No local branch yet: fetch so origin/<branch> exists for git
                // to create a tracking branch from.
                if (row.remoteOnly) await window.api.branch.status(row.repoPath, true)
                await window.api.branch.checkout(row.repoPath, row.branch)
              })
          }
        ]),
    ...(row.worktree
      ? [
          {
            label: 'Remove worktree',
            icon: 'trash',
            onClick: () =>
              void run(row.key, () => window.api.worktree.remove(row.repoPath, row.cwd as string))
          }
        ]
      : [
          {
            label: 'Open as worktree',
            icon: 'worktree',
            onClick: () =>
              void run(row.key, async () => {
                // If the branch is sitting in the main checkout, adding a worktree
                // for it moves the main checkout off it first — confirm that side
                // effect before it happens.
                if (row.inMain) {
                  const ok = await confirmDialog({
                    title: `Move ${row.branch} into its own worktree?`,
                    detail: `It's checked out in the main checkout — that checkout switches to the default branch first (your uncommitted changes move with it).`,
                    confirmLabel: 'Move'
                  })
                  if (!ok) return
                }
                await window.api.worktree.add(row.repoPath, row.branch)
              })
          }
        ]),
    ...(row.cwd
      ? [
          {
            label: 'Start session here',
            icon: 'bot',
            onClick: () =>
              void launchClaude({ cwd: row.cwd as string, label: featureOf(row.branch).name })
          }
        ]
      : []),
    ...(row.pr
      ? [
          {
            label: `Open PR #${row.pr.number}`,
            icon: 'pr',
            onClick: () => void window.api.system.openExternal(row.pr!.url)
          }
        ]
      : []),
    {
      label: 'Copy branch name',
      icon: 'copy',
      onClick: () => void window.api.system.writeClipboard(row.branch)
    },
    ...(row.remoteOnly
      ? []
      : [
          {
            label: row.worktree ? 'Delete branch + worktree' : 'Delete branch',
            icon: 'trash',
            danger: true,
            onClick: () => {
              void (async () => {
                // Deleting a branch checked out in a worktree removes the worktree
                // with --force, so say that plainly rather than discovering it after.
                const ok = await confirmDialog({
                  title: row.worktree
                    ? `Delete ${row.branch} and remove its worktree?`
                    : `Delete branch ${row.branch}?`,
                  detail: row.worktree
                    ? `${row.cwd}\n\nUncommitted changes there are discarded.`
                    : row.inMain
                      ? `It's checked out in the main checkout — that checkout switches off this branch first (your uncommitted changes move with it).`
                      : undefined,
                  confirmLabel: 'Delete',
                  danger: true
                })
                if (!ok) return
                void run(row.key, async () => {
                  // force=false so git refuses to bin unmerged work silently.
                  const res = await window.api.branch.delete(row.repoPath, [row.branch], false)
                  if (!res.failed.length) return
                  const err = res.failed[0].error
                  if (!/not fully merged/i.test(err))
                    return void alertDialog('Could not delete', err)
                  const force = await confirmDialog({
                    title: `${row.branch} isn't fully merged. Delete it anyway?`,
                    confirmLabel: 'Force delete',
                    danger: true
                  })
                  if (force) await window.api.branch.delete(row.repoPath, [row.branch], true)
                })
              })()
            }
          }
        ])
  ]
}

/** The minimum a feature has to be for these actions to work on it. */
export interface FeatureTarget {
  /** The branch — also the worktree name a new repo gets cut on. */
  branch: string
  entries: BranchRow[]
}

export interface FeatureActions {
  /** Run a mutating git/devstack call with error reporting and an index refresh. */
  run: (key: string, fn: () => Promise<unknown>) => Promise<void>
  startStack: (
    repoName: string,
    cwd: string,
    env?: { workos?: 'dev' | 'prod'; mongo?: 'dev' | 'prod' }
  ) => Promise<unknown>
  stopStack: (cwd: string) => Promise<unknown>
  startFeature: (f: FeatureTarget, env: 'dev' | 'prod') => void
  stopFeature: (f: FeatureTarget) => void
  /** Every running web app in the feature, each with its own preview URL. */
  runningWebApps: (f: FeatureTarget) => { repo: string; url: string }[]
  addRepoToFeature: (f: FeatureTarget, repo: Repo, sessionId?: string) => void
  addReposToSession: (
    sessionId: string,
    providerId: AgentProviderId,
    repos: Repo[],
    feature?: FeatureTarget
  ) => void
  envFor: (repo: string) => { workos?: 'dev' | 'prod'; mongo?: 'dev' | 'prod' }
  isRunning: (f: FeatureTarget) => boolean
  isStarting: (f: FeatureTarget) => boolean
}

// The verbs a feature supports, shared by Active work and the session rows. They were
// private to RepoTree; a second caller means one copy or two that drift — and these
// mutate worktrees and dev stacks, so drift here is expensive.
export function useFeatureActions(index: BranchIndex): FeatureActions {
  const { refresh } = index
  const settings = useSettings()
  const workosDefault = settings?.workosEnv ?? 'dev'
  const mongoDefault = settings?.mongoEnv ?? 'dev'
  const [, setBusy] = useState<string | null>(null)

  const envFor = (
    repo: string
  ): { profile?: 'dev' | 'prod'; workos?: 'dev' | 'prod'; mongo?: 'dev' | 'prod' } => ({
    profile: 'dev',
    workos: WORKOS_REPOS.has(repo) ? workosDefault : undefined,
    mongo: repo === 'example_server' ? mongoDefault : undefined
  })

  const run = async (key: string, fn: () => Promise<unknown>): Promise<void> => {
    setBusy(key)
    // Hold off the branch index's 30s poll: its `git status` sweep takes the same
    // index.lock a `git stash` needs. See src/lib/gitBusy.ts.
    gitBusy.begin()
    try {
      await fn()
    } catch (e) {
      void alertDialog('That failed', e instanceof Error ? e.message : String(e))
    } finally {
      gitBusy.end()
      setBusy(null)
      refresh()
    }
  }

  // Dev-stack start/stop, keyed by the worktree cwd (per-worktree instances). The
  // rocket flourish fires from here — the controls — not the header.
  const startStack = (
    repoName: string,
    cwd: string,
    env?: { profile?: 'dev' | 'prod'; workos?: 'dev' | 'prod'; mongo?: 'dev' | 'prod' }
  ): Promise<unknown> => {
    rocketBus.fire('launch')
    return window.api.devstack.activate(repoName, cwd, env ?? envFor(repoName))
  }
  const stopStack = (cwd: string): Promise<unknown> => {
    rocketBus.fire('crash')
    return window.api.devstack.stop(cwd)
  }

  // Start / stop every runnable repo in a feature, in lock-step. WorkOS + Mongo
  // dev/prod are coupled into one env choice.
  const startFeature = (f: FeatureTarget, env: 'dev' | 'prod'): void => {
    const candidates = f.entries.filter((entry): entry is typeof entry & { cwd: string } =>
      Boolean(entry.cwd)
    )
    void Promise.all(
      candidates.map(async (entry) => ({
        entry,
        configured: await window.api.devstack.configured(entry.cwd).catch(() => false)
      }))
    ).then((checked) => {
      for (const { entry } of checked.filter((item) => item.configured))
        void run(`stack:${entry.repo}:${entry.branch}`, () =>
          startStack(entry.repo, entry.cwd, {
            profile: env,
            workos: WORKOS_REPOS.has(entry.repo) ? env : undefined,
            mongo: entry.repo === 'example_server' ? env : undefined
          })
        )

      const names = [
        ...new Set(
          checked.filter((item) => !item.configured).map(({ entry }) => displayRepo(entry.repo))
        )
      ].sort()
      if (names.length)
        void alertDialog(
          `${names.length === 1 ? 'A repository was' : 'Some repositories were'} not started`,
          `${names.join(', ')} ${names.length === 1 ? 'does' : 'do'} not have a .wuphftree/config.json yet. The other configured repositories are still starting.`
        )
    })
  }
  const stopFeature = (f: FeatureTarget): void => {
    for (const e of f.entries.filter((e) => e.servingPort != null && e.cwd))
      void run(`stack:${e.repo}:${e.branch}`, () => stopStack(e.cwd as string))
  }

  // The reverse-proxy origin (<slug>.localhost:7420) for a worktree, so same-origin
  // API/socket calls work. One entry per app rather than guessing a single one.
  const runningWebApps = readyWebApps

  // Pull another repo into this feature: cut it a worktree on the feature's branch so
  // its dev stack can run alongside the others for testing. Fetch first so the branch
  // is cut off the CURRENT origin/<default> — a stale local base silently drops
  // server-side changes the feature depends on.
  const addRepoToFeature = (f: FeatureTarget, repo: Repo, sessionId?: string): void =>
    void run(`addrepo:${f.branch}:${repo.name}`, async () => {
      if (sessionId) {
        // Bound feature: cut the worktree AND record it on the session's binding, so
        // the session's diff/logs/browser now cover the added repo too.
        await window.api.session.addRepo(sessionId, f.branch, repo.name)
      } else {
        await window.api.branch.status(repo.path, true)
        const base = repo.defaultBranch ? `origin/${repo.defaultBranch}` : undefined
        await window.api.worktree.add(repo.path, f.branch, base)
      }
    })

  const addReposToSession = (
    sessionId: string,
    providerId: AgentProviderId,
    repos: Repo[],
    feature?: FeatureTarget
  ): void => {
    const branch = feature?.branch ?? `feature/wip-${sessionId.slice(0, 8)}`
    void run(`addrepos:${branch}`, async () => {
      for (const repo of repos)
        await window.api.session.addRepo(sessionId, branch, repo.name, providerId)
    })
  }

  const isRunning = (f: FeatureTarget): boolean => f.entries.some((e) => e.servingPort != null)
  const isStarting = (f: FeatureTarget): boolean =>
    f.entries.some((e) => e.servingPort != null && !e.servingReady)

  return {
    run,
    startStack,
    stopStack,
    startFeature,
    stopFeature,
    runningWebApps,
    addRepoToFeature,
    addReposToSession,
    envFor,
    isRunning,
    isStarting
  }
}

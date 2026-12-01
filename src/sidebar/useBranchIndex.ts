import { useCallback, useEffect, useState } from 'react'
import type {
  DevService,
  DevStackEntry,
  GhPullRequest,
  Repo,
  RepoBranchStatus
} from '@shared/types'
import { useRepos } from './useRepos'
import { gitBusy } from '../lib/gitBusy'
import { jsonEqual } from '../lib/equality'

// The repos section is one flat index of branches across every repo, sorted into
// the four questions actually asked of it: where is work checked out, what has a
// live PR, what needs pulling, what can be deleted.
//
// The rule that keeps it short: a clean checkout sitting on main/master produces
// no rows at all. A branch earns a row by being checked out somewhere, having an
// open PR, or being deletable.

export interface BranchRow {
  key: string
  repo: string
  repoPath: string
  /** Where this branch is checked out, when it is. */
  cwd?: string
  branch: string
  /** Checked out in a secondary worktree (vs the main checkout). */
  worktree: boolean
  /** Checked out in the repo's main checkout. */
  inMain: boolean
  pr?: GhPullRequest
  /** The dev stack is serving this checkout on the repo's canonical port. */
  servingPort?: number
  /** The browser-facing URL for this stack — the reverse-proxy origin
   *  (http://wt-N.localhost:7420) for a worktree, or localhost:port on the default
   *  branch. This is what "open preview" should load, NOT localhost:<internal port>. */
  servingUrl?: string
  /** The process has finished booting and accepts connections. */
  servingReady?: boolean
  /** WorkOS env the serving stack was launched against. */
  servingWorkos?: 'dev' | 'prod'
  /** The PR's branch doesn't exist locally — checking it out has to fetch first. */
  remoteOnly?: boolean
  /** Uncommitted files in this checkout. */
  dirty?: number
  /** This branch's PR was merged (git may not see it — e.g. a squash-merge). */
  merged?: boolean
}

export interface PullRow {
  repo: string
  repoPath: string
  branch: string
  behind: number
}

export interface MergedRow {
  repo: string
  repoPath: string
  names: string[]
}

export interface BranchIndex {
  checkedOut: BranchRow[]
  openPrs: BranchRow[]
  /** Local branches sitting there unused — switchable, but not worth listing loudly. */
  others: BranchRow[]
  behind: PullRow[]
  merged: MergedRow[]
  repos: Repo[]
  services: DevService[]
  /** Repo names with a running dev stack. */
  runningRepos: Set<string>
  loading: boolean
  /** `fetch` also hits the network so ahead/behind counts are true. */
  refresh: (fetch?: boolean) => void
}

// 7am-7pm local, asked of the clock each tick rather than computed once — the app runs
// for days, so a window decided at mount would be wrong by the next morning.
function inFetchWindow(): boolean {
  const hour = new Date().getHours()
  return hour >= 7 && hour < 19
}

export function useBranchIndex(): BranchIndex {
  const { repos, refresh: refreshRepos } = useRepos()
  const [statuses, setStatuses] = useState<RepoBranchStatus[]>([])
  const [prs, setPrs] = useState<GhPullRequest[]>([])
  const [mergedHeads, setMergedHeads] = useState<Set<string>>(new Set())
  const [stacks, setStacks] = useState<DevStackEntry[]>([])
  const [services, setServices] = useState<DevService[]>([])
  const [dirty, setDirty] = useState<Record<string, number>>({})
  const [loading, setLoading] = useState(true)

  const load = useCallback(
    (fetch = false) => {
      if (!repos.length) return
      Promise.all(repos.map((r) => window.api.branch.status(r.path, fetch).catch(() => null)))
        .then((all) => {
          const next = all.filter((s): s is RepoBranchStatus => !!s)
          setStatuses((current) => (jsonEqual(current, next) ? current : next))
        })
        .finally(() => setLoading(false))

      // Uncommitted work is the strongest signal that a checkout is in use —
      // stronger than which branch it happens to be on.
      Promise.all(
        repos.map((r) =>
          window.api.diff
            .changes(r.path, false)
            .then((c) => [r.path, c.files.length] as const)
            .catch(() => [r.path, 0] as const)
        )
      ).then((pairs) => {
        const next = Object.fromEntries(pairs)
        setDirty((current) => (jsonEqual(current, next) ? current : next))
      })
    },
    [repos]
  )

  // Branches change from outside this app — a session checks one out, you switch in a
  // terminal — so the index can't be a one-shot read. Two cadences, because they cost
  // very different things:
  //   local  (30s + on focus) — reads .git, free, keeps checked-out state honest.
  //   fetch  (5 min, 7am-7pm local) — hits the network for every repo, so it's slow
  //                             and deliberate. This replaces the Resync button: being
  //                             behind upstream is something you should be TOLD about,
  //                             not something you have to remember to go and check.
  //                             Windowed to the working day — nothing changes upstream
  //                             overnight that can't wait until morning, and the app is
  //                             left running.
  useEffect(() => {
    load(false)
    // Never poll over a running mutation: `load` shells `git status` per repo, which
    // takes .git/index.lock — the same lock `git stash` needs inside a pull. The
    // mutation refreshes on completion, so skipping a tick costs nothing.
    const onFocus = (): void => {
      if (!gitBusy.active()) load(false)
    }
    window.addEventListener('focus', onFocus)
    const localTick = setInterval(() => {
      if (!gitBusy.active()) load(false)
    }, 30_000)
    const fetchTick = setInterval(() => {
      if (inFetchWindow() && !gitBusy.active()) load(true)
    }, 5 * 60_000)
    return () => {
      window.removeEventListener('focus', onFocus)
      clearInterval(localTick)
      clearInterval(fetchTick)
    }
  }, [load])

  useEffect(() => {
    void window.api.github
      .myPRsAll()
      .then((next) => setPrs((current) => (jsonEqual(current, next) ? current : next)))
      .catch(() => setPrs([]))
    void window.api.github
      .mergedHeads()
      .then((h) =>
        setMergedHeads((current) =>
          jsonEqual([...current].sort(), [...h].sort()) ? current : new Set(h)
        )
      )
      .catch(() => setMergedHeads(new Set()))
    void window.api.devstack
      .services?.()
      .then((next) => setServices((current) => (jsonEqual(current, next) ? current : next)))
      .catch(() => setServices([]))
    void window.api.devstack
      .state?.()
      .then((next) => setStacks((current) => (jsonEqual(current, next) ? current : next)))
      .catch(() => setStacks([]))
    return window.api.devstack.onStatus?.((next) =>
      setStacks((current) => (jsonEqual(current, next) ? current : next))
    )
  }, [])

  const refresh = useCallback(
    (fetch = false) => {
      refreshRepos()
      load(fetch)
      void window.api.github
        .myPRsAll()
        .then(setPrs)
        .catch(() => undefined)
      void window.api.github
        .mergedHeads()
        .then((h) => setMergedHeads(new Set(h)))
        .catch(() => undefined)
      void window.api.devstack
        .services()
        .then(setServices)
        .catch(() => undefined)
    },
    [load, refreshRepos]
  )

  const openPrFor = (repo: Repo, branch: string): GhPullRequest | undefined =>
    prs.find(
      (p) =>
        p.headRefName === branch &&
        p.state === 'OPEN' &&
        (!repo.nameWithOwner || p.repo === repo.nameWithOwner)
    )

  const checkedOut: BranchRow[] = []
  const openPrs: BranchRow[] = []
  const others: BranchRow[] = []
  const behind: PullRow[] = []
  const merged: MergedRow[] = []

  for (const st of statuses) {
    const repo = repos.find((r) => r.path === st.path)
    if (!repo) continue

    if (st.defaultBehind > 0)
      behind.push({
        repo: st.repo,
        repoPath: st.path,
        branch: st.defaultBranch,
        behind: st.defaultBehind
      })

    const deletable: string[] = []

    for (const b of st.branches) {
      const pr = openPrFor(repo, b.name)
      // Where is it, if anywhere? A worktree wins over the main checkout.
      const cwd = b.worktree ? b.worktreePath : b.current ? st.path : undefined
      const stack = stacks.find((s) => s.running && cwd && s.cwd === cwd)
      const row: BranchRow = {
        key: `${st.path}:${b.name}`,
        repo: st.repo,
        repoPath: st.path,
        cwd,
        branch: b.name,
        worktree: b.worktree,
        inMain: b.current && !b.worktree,
        pr,
        servingPort: stack?.port,
        servingUrl: stack?.browserUrl,
        servingReady: stack?.ready,
        servingWorkos: stack?.workos
      }

      // A branch is "done" when git merged it, its upstream is gone, OR its PR
      // was merged (catches squash-merges git can't see as an ancestor).
      const prMerged = mergedHeads.has(`${repo.nameWithOwner}#${b.name}`)
      if (prMerged && !b.isDefault) row.merged = true

      // The default branch never earns a row — a checkout on main/master isn't
      // something you navigate to. Uncommitted counts still ride along on the
      // branches that do show.
      if (b.current && !b.worktree) row.dirty = dirty[st.path] ?? 0
      // The two sections answer different questions and aren't mutually exclusive:
      // a branch that's checked out (worktree or non-default checkout) belongs in
      // "Checked out"; a branch with an open PR belongs in "Open PRs". A branch
      // that is both shows in both (each row keeps its worktree/serving/PR chips).
      const isCheckedOut = b.worktree || (b.current && !b.isDefault)
      // "Branches" = branches off main/master you have locally: anything checked
      // out, plus any local feature branch that has an open PR (checked out or
      // not). "Open PRs" is the PR-centric lens over the same rows.
      if (isCheckedOut || (pr && !b.isDefault)) checkedOut.push(row)
      if (pr) openPrs.push(row)
      if (!isCheckedOut && !pr) {
        if ((b.merged || b.gone || prMerged) && !b.current && !b.isDefault) deletable.push(b.name)
        else if (!b.isDefault && !b.current) others.push(row)
      }
    }

    if (deletable.length) merged.push({ repo: st.repo, repoPath: st.path, names: deletable })

    // Open PRs whose branch was never fetched locally still belong here — the
    // section is about PRs, not about which branches happen to be on disk. But a
    // branch that's already shown (checked out, or a local branch, or already an
    // open-PR row) must NOT be re-added as 'remote' — that was the bug.
    const shown = new Set<string>([
      ...st.branches.map((b) => b.name),
      ...checkedOut.filter((r) => r.repoPath === st.path).map((r) => r.branch),
      ...openPrs.filter((r) => r.repoPath === st.path).map((r) => r.branch),
      ...others.filter((r) => r.repoPath === st.path).map((r) => r.branch)
    ])
    for (const pr of prs) {
      if (pr.state !== 'OPEN') continue
      if (repo.nameWithOwner ? pr.repo !== repo.nameWithOwner : true) continue
      if (shown.has(pr.headRefName)) continue
      // Remote-only: the PR's branch was never fetched locally, so it's a PR but
      // not a local branch — it belongs in "Open PRs" only, not "Branches".
      openPrs.push({
        key: `${st.path}:pr${pr.number}`,
        repo: st.repo,
        repoPath: st.path,
        branch: pr.headRefName,
        worktree: false,
        inMain: false,
        pr,
        remoteOnly: true
      })
    }
  }

  // Serving first, then worktrees, then main checkouts — most-live first.
  const rank = (r: BranchRow): number => (r.servingPort ? 0 : r.dirty ? 1 : r.worktree ? 2 : 3)
  checkedOut.sort((a, b) => rank(a) - rank(b) || a.repo.localeCompare(b.repo))
  openPrs.sort((a, b) => (b.pr?.number ?? 0) - (a.pr?.number ?? 0))
  others.sort((a, b) => a.repo.localeCompare(b.repo) || a.branch.localeCompare(b.branch))

  const runningRepos = new Set(stacks.filter((s) => s.running).map((s) => s.repo))
  return {
    checkedOut,
    openPrs,
    others,
    behind,
    merged,
    repos,
    services,
    runningRepos,
    loading,
    refresh
  }
}

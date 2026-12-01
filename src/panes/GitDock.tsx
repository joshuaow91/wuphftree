import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  FileChange,
  GhPullRequest,
  GreptileReview,
  GitDockCheck,
  GitDockCommit,
  GitDockResult,
  GitDockStatus,
  GreptileThread,
  SessionRef
} from '@shared/types'
import { Icon } from '../components/Icon'
import { IconButton } from '../components/Button'
import { useRepos } from '../sidebar/useRepos'
import { useTouchedRepos } from '../lib/touchedRepos'
import { resolveSessionRepo } from '../lib/sessionRepo'
import { healBinding, mergeRepos, reposOnBranch } from '../lib/branchRepos'
import { injectBus } from '../lib/injectBus'
import { alertDialog, confirmDialog } from '../components/Confirm'
import { ContextMenu } from '../components/ContextMenu'
import { checkTone } from '@shared/checks'
import { reviewKey, useSessionReviews } from './ReviewThreads'
import { jsonEqual } from '../lib/equality'
import { PullRequestDetail } from '../github/PullRequestDetail'

const basename = (p: string): string => p.split('/').filter(Boolean).pop() ?? p

// A session's source-control surface, for EVERY repo the session works in.
//
// The session branch across every repo it touches. File-level changes live in Review;
// this pane answers whether each repo is ready to ship and what still needs attention.
//
// One adaptive control drives the whole loop — Commit → Push → Create PR → Merge —
// with NO message box: the commit message and PR title/body are AI-generated in one
// click (Paseo's frictionless flow). GitHub-only.

interface Action {
  id: 'commit' | 'stack' | 'push' | 'pull' | 'createPr' | 'merge'
  label: string
  /** Disabled-but-shown, with the reason surfaced on hover (Paseo's "explain, don't hide"). */
  reason?: string
}

interface RepoData {
  name: string
  path: string
  status: GitDockStatus | null
  files: FileChange[]
  checks: GitDockCheck[]
  commits: GitDockCommit[]
}

const slugify = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '')
    .slice(0, 40) || 'work'

export function GitDock({
  sessionId,
  cwd,
  touchedRepos,
  onInject,
  onClose
}: {
  sessionId?: string
  cwd: string
  /** Repos the session has edited (from turn diffs) — repo-resolution fallback.
   *  Optional: when absent it comes from the store ChatPane publishes to, which is the
   *  path a Git PANE takes (it has no chat state of its own to pass down). */
  touchedRepos?: string[]
  onInject?: (text: string) => void
  onClose?: () => void
}): JSX.Element {
  const { repos } = useRepos()
  const published = useTouchedRepos(sessionId)
  const touched = touchedRepos ?? published

  const [repoList, setRepoList] = useState<{ name: string; path: string }[]>([])
  const [data, setData] = useState<Record<string, RepoData>>({})
  const [resolving, setResolving] = useState(true)
  const [refs, setRefs] = useState<SessionRef[]>([])
  const [shipped, setShipped] = useState<SessionRef[]>([])
  const [showShipped, setShowShipped] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [moreAt, setMoreAt] = useState<{ x: number; y: number } | null>(null)
  const [openRepos, setOpenRepos] = useState<Set<string>>(new Set())
  const [authoredPrs, setAuthoredPrs] = useState<GhPullRequest[]>([])
  const [showCompactList, setShowCompactList] = useState(true)
  const toggleRepo = (key: string): void => {
    setOpenRepos(new Set([key]))
    setShowCompactList(false)
  }

  const reviews = useSessionReviews(sessionId)
  const loadPullRequests = useCallback(async (): Promise<void> => {
    if (!reviews.prs.length) return
    const prs = await Promise.all(
      reviews.prs.map((pr) => window.api.github.pr(pr.repo, pr.number).catch(() => null))
    )
    setAuthoredPrs(prs.filter((pr): pr is GhPullRequest => pr != null))
  }, [reviews.prs])
  useEffect(() => {
    void loadPullRequests()
  }, [loadPullRequests])
  const inject = useCallback(
    (text: string): void => {
      if (onInject) onInject(text)
      else if (sessionId) injectBus.emit(sessionId, text)
    },
    [onInject, sessionId]
  )

  // Which repos this session works in: the binding UNION every repo actually sitting on
  // this session's branch. The binding alone is not enough — it only learns about a repo
  // at session start or via the sidebar's add-repo action, so a worktree the agent
  // created itself is missing from it, and those changes were invisible here. Git knows;
  // ask git. One repo (or none) still falls back to the full inference chain, which
  // resolves what neither can: umbrella cwd, PR-only, transcript-only.
  useEffect(() => {
    let active = true
    setRepoList([])
    setResolving(true)
    const run = async (): Promise<void> => {
      if (sessionId) {
        try {
          const b = await window.api.sessionBinding.get(sessionId)
          const entries = Object.entries(b?.worktrees ?? {}).map(([name, path]) => ({ name, path }))
          // The LIVE branch wins over the recorded one, which goes stale after a
          // wip -> feature rename. An umbrella cwd is not itself a repo, so inspect
          // every bound worktree before falling back to the saved branch. Prefer a
          // branch that differs from the saved generated name: that is the repo the
          // agent just renamed while sibling repos may still retain feature/wip-*.
          const cwdBranch = await window.api.worktree.branchOf(cwd).catch(() => null)
          const liveBranches = (
            await Promise.all(
              entries.map((entry) => window.api.worktree.branchOf(entry.path).catch(() => null))
            )
          ).filter((value): value is string => Boolean(value))
          const branch =
            cwdBranch ??
            liveBranches.find((value) => value !== b?.branch) ??
            liveBranches[0] ??
            b?.branch
          const scanned = branch ? await reposOnBranch(branch, repos) : []
          const merged = mergeRepos(entries, scanned)
          // Persist what we found, so the sidebar rows, cleanup and shipped-detection
          // stop reading a record that only ever knew what the app itself did.
          void healBinding(sessionId, branch, merged)
          if (merged.length > 1) {
            if (active) {
              setRepoList(merged)
              setResolving(false)
            }
            return
          }
        } catch {
          /* binding unavailable — fall through to inference */
        }
      }
      const one = await resolveSessionRepo(sessionId, cwd, repos, touched)
      if (!active) return
      setRepoList(one ? [{ name: basename(one), path: one }] : [])
      setResolving(false)
    }
    void run()
    return () => {
      active = false
    }
  }, [sessionId, cwd, repos, touched])

  // Every PR / issue this session touched, across repos (the hub for what used to be
  // the sidebar's ref chips). Enriched with live state (open/merged, review counts).
  useEffect(() => {
    setRefs([])
    if (!sessionId) return
    let active = true
    void window.api.claude.sessionLinks(sessionId).then((parsed) => {
      if (!active) return
      setRefs(parsed)
      if (parsed.length)
        void window.api.github.enrichLinks(parsed).then((e) => active && setRefs(e))
    })
    return () => {
      active = false
    }
  }, [sessionId])

  // What this session already shipped — merged and closed PRs. Same data the sidebar's
  // shipped indicator reads (useSessionShipped), asked for one session instead of a list.
  useEffect(() => {
    setShipped([])
    if (!sessionId) return
    let active = true
    void window.api.claude
      .sessionShipped(sessionId)
      .then((s) => active && setShipped([...s.merged, ...s.closed]))
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [sessionId])

  const mounted = useRef(true)
  useEffect(() => {
    // Set on mount too: StrictMode's mount→unmount→remount leaves the ref false
    // after the first cleanup, which would otherwise block every setState below.
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  // Every gitdock IPC takes a repo path, so a multi-repo session is a fan-out in the
  // renderer — no main-process change, and one slow repo can't hold up the others.
  const refreshReviews = reviews.refresh
  const reload = useCallback(() => {
    // Reviews too — refresh used to re-read git and leave Greptile on the mount fetch.
    refreshReviews()
    if (repoList.length === 0) {
      setData({})
      return
    }
    // Drop repos that left the list so their files can't linger in the counts.
    const keep = new Set(repoList.map((r) => r.path))
    setData((d) => Object.fromEntries(Object.entries(d).filter(([p]) => keep.has(p))))
    for (const r of repoList) {
      void Promise.all([
        window.api.gitdock.status(r.path).catch(() => null),
        window.api.diff
          .changes(r.path, false)
          .then((c) => c.files)
          .catch(() => [] as FileChange[]),
        window.api.gitdock.checks(r.path).catch(() => [] as GitDockCheck[]),
        window.api.gitdock.commits(r.path).catch(() => [] as GitDockCommit[])
      ]).then(([status, files, checks, commits]) => {
        if (!mounted.current) return
        // Coerce the lists: a handler that resolves undefined (no PR, no remote) is not
        // a rejection, so the .catch above never sees it and every `.length` downstream
        // would throw on a perfectly ordinary repo.
        setData((d) => ({
          ...d,
          [r.path]: {
            ...r,
            status: status ?? null,
            files: files ?? [],
            checks: checks ?? [],
            commits: commits ?? []
          }
        }))
      })
    }
  }, [repoList, refreshReviews])
  useEffect(() => reload(), [reload])
  // Agents rename branches, commit, push and open PRs outside React. Repo discovery
  // does not change in those operations, so a dependency-only reload leaves the pane
  // stale until the user presses Refresh. Poll the lightweight status endpoint; it
  // updates branch/upstream/PR state while preserving files, checks and commits.
  useEffect(() => {
    if (!repoList.length) return
    let active = true
    const refreshStatuses = (): void => {
      for (const repo of repoList) {
        void window.api.gitdock
          .status(repo.path)
          .then((status) => {
            if (!active) return
            setData((current) => {
              const existing = current[repo.path]
              if (!existing) return current
              if (jsonEqual(existing.status, status ?? null)) return current
              return { ...current, [repo.path]: { ...existing, status: status ?? null } }
            })
          })
          .catch(() => undefined)
      }
    }
    const timer = window.setInterval(refreshStatuses, 5000)
    return () => {
      active = false
      window.clearInterval(timer)
    }
  }, [repoList])
  // A row per repo, present even before its data lands, so the rail doesn't reflow
  // as four IPC calls resolve one repo at a time.
  const rows: RepoData[] = useMemo(
    () =>
      repoList.map(
        (r) => data[r.path] ?? { ...r, status: null, files: [], checks: [], commits: [] }
      ),
    [repoList, data]
  )

  const totalFiles = rows.reduce((n, rd) => n + rd.files.length, 0)
  const dirtyRows = rows.filter((rd) => rd.files.length > 0)
  const multi = rows.length > 1

  // ---- the adaptive action, now across repos -----------------------------------
  const anyDirty = rows.some((rd) => rd.files.length > 0)
  const canPrOf = (rd: RepoData): boolean =>
    rd.status != null && !rd.status.onDefault && !rd.status.pr
  const pushRows = rows.filter((rd) => rd.status && (rd.status.ahead > 0 || !rd.status.hasUpstream))
  const pullRows = rows.filter(
    (rd) => rd.status && rd.status.behind > 0 && rd.status.ahead === 0 && rd.files.length === 0
  )
  // `ahead` is 0 for a branch with no upstream (main can't count against a missing
  // @{u}), so "has commits to open a PR from" has to include that case or a fresh
  // local branch never offers Create PR.
  const prRows = rows.filter(
    (rd) => canPrOf(rd) && ((rd.status?.ahead ?? 0) > 0 || rd.status?.hasUpstream === false)
  )
  const totalAhead = rows.reduce((n, rd) => n + (rd.status?.ahead ?? 0), 0)
  const inRepos = (n: number): string => (n > 1 ? ` in ${n} repos` : '')
  /** "1 repo" / "2 repos", "1 PR" / "2 PRs" — anywhere a count meets a noun. */
  const plural = (n: number, one: string, many = `${one}s`): string =>
    `${n} ${n === 1 ? one : many}`

  const actions: Action[] = []
  if (rows.some((rd) => rd.status)) {
    if (anyDirty) {
      const stack = dirtyRows.length > 0 && dirtyRows.every(canPrOf)
      const n = totalFiles
      actions.push(
        multi
          ? { id: stack ? 'stack' : 'commit', label: `Commit ${n}${inRepos(dirtyRows.length)}` }
          : stack
            ? { id: 'stack', label: 'Commit, push & PR' }
            : { id: 'commit', label: 'Commit all' }
      )
    }
    if (pullRows.length) actions.push({ id: 'pull', label: `Pull${inRepos(pullRows.length)}` })
    if (pushRows.length)
      actions.push({
        id: 'push',
        label: `${totalAhead > 0 ? `Push ${totalAhead}` : 'Push'}${inRepos(pushRows.length)}`
      })
    if (prRows.length) actions.push({ id: 'createPr', label: `Create PR${inRepos(prRows.length)}` })
    // NOT pushed as an overflow action any more: merging is a per-PR decision, and a
    // global entry forced the menu to ask "which repo?" then "which method?" — three
    // levels deep for one click. Each PR card carries its own Merge control instead.
  }
  const primary = actions[0]
  const secondary = actions.slice(1)
  const running = busy != null

  // Report what actually happened, per repo. A loop that commits repo A and fails on
  // repo B has NOT succeeded, and saying nothing is how you ship half a feature.
  const report = async (
    verb: string,
    total: number,
    failed: { name: string; detail: string }[]
  ): Promise<void> => {
    if (!failed.length) return
    const ok = total - failed.length
    await alertDialog(
      ok > 0 ? `${verb} succeeded in ${ok} of ${plural(total, 'repo')}` : `${verb} failed`,
      failed.map((f) => `${f.name}: ${f.detail}`).join('\n\n')
    )
  }

  const fanOut = async (
    verb: string,
    targets: RepoData[],
    fn: (rd: RepoData) => Promise<GitDockResult>
  ): Promise<void> => {
    const failed: { name: string; detail: string }[] = []
    for (const rd of targets) {
      setBusy(`${verb} ${multi ? rd.name : ''}`.trim())
      const r = await fn(rd)
      if (!r.ok) failed.push({ name: rd.name, detail: r.detail })
    }
    await report(verb, targets.length, failed)
  }

  const prText = async (rd: RepoData): Promise<{ title: string; body: string }> => {
    const draft = await window.api.gitdock.aiMessage(rd.path, 'pr')
    const nl = draft.indexOf('\n')
    const title = (nl === -1 ? draft : draft.slice(0, nl)).trim() || rd.status?.branch || 'Update'
    return { title, body: nl === -1 ? '' : draft.slice(nl).trim() }
  }

  // Commit (and optionally push + open a PR) in every dirty repo — ONE message each,
  // written for you. Partial failure is reported, never swallowed.
  const runCommit = async (stack: boolean): Promise<void> => {
    if (dirtyRows.length === 0) {
      await alertDialog('Nothing to commit', 'No working changes were found.')
      return
    }
    setBusy('Writing messages')
    const msgs = new Map<string, string>()
    for (const rd of dirtyRows)
      msgs.set(rd.path, (await window.api.gitdock.aiMessage(rd.path, 'commit')) || 'Update')

    const onDefault = dirtyRows.filter((rd) => rd.status?.onDefault)
    if (onDefault.length) {
      const ok = await confirmDialog({
        title:
          onDefault.length === 1
            ? `You're on ${onDefault[0].status?.branch}`
            : `${onDefault.length} repos are on their default branch`,
        detail: `Commits shouldn't land on the default branch. Create a feature branch and commit there?\n\n${onDefault
          .map((rd) => `${rd.name} (${rd.status?.branch})`)
          .join('\n')}`,
        confirmLabel: 'New branch & commit'
      })
      if (!ok) return
      // ONE branch name for every repo: a multi-repo feature is the same branch name
      // in each repo it touches, which is what makes it traceable afterwards.
      const branch = `feature/${slugify((msgs.get(onDefault[0].path) ?? '').split('\n')[0])}`
      for (const rd of onDefault) {
        const br = await window.api.gitdock.createBranch(rd.path, branch)
        if (!br.ok) {
          await alertDialog('Could not create branch', `${rd.name}: ${br.detail}`)
          return
        }
      }
    }

    const failed: { name: string; detail: string }[] = []
    for (const rd of dirtyRows) {
      setBusy(`Committing ${multi ? rd.name : ''}`.trim())
      let r = await window.api.gitdock.commit(rd.path, msgs.get(rd.path) ?? 'Update')
      if (!r.ok) {
        failed.push({ name: rd.name, detail: `commit — ${r.detail}` })
        continue
      }
      if (!stack) continue
      setBusy(`Pushing ${multi ? rd.name : ''}`.trim())
      r = await window.api.gitdock.push(rd.path)
      if (!r.ok) {
        failed.push({ name: rd.name, detail: `push — ${r.detail}` })
        continue
      }
      setBusy(`Creating PR ${multi ? rd.name : ''}`.trim())
      const { title, body } = await prText(rd)
      r = await window.api.gitdock.createPr(rd.path, title, body)
      if (!r.ok) failed.push({ name: rd.name, detail: `create PR — ${r.detail}` })
    }
    await report('Commit', dirtyRows.length, failed)
  }

  // Squash only. Merge-commit and rebase were offered behind a chevron and never used:
  // every PR in these repos is squash-merged, and that 1-PR-1-commit guarantee is what
  // the stats panel's PR-vs-direct split is derived from. Offering the other two invited
  // a mis-click that would silently break that.
  const doMerge = async (repoPath: string): Promise<void> => {
    const rd = rows.find((r) => r.path === repoPath)
    if (!rd?.status?.pr) return
    if (
      !(await confirmDialog({
        title: `Squash-merge ${rd.name} #${rd.status.pr.number}?`,
        detail: rd.status.pr.title,
        confirmLabel: 'Squash & merge'
      }))
    )
      return
    setBusy('Merging')
    try {
      const r = await window.api.gitdock.merge(rd.path, rd.status.pr.number, 'squash')
      if (!r.ok) await alertDialog('Merge failed', r.detail)
    } finally {
      setBusy(null)
      reload()
    }
  }

  // One-click runner. Commit/PR text is AI-generated inside the click — no text box.
  const runAction = async (a: Action): Promise<void> => {
    setBusy(a.label)
    try {
      if (a.id === 'commit' || a.id === 'stack') await runCommit(a.id === 'stack')
      else if (a.id === 'push')
        await fanOut('Push', pushRows, (rd) => window.api.gitdock.push(rd.path))
      else if (a.id === 'pull')
        await fanOut('Pull', pullRows, (rd) => window.api.gitdock.pull(rd.path))
      else if (a.id === 'createPr') {
        const drafts = new Map<string, { title: string; body: string }>()
        for (const rd of prRows) drafts.set(rd.path, await prText(rd))
        const ok = await confirmDialog({
          title:
            prRows.length > 1 ? `Create ${prRows.length} pull requests?` : 'Create pull request?',
          detail: prRows
            .map((rd) => `${rd.name}: ${drafts.get(rd.path)?.title}\n(pushes ${rd.status?.branch})`)
            .join('\n\n'),
          confirmLabel: 'Create PR'
        })
        if (!ok) return
        await fanOut('Create PR', prRows, (rd) =>
          window.api.gitdock.createPr(
            rd.path,
            drafts.get(rd.path)?.title ?? 'Update',
            drafts.get(rd.path)?.body ?? ''
          )
        )
      }
    } finally {
      setBusy(null)
      reload()
    }
  }

  const onActionClick = (a: Action): void => void runAction(a)

  // ---- review, per PR ----------------------------------------------------------
  // A PR belongs to the repo card it renders in. Matched on the PR number the repo's
  // branch reports plus the repo name, so two repos with the same PR number can't
  // swap findings.
  const prFor = (rd: RepoData): SessionRef | undefined =>
    reviews.prs.find(
      (p) => p.number === rd.status?.pr?.number && basename(p.repo) === basename(rd.name)
    )
  const matched = new Set(rows.map((rd) => prFor(rd)?.url).filter(Boolean))
  // PRs the session touched in a repo that isn't one of its worktrees — still the
  // session's review to answer, so they get their own cards rather than vanishing.
  const strayPrs = reviews.prs.filter((p) => !matched.has(p.url))

  useEffect(() => {
    if (openRepos.size || (!rows.length && !strayPrs.length)) return
    setOpenRepos(new Set([rows[0]?.path ?? strayPrs[0].url]))
  }, [openRepos.size, rows, strayPrs])

  const threadsOf = (pr?: SessionRef): GreptileThread[] =>
    pr ? (reviews.reviews[reviewKey(pr)]?.threads ?? []) : []
  const reviewOf = (pr?: SessionRef): GreptileReview | undefined =>
    pr ? reviews.reviews[reviewKey(pr)] : undefined

  const prCard = (
    key: string,
    name: string,
    pr: SessionRef | undefined,
    status: GitDockStatus['pr'] | null,
    checks: GitDockCheck[]
  ): JSX.Element => {
    const expanded = openRepos.has(key)
    const url = status?.url ?? pr?.url
    const number = status?.number ?? pr?.number
    const state = status ? (status.isDraft ? 'draft' : status.state.toLowerCase()) : 'open'
    const passed = checks.filter((check) => checkTone(check.state) === 'pass').length
    const failed = checks.filter((check) => checkTone(check.state) === 'fail').length
    return (
      <section key={key} className={`gd-repo-card${expanded ? ' open' : ''}`}>
        <div
          className="gd-repo-summary"
          role="button"
          tabIndex={0}
          aria-current={expanded}
          onClick={() => toggleRepo(key)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              toggleRepo(key)
            }
          }}
        >
          <span className="gd-repo-copy">
            <span className="gd-repo-title">
              <strong>{name}</strong>
              {number != null && (
                <span className={`gd-pill ${state}`}>
                  {status?.isDraft ? 'DRAFT' : (status?.state ?? 'OPEN')}
                </span>
              )}
              {number != null && <span className="gd-prcard-num">#{number}</span>}
            </span>
            <span className="gd-repo-sub">
              {status?.title ?? (number == null ? 'No pull request for this branch' : '')}
            </span>
            <span className="gd-repo-checks">
              <span>{name}</span>
              {checks.length > 0 && (
                <span className={failed ? 'bad' : 'good'}>+{passed} checks</span>
              )}
            </span>
          </span>
          {url ? (
            <button
              className="gd-open-pr"
              title="Open pull request on GitHub"
              onClick={(event) => {
                event.stopPropagation()
                void window.api.system.openExternal(url)
              }}
            >
              Open
            </button>
          ) : (
            <span />
          )}
        </div>
      </section>
    )
  }

  const selectedRow = rows.find((row) => openRepos.has(row.path))
  const selectedPr = selectedRow ? prFor(selectedRow) : strayPrs.find((pr) => openRepos.has(pr.url))
  const selectedStatus = selectedRow?.status?.pr
  const selectedReview = reviewOf(selectedPr)
  const selectedThreads = threadsOf(selectedPr).filter((thread) => !thread.isResolved)
  const selectedChecks = selectedRow?.checks ?? []
  const selectedUrl = selectedStatus?.url ?? selectedPr?.url
  const selectedIssue = refs.find((ref) => ref.kind === 'issue')
  const enrichedSelected = authoredPrs.find(
    (pr) =>
      pr.number === (selectedStatus?.number ?? selectedPr?.number) &&
      basename(pr.repo) === basename(selectedPr?.repo ?? selectedRow?.name ?? '')
  )
  const selectedGh: GhPullRequest | null =
    selectedRow || selectedPr
      ? {
          ...enrichedSelected,
          number: selectedStatus?.number ?? selectedPr?.number ?? 0,
          title:
            selectedStatus?.title ||
            enrichedSelected?.title ||
            selectedRow?.name ||
            `Pull request #${selectedPr?.number}`,
          state: selectedStatus?.state ?? selectedPr?.state ?? 'OPEN',
          isDraft: selectedStatus?.isDraft ?? selectedPr?.isDraft ?? false,
          headRefName: selectedRow?.status?.branch ?? '',
          baseRefName: enrichedSelected?.baseRefName || 'main',
          reviewDecision: enrichedSelected?.reviewDecision ?? null,
          checksState: enrichedSelected?.checksState ?? null,
          checks: selectedChecks.length ? selectedChecks : enrichedSelected?.checks,
          author: enrichedSelected?.author ?? '',
          updatedAt: enrichedSelected?.updatedAt ?? new Date().toISOString(),
          url: selectedUrl ?? '',
          repo: selectedPr?.repo ?? selectedRow?.name ?? '',
          body: enrichedSelected?.body || selectedReview?.summary || '',
          additions: enrichedSelected?.additions,
          deletions: enrichedSelected?.deletions,
          commentsCount: enrichedSelected?.commentsCount ?? selectedThreads.length,
          comments: enrichedSelected?.comments,
          reviewers: enrichedSelected?.reviewers
        }
      : null

  // ---- context strip -----------------------------------------------------------
  const branches = [...new Set(rows.map((rd) => rd.status?.branch).filter(Boolean))] as string[]
  const totalBehind = rows.reduce((n, rd) => n + (rd.status?.behind ?? 0), 0)
  const openPrs = rows.filter((row) => row.status?.pr).length + strayPrs.length
  const passedChecks = rows
    .flatMap((row) => row.checks)
    .filter((check) => checkTone(check.state) === 'pass').length
  return (
    <div className="idock gd gd-pane">
      <div className="gd-ctx">
        <Icon name="branch" size={12} />
        {/* The branch prints ONCE. It used to appear in the pane head AND again in the
            PR block, which read as two different facts. */}
        <span className="gd-ctx-branch" title={branches.join('\n')}>
          {branches[0] ?? (resolving ? 'Resolving…' : '—')}
          {branches.length > 1 ? ` +${branches.length - 1}` : ''}
        </span>
        {totalAhead > 0 && <span className="gd-sync">↑{totalAhead}</span>}
        {totalBehind > 0 && <span className="gd-sync down">↓{totalBehind}</span>}
        <span className="gd-ctx-note">
          {rows.length === 0
            ? ''
            : `${rows.length} repo${rows.length === 1 ? '' : 's'} · ${openPrs} PR${openPrs === 1 ? '' : 's'} · ${passedChecks} checks`}
        </span>
        <span className="gd-ctx-actions">
          <IconButton icon="refresh" size="sm" variant="ghost" title="Refresh" onClick={reload} />
          {onClose && (
            <IconButton icon="close" size="sm" variant="ghost" title="Close" onClick={onClose} />
          )}
        </span>
      </div>

      {rows.length === 0 ? (
        <div className="gd-empty">
          {resolving ? 'Resolving repo…' : 'No repo for this session.'}
        </div>
      ) : (
        <>
          <div className={`gd-overview${showCompactList ? ' show-list' : ''}`}>
            <aside className="gd-pr-list">
              <div className="gd-list-head">Pull requests</div>
              <div className="gd-repo-list">
                {rows.map((rd) =>
                  prCard(rd.path, rd.name, prFor(rd), rd.status?.pr ?? null, rd.checks)
                )}
                {strayPrs.map((pr) =>
                  prCard(
                    pr.url,
                    basename(pr.repo),
                    pr,
                    {
                      number: pr.number,
                      url: pr.url,
                      state: pr.state ?? 'OPEN',
                      title: '',
                      isDraft: !!pr.isDraft
                    },
                    []
                  )
                )}
                {reviews.loading && reviews.prs.length === 0 && (
                  <div className="gd-empty">Loading review…</div>
                )}
              </div>
              {shipped.length > 0 && (
                <section className="gd-shipped-section">
                  <button
                    className="gd-sechead gd-sechead-btn"
                    onClick={() => setShowShipped((value) => !value)}
                  >
                    <span>Shipped earlier</span>
                    <span className="gd-n">
                      {shipped.length} {showShipped ? '▾' : '▸'}
                    </span>
                  </button>
                  {showShipped && (
                    <div className="gd-shipped">
                      {shipped.map((ref) => (
                        <button
                          key={ref.url}
                          className="gd-ref"
                          onClick={() => void window.api.system.openExternal(ref.url)}
                        >
                          <Icon name="pr" size={12} />
                          <span className="gd-ref-num">#{ref.number}</span>
                          <span className="gd-ref-repo">{basename(ref.repo)}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </section>
              )}
            </aside>

            <main className="gd-pr-detail">
              {selectedGh ? (
                <PullRequestDetail
                  pr={selectedGh}
                  review={selectedReview}
                  issue={selectedIssue}
                  onBack={() => setShowCompactList(true)}
                  onChanged={loadPullRequests}
                  local={
                    selectedRow
                      ? {
                          files: selectedRow.files.length,
                          ahead: selectedRow.status?.ahead ?? 0,
                          behind: selectedRow.status?.behind ?? 0
                        }
                      : undefined
                  }
                  onMerge={
                    selectedStatus?.state === 'OPEN' && selectedRow
                      ? () => void doMerge(selectedRow.path)
                      : undefined
                  }
                  onChat={() =>
                    inject(
                      `Review ${selectedGh.repo} pull request #${selectedGh.number}\n${selectedGh.url}`
                    )
                  }
                  onInjectIssue={
                    selectedIssue
                      ? () =>
                          inject(
                            `Address linked issue ${basename(selectedIssue.repo)} #${selectedIssue.number}\n${selectedIssue.url}`
                          )
                      : undefined
                  }
                  onInjectReview={
                    selectedPr
                      ? () => {
                          const text = reviews.injectFor({ pr: selectedPr })
                          if (text) inject(text)
                        }
                      : undefined
                  }
                  onInjectThread={
                    selectedPr
                      ? (thread) => {
                          const text = reviews.injectFor({ pr: selectedPr, thread })
                          if (text) inject(text)
                        }
                      : undefined
                  }
                />
              ) : (
                <div className="gd-empty">Select a pull request.</div>
              )}
            </main>
          </div>

          {primary && (
            <div className="gd-commitbar">
              <span className="gd-msg">
                {anyDirty
                  ? multi
                    ? 'One message per repo, written for you'
                    : `${totalFiles} file${totalFiles === 1 ? '' : 's'} changed · message written for you`
                  : 'Nothing to commit — up to date.'}
              </span>
              {primary && (
                <button
                  className="gd-go"
                  disabled={running || primary.reason != null}
                  title={primary.reason}
                  onClick={() => onActionClick(primary)}
                >
                  {running ? `${busy}…` : primary.label}
                </button>
              )}
              {secondary.length > 0 && (
                <button
                  className="gd-go sec"
                  title="More git actions"
                  disabled={running}
                  onClick={(e) => {
                    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
                    setMoreAt({ x: r.right, y: r.top })
                  }}
                >
                  ⋮
                </button>
              )}
            </div>
          )}
        </>
      )}

      {moreAt && (
        <ContextMenu
          x={moreAt.x}
          y={moreAt.y}
          onClose={() => setMoreAt(null)}
          items={secondary.map((a) => ({ label: a.label, onClick: () => void runAction(a) }))}
        />
      )}
    </div>
  )
}

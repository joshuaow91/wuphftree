import { existsSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { app } from 'electron'
import {
  GH_STATS_OWNER,
  type GhCommitWeek,
  type GhRepoCommitStats,
  type GhStatPr,
  type GhStatsSnapshot
} from '@shared/types'
import { ghJson, ghText } from './GitHubService'

// Lifetime PR and commit stats for the signed-in user, for the right dock's Stats panel.
//
// Two things shape the PR half of this file:
//
// 1. `contributionsCollection` is NOT usable here. It reports
//    `totalCommitContributions: 0` alongside `restrictedContributionsCount: 731`
//    for this account — GitHub excludes private-org contributions from those
//    endpoints, so the calendar/commit counters read as a flat zero. The PR
//    search API has no such blind spot and carries additions/deletions per node,
//    so every number in the panel is derived from PR search instead.
//
// 2. The search API paginates to a hard 1000 results per query. An unscoped
//    `author:X is:pr is:merged` already returns 1216 for this user, which would
//    silently truncate at 1000 with no error. So the fetch is sharded per scope
//    (each org the user belongs to, plus their own repos) and the shards are
//    concatenated — every shard stays far below the cap.
//
// The PR search cannot answer "how many commits are on main", for two reasons the
// panel has to present separately rather than conflate:
//
//   Squash merges. Every PR lands as ONE commit, so summing each PR's
//   `commits { totalCount }` counts pre-squash work, not history. Those two
//   numbers differ by 4x for this account.
//
//   Direct pushes. Work pushed straight to main belongs to no PR, so an
//   `author:<login> is:pr` search is blind to it. For example_dashboard that is
//   roughly 60% of the commits on main.
//
// So commit truth comes from a second source: REST `/stats/contributors` per repo,
// which reports the user's commits/additions/deletions on the default branch plus
// weekly buckets. See `contributorStats` for the 202 handling that endpoint requires.
//
// A cold fetch is ~24 GraphQL calls for the PRs plus one call per org repo (with
// retries) for the commit stats — a couple of minutes of wall time, far too slow to
// sit behind a panel open. The snapshot is therefore persisted under userData (same
// pattern as SessionBindingStore) and served immediately, however stale, while a
// refresh runs behind it.

const TTL = 60 * 60 * 1000 // 1h — GraphQL is 5000 points/hour; don't refetch per open.
const PAGE = 100 // search API max page size
const CAP = 1000 // search API's hard pagination ceiling, per query

// /stats/contributors answers 202 while GitHub computes a cold repo's stats.
// Attempts are per repo and the delay grows linearly, so a slow repo gets ~56s of
// patience without a fast one paying for any of it. A repo being actively pushed to
// can invalidate its own cache faster than this converges — observed indefinitely on
// a repo under live development — so it lands in `commitStatsStale` (last known
// figures kept) or `commitStatsPending` (nothing to fall back on), and the panel
// states which rather than presenting a partial total as complete.
const CONTRIB_ATTEMPTS = 8
const CONTRIB_BACKOFF = 2000
// Concurrency for the per-repo stats calls. REST is 5000/hour and ~50 repos is
// nowhere near it, so this bounds local process spawns, not rate limit.
const CONTRIB_POOL = 6

// Bumped when the persisted shape changes, so an old snapshot is discarded rather
// than rendered with missing fields.
const VERSION = 2

interface Persisted {
  version: number
  login: string
  prs: GhStatPr[]
  commitStats: GhRepoCommitStats[]
  commitStatsPending: number
  commitStatsStale: number
  reviewsGiven: number
  fetchedAt: number
}

/**
 * A `gh api` failure that retrying cannot fix — the repo is gone, renamed, or not
 * visible to this token. Retrying one of these burns the full backoff budget and
 * then reports it as "still computing", which is the wrong story entirely.
 */
function permanentFailure(message: string): boolean {
  return /HTTP 40[0-46-9]|HTTP 41[0-8]|Not Found|Moved Permanently/i.test(message)
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

const PR_FIELDS = `number title url additions deletions changedFiles createdAt mergedAt closedAt commits { totalCount }
    repository { nameWithOwner }`

// Keeps a login, org or repo name to [A-Za-z0-9_.-] — the characters GitHub actually
// allows — before it is interpolated into a GraphQL string literal or a REST path.
// `.` survives because repo names contain it, so path segments are rejected outright
// rather than relied on to be traversal-free.
function safeName(s: string): string {
  const cleaned = s.replace(/[^\w.-]/g, '')
  return cleaned === '.' || cleaned === '..' ? '' : cleaned
}

type Bucket = GhStatPr['bucket']

const BUCKET_QUALIFIER: Record<Bucket, string> = {
  merged: 'is:merged',
  closed: 'is:closed is:unmerged',
  open: 'is:open'
}

interface RawNode {
  number?: number
  title?: string
  url?: string
  additions?: number
  deletions?: number
  changedFiles?: number
  createdAt?: string
  mergedAt?: string | null
  closedAt?: string | null
  commits?: { totalCount?: number }
  repository?: { nameWithOwner?: string }
}

interface SearchPage {
  issueCount: number
  pageInfo: { hasNextPage: boolean; endCursor: string | null }
  nodes: RawNode[]
}

function mapNode(n: RawNode, bucket: Bucket): GhStatPr | null {
  if (!n.number) return null
  // The date a PR is *counted by* differs per bucket, so range filtering in the
  // renderer can stay a single comparison instead of re-branching on bucket.
  const at = bucket === 'merged' ? n.mergedAt : bucket === 'closed' ? n.closedAt : n.createdAt
  if (!at) return null
  return {
    number: n.number,
    // Titles are only ever shown for the single largest PR; cap them so ~1300
    // rows don't carry kilobytes of unused text across IPC.
    title: (n.title ?? '').slice(0, 140),
    url: n.url ?? '',
    repo: n.repository?.nameWithOwner ?? '',
    bucket,
    additions: n.additions ?? 0,
    deletions: n.deletions ?? 0,
    changedFiles: n.changedFiles ?? 0,
    commits: n.commits?.totalCount ?? 0,
    createdAt: n.createdAt ?? at,
    at
  }
}

class GitHubStatsService {
  private snapshot: Persisted | null = null
  private loaded = false
  private refreshing: Promise<void> | null = null
  private progress: { done: number; total: number } | null = null
  private lastError: string | null = null

  private path(): string {
    return join(app.getPath('userData'), 'github-stats.json')
  }

  private load(): Persisted | null {
    if (this.loaded) return this.snapshot
    this.loaded = true
    try {
      if (existsSync(this.path())) {
        const parsed = JSON.parse(readFileSync(this.path(), 'utf8')) as Persisted
        // A snapshot from an older shape is discarded, not patched — the next
        // refresh rebuilds it in under a minute.
        if (
          parsed?.version === VERSION &&
          Array.isArray(parsed.prs) &&
          Array.isArray(parsed.commitStats)
        ) {
          this.snapshot = parsed
        }
      }
    } catch {
      /* corrupt or unreadable — refetch from scratch */
    }
    return this.snapshot
  }

  private save(): void {
    if (!this.snapshot) return
    try {
      writeFileSync(this.path(), JSON.stringify(this.snapshot))
    } catch {
      /* read-only fs — the in-memory snapshot still serves this session */
    }
  }

  /**
   * The current snapshot, served immediately even when stale. A refresh is kicked
   * off in the background when the snapshot is missing, past its TTL, or `force`d,
   * and is never awaited — a cold fetch takes about a minute, which is not
   * something a panel open can block on.
   */
  stats(force = false): GhStatsSnapshot {
    const snap = this.load()
    const stale = !snap || Date.now() - snap.fetchedAt > TTL
    if ((force || stale) && !this.refreshing) {
      this.refreshing = this.refresh().finally(() => {
        this.refreshing = null
        this.progress = null
      })
    }
    return {
      login: snap?.login ?? '',
      prs: snap?.prs ?? [],
      commitStats: snap?.commitStats ?? [],
      commitStatsPending: snap?.commitStatsPending ?? 0,
      commitStatsStale: snap?.commitStatsStale ?? 0,
      reviewsGiven: snap?.reviewsGiven ?? 0,
      fetchedAt: snap?.fetchedAt ?? 0,
      refreshing: this.refreshing !== null,
      progress: this.progress,
      error: this.lastError
    }
  }

  private async searchPage(query: string, cursor: string | null): Promise<SearchPage> {
    const after = cursor ? `, after: "${cursor}"` : ''
    const gql = `{ search(query: "${query}", type: ISSUE, first: ${PAGE}${after}) {
      issueCount pageInfo { hasNextPage endCursor }
      nodes { ... on PullRequest { ${PR_FIELDS} } } } }`
    const out = await ghJson<{ data?: { search?: SearchPage } }>([
      'api',
      'graphql',
      '-f',
      `query=${gql}`
    ])
    const s = out.data?.search
    if (!s) throw new Error('malformed search response')
    return s
  }

  /** Every PR in one scope+bucket, paged. Pages are serial — each needs the prior cursor. */
  private async fetchShard(scope: string, bucket: Bucket, login: string): Promise<GhStatPr[]> {
    const query = `author:${login} is:pr ${BUCKET_QUALIFIER[bucket]} ${scope}`
    const out: GhStatPr[] = []
    let cursor: string | null = null
    for (;;) {
      const page: SearchPage = await this.searchPage(query, cursor)
      if (this.progress) {
        this.progress.done++
        // Total is only knowable once a shard reports its issueCount, so it grows
        // as shards report in rather than being estimated up front.
        this.progress.total += Math.max(0, Math.ceil(Math.min(page.issueCount, CAP) / PAGE) - 1)
      }
      for (const n of page.nodes) {
        const pr = mapNode(n, bucket)
        if (pr) out.push(pr)
      }
      if (!page.pageInfo.hasNextPage || out.length >= CAP) break
      cursor = page.pageInfo.endCursor
      if (!cursor) break
    }
    return out
  }

  /**
   * Every repo in the work org, forks excluded. Taken from the org listing rather
   * than from the repos already present in the PR snapshot: a repo the user has only
   * ever pushed to directly has no PRs to be discovered from, and those repos are
   * exactly the blind spot the commit stats exist to close. The cost is one extra
   * (paginated) call plus one stats call per repo the user never touched.
   */
  private async orgRepos(): Promise<string[]> {
    const repos = await ghJson<{ name?: string; fork?: boolean }[]>([
      'api',
      `orgs/${GH_STATS_OWNER}/repos?per_page=100`,
      '--paginate'
    ])
    if (!Array.isArray(repos)) return []
    // Forks carry the upstream's whole history; the user's own contributions to a
    // fork are not work done here, and vendored upstream churn would dwarf them.
    return repos
      .filter((r) => r?.name && !r.fork)
      .map((r) => safeName(r.name as string))
      .filter((n) => n !== '')
  }

  /**
   * One repo's commit stats for `login`, or `null` when GitHub never finished
   * computing them.
   *
   * This endpoint's three-way response is the whole reason this is not a one-liner:
   *
   *   202 + `{}`        still computing. Reading it as "no commits" is exactly how a
   *                     panel ends up confidently reporting 0 lines, so it is retried.
   *   204 + empty body  settled: the repo has no contributor stats at all (an empty
   *                     repo). Retrying this never converges — it must be accepted.
   *   200 + array       the answer. An empty array is also a legitimate answer.
   *
   * `gh` exits 0 for all three, so the body is what distinguishes them.
   */
  private async contributorStats(
    repo: string,
    login: string
  ): Promise<{ ready: true; stats: GhRepoCommitStats | null } | { ready: false }> {
    interface Entry {
      author?: { login?: string } | null
      weeks?: GhCommitWeek[]
    }
    for (let attempt = 0; attempt < CONTRIB_ATTEMPTS; attempt++) {
      if (attempt > 0) await sleep(CONTRIB_BACKOFF * attempt)
      let failure: string | null = null
      const body = await ghText([
        'api',
        `repos/${GH_STATS_OWNER}/${repo}/stats/contributors`
      ]).catch((e: Error) => {
        failure = e.message || ''
        return null
      })
      // An archived or invisible repo 404s on every attempt. Settled-with-nothing is
      // the truthful answer for it, and it stops ~56s of pointless backoff per repo.
      if (failure !== null && permanentFailure(failure)) return { ready: true, stats: null }
      if (body === null) continue
      if (body.trim() === '') return { ready: true, stats: null }
      const raw = ((): unknown => {
        try {
          return JSON.parse(body)
        } catch {
          return null
        }
      })()
      if (!Array.isArray(raw)) continue
      const mine = (raw as Entry[]).find((e) => e?.author?.login === login)
      if (!mine) return { ready: true, stats: null }
      // Weeks span the repo's entire history, one entry per week including the
      // empty ones. Dropping the zeros keeps a 500-week repo from shipping 500
      // objects across IPC for 20 weeks of actual work.
      const weeks = (Array.isArray(mine.weeks) ? mine.weeks : [])
        .filter((w) => w && (w.c || w.a || w.d))
        .map((w) => ({ w: w.w, c: w.c ?? 0, a: w.a ?? 0, d: w.d ?? 0 }))
      return {
        ready: true,
        stats: {
          repo: `${GH_STATS_OWNER}/${repo}`,
          // Summed rather than read off `total`, so the headline figure and any
          // date-ranged subtotal are derived from the same numbers and can't disagree.
          commits: weeks.reduce((a, w) => a + w.c, 0),
          additions: weeks.reduce((a, w) => a + w.a, 0),
          deletions: weeks.reduce((a, w) => a + w.d, 0),
          weeks
        }
      }
    }
    return { ready: false }
  }

  /** Commit stats for every org repo the user has touched, plus counts of the unsettled ones. */
  private async fetchCommitStats(login: string): Promise<{
    commitStats: GhRepoCommitStats[]
    commitStatsPending: number
    commitStatsStale: number
  }> {
    const repos = await this.orgRepos()
    if (this.progress) this.progress.total += repos.length
    const previous = new Map((this.snapshot?.commitStats ?? []).map((r) => [r.repo, r]))

    const commitStats: GhRepoCommitStats[] = []
    let commitStatsPending = 0
    let commitStatsStale = 0
    let next = 0
    const worker = async (): Promise<void> => {
      for (;;) {
        const i = next++
        if (i >= repos.length) return
        const repo = repos[i]
        const res = await this.contributorStats(repo, login).catch(
          () => ({ ready: false }) as const
        )
        if (!res.ready) {
          // A repo under active development can invalidate its stats cache faster
          // than GitHub recomputes it, so it can stay at 202 indefinitely. Dropping
          // it would silently subtract its whole history from the totals on every
          // refresh; last known figures are the smaller lie. The two outcomes are
          // counted apart because "excluded from the totals" and "included but
          // stale" are opposite claims, and the panel states whichever is true.
          const stale = previous.get(`${GH_STATS_OWNER}/${repo}`)
          if (stale) {
            commitStats.push(stale)
            commitStatsStale++
          } else {
            commitStatsPending++
          }
        } else if (res.stats && res.stats.commits > 0) {
          commitStats.push(res.stats)
        }
        if (this.progress) this.progress.done++
      }
    }
    await Promise.all(Array.from({ length: Math.min(CONTRIB_POOL, repos.length) }, worker))
    commitStats.sort((a, b) => b.commits - a.commits)
    return { commitStats, commitStatsPending, commitStatsStale }
  }

  private async refresh(): Promise<void> {
    try {
      const [me, orgs] = await Promise.all([
        ghJson<{ login: string }>(['api', 'user']),
        ghJson<{ login: string }[]>(['api', 'user/orgs']).catch(() => [])
      ])
      const login = safeName(me?.login ?? '')
      if (!login) throw new Error('could not resolve the signed-in gh user')

      // Own repos are a scope too: side projects live under the personal account,
      // and they're part of "my work" just as much as the org repos are.
      const scopes = [
        ...orgs.map((o) => `org:${safeName(o.login)}`).filter((s) => s !== 'org:'),
        `user:${login}`
      ]
      const buckets: Bucket[] = ['merged', 'closed', 'open']
      // One page per shard is known work up front; the rest is discovered.
      this.progress = { done: 0, total: scopes.length * buckets.length }

      // Shards are independent, so they run concurrently; only the pages *within*
      // a shard are serial. That turns a ~2.5min serial fetch into roughly the
      // length of the single largest shard. The commit-stats sweep hits a different
      // API entirely, so it overlaps the PR fetch rather than following it.
      // A commit-stats failure must not zero out good commit figures, and must not
      // take the PR half down with it — the previous sweep's numbers are kept and
      // the error is surfaced beside them.
      let commitError: string | null = null
      const [shards, commits] = await Promise.all([
        Promise.all(
          scopes.flatMap((scope) => buckets.map((b) => this.fetchShard(scope, b, login)))
        ),
        this.fetchCommitStats(login).catch((e: Error) => {
          commitError = e.message || 'commit stats failed'
          const prev = this.snapshot
          return {
            commitStats: prev?.commitStats ?? [],
            commitStatsPending: prev?.commitStatsPending ?? 0,
            commitStatsStale: prev?.commitStatsStale ?? 0
          }
        })
      ])
      const prs = shards.flat()

      // Reviews left on other people's PRs — one count-only query, no pagination.
      const reviewsGiven = await this.reviewCount(login, scopes)

      this.snapshot = {
        version: VERSION,
        login,
        prs,
        commitStats: commits.commitStats,
        commitStatsPending: commits.commitStatsPending,
        commitStatsStale: commits.commitStatsStale,
        reviewsGiven,
        fetchedAt: Date.now()
      }
      this.lastError = commitError
      this.save()
    } catch (e) {
      // Kept, not thrown: a failed refresh must not discard a good stale snapshot.
      // The panel shows the stale numbers with the error beside them.
      this.lastError = (e as Error).message || 'refresh failed'
    }
  }

  private async reviewCount(login: string, scopes: string[]): Promise<number> {
    // Count-only: `first: 1` with no node fields, so this never pulls PR bodies
    // just to read `issueCount`.
    const one = async (scope: string): Promise<number> => {
      const gql = `{ search(query: "reviewed-by:${login} is:pr -author:${login} ${scope}", type: ISSUE, first: 1) { issueCount } }`
      const out = await ghJson<{ data?: { search?: { issueCount?: number } } }>([
        'api',
        'graphql',
        '-f',
        `query=${gql}`
      ])
      return out.data?.search?.issueCount ?? 0
    }
    const counts = await Promise.all(scopes.map((s) => one(s).catch(() => 0)))
    return counts.reduce((a, b) => a + b, 0)
  }
}

const service = new GitHubStatsService()

export function githubStats(force = false): GhStatsSnapshot {
  return service.stats(force)
}

import { execFile } from 'child_process'
import { get as httpsGet } from 'https'
import { promisify } from 'util'
import {
  GH_MISSING_PROJECT_SCOPE,
  type GhIssue,
  type GhIssueDetail,
  type GhMyIssues,
  type GhProjectBoard,
  type GhProjectItem,
  type GhProjectSummary,
  type GhPullRequest,
  type GitDockCheck
} from '@shared/types'
import { rollupChecks } from '@shared/checks'

const pexec = promisify(execFile)

// ---- Authenticated asset fetch (GitHub-attached images in private repos) ----

let tokenCache: string | null = null
async function ghToken(): Promise<string> {
  if (tokenCache) return tokenCache
  const { stdout } = await pexec('gh', ['auth', 'token'])
  tokenCache = stdout.trim()
  return tokenCache
}

export async function fetchAsset(url: string): Promise<string> {
  const token = await ghToken().catch(() => '')
  return new Promise<string>((resolve, reject) => {
    const go = (u: string, depth: number): void => {
      if (depth > 5) return reject(new Error('too many redirects'))
      let parsed: URL
      try {
        parsed = new URL(u)
      } catch {
        return reject(new Error('bad url'))
      }
      // Only send the GitHub token to GitHub hosts — never to redirected S3 URLs.
      const isGitHub = /(^|\.)github(usercontent)?\.com$/.test(parsed.hostname)
      const headers: Record<string, string> = { 'User-Agent': 'wuphftree' }
      if (isGitHub && token) headers.Authorization = `token ${token}`
      httpsGet(
        { hostname: parsed.hostname, path: parsed.pathname + parsed.search, headers },
        (res) => {
          if (
            res.statusCode &&
            res.statusCode >= 300 &&
            res.statusCode < 400 &&
            res.headers.location
          ) {
            res.resume()
            return go(new URL(res.headers.location, u).toString(), depth + 1)
          }
          if (res.statusCode !== 200) {
            res.resume()
            return reject(new Error(`status ${res.statusCode}`))
          }
          const chunks: Buffer[] = []
          let size = 0
          res.on('data', (c: Buffer) => {
            size += c.length
            if (size > 12 * 1024 * 1024) {
              res.destroy()
              reject(new Error('asset too large'))
              return
            }
            chunks.push(c)
          })
          res.on('end', () => {
            const mime = (res.headers['content-type'] as string) || 'image/png'
            resolve(`data:${mime};base64,${Buffer.concat(chunks).toString('base64')}`)
          })
        }
      ).on('error', reject)
    }
    go(url, 0)
  })
}

// GitHub speaks HTTP/2, and a burst of concurrent `gh` processes — a stats refresh runs
// ~15 at once, one per PR shard plus the contributor pool — can make its edge reset a
// stream: "stream error: stream ID N; CANCEL; received from peer". It is transient and
// says nothing about the request, but a rejected shard fails the whole Promise.all and
// throws away an otherwise complete refresh. Retry those, and only those: a bad scope or
// a missing repo still fails immediately, as it should.
const GH_TRANSIENT =
  /stream error|CANCEL; received from peer|connection reset|unexpected EOF|\bEOF\b|i\/o timeout|TLS handshake|timeout awaiting|\b50[234]\b/i
const GH_ATTEMPTS = 3
const ghDelay = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

async function gh(args: string[]): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    try {
      const { stdout } = await pexec('gh', args, { maxBuffer: 16 * 1024 * 1024 })
      return stdout
    } catch (err) {
      const stderr = (err as { stderr?: string }).stderr ?? (err as Error).message
      if (/read:project|required scopes/i.test(stderr)) {
        throw new Error(GH_MISSING_PROJECT_SCOPE)
      }
      if (attempt + 1 < GH_ATTEMPTS && GH_TRANSIENT.test(stderr)) {
        await ghDelay(400 * (attempt + 1))
        continue
      }
      throw new Error(stderr.trim() || 'gh command failed')
    }
  }
}

// Exported so sibling services (GitHubStatsService) inherit the same scope-error
// mapping and 16MB buffer instead of re-deriving them against a second `gh` wrapper.
export async function ghJson<T>(args: string[]): Promise<T> {
  return JSON.parse(await gh(args)) as T
}

/**
 * The raw stdout, for the callers that must tell an empty body apart from a JSON
 * one — `/stats/contributors` answers 204 (settled, nothing to report) with no body
 * and 202 (still computing) with `{}`, and `ghJson` collapses the first into a
 * parse error indistinguishable from a real failure.
 */
export async function ghText(args: string[]): Promise<string> {
  return gh(args)
}

// ---- Checks rollup ----

type RawCheck = {
  name?: string
  context?: string
  status?: string
  state?: string
  conclusion?: string
  detailsUrl?: string
  targetUrl?: string
}

/**
 * The individual runs behind the rollup. `gh pr list --json statusCheckRollup`
 * has always returned them and this file reduced them to one word on the way
 * out, which made "which check is red?" a question only a browser tab could
 * answer.
 *
 * Two shapes arrive. A CheckRun (an Actions job) splits progress from outcome:
 * `status` COMPLETED plus a `conclusion`, or QUEUED / IN_PROGRESS with the
 * conclusion still EMPTY. A StatusContext (a commit status) carries neither and
 * reports everything in `state`. Collapsing an unfinished run to its conclusion
 * would read as "passed"; it is reported as its status instead, because still
 * running is the one thing a check strip must not round off.
 *
 * Nothing is dropped, not even a nameless entry — the rollup is computed from
 * exactly this array, so a filter here would let the summary count a check the
 * expanded list doesn't show.
 */
function mapCheckRuns(rollup: unknown): GitDockCheck[] {
  if (!Array.isArray(rollup)) return []
  return (rollup as RawCheck[]).map((c) => {
    const status = (c.status || '').toUpperCase()
    const done = !status || status === 'COMPLETED'
    return {
      name: c.name || c.context || 'check',
      state: ((done ? c.conclusion || c.state : status) || 'PENDING').toUpperCase(),
      link: c.detailsUrl || c.targetUrl || undefined
    }
  })
}

// ---- Issues ----

export async function listIssues(
  repo: string,
  state = 'open',
  search = '',
  limit = 50,
  assignee?: string
): Promise<GhIssue[]> {
  type Raw = {
    number: number
    title: string
    state: string
    labels: { name: string; color: string }[]
    assignees: { login: string }[]
    updatedAt: string
    url: string
    milestone: { title: string } | null
  }
  const st = state === 'closed' || state === 'all' ? state : 'open'
  const args = [
    'issue',
    'list',
    '-R',
    repo,
    '--limit',
    String(limit),
    '--json',
    'number,title,state,labels,assignees,updatedAt,url,milestone'
  ]
  // gh ignores the --assignee flag once --search is in play, so the assignee
  // filter has to ride inside the search query in that branch instead.
  if (search.trim()) {
    const asg = assignee ? ` assignee:${assignee}` : ''
    args.push('--search', `${search.trim()} state:${st}${asg} sort:updated-desc`)
  } else {
    args.push('--state', st)
    if (assignee) args.push('--assignee', assignee)
  }
  const rows = await ghJson<Raw[]>(args)
  return rows.map((r) => ({
    number: r.number,
    title: r.title,
    state: r.state,
    labels: r.labels.map((l) => ({ name: l.name, color: l.color })),
    assignees: r.assignees.map((a) => a.login),
    updatedAt: r.updatedAt,
    url: r.url,
    milestone: r.milestone?.title ?? null
  }))
}

const BOARD_QUERY = `query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){issueOrPullRequest(number:$number){... on Issue{projectItems(first:5){nodes{st:fieldValueByName(name:"Status"){... on ProjectV2ItemFieldSingleSelectValue{name}}}}} ... on PullRequest{projectItems(first:5){nodes{st:fieldValueByName(name:"Status"){... on ProjectV2ItemFieldSingleSelectValue{name}}}}}}}}`

const boardStatusCache = new Map<string, { at: number; v: string | null }>()
async function fetchBoardStatus(repo: string, number: number): Promise<string | null> {
  const [owner, name] = repo.split('/')
  if (!owner || !name) return null
  const ck = `${repo}#${number}`
  const c = boardStatusCache.get(ck)
  if (c && Date.now() - c.at < 300000) return c.v // 5 min
  try {
    const out = await ghJson<{
      data?: {
        repository?: {
          issueOrPullRequest?: { projectItems?: { nodes?: { st?: { name?: string } }[] } }
        }
      }
    }>([
      'api',
      'graphql',
      '-f',
      `query=${BOARD_QUERY}`,
      '-F',
      `owner=${owner}`,
      '-F',
      `name=${name}`,
      '-F',
      `number=${number}`
    ])
    const nodes = out.data?.repository?.issueOrPullRequest?.projectItems?.nodes ?? []
    const v = nodes.find((n) => n?.st?.name)?.st?.name ?? null
    boardStatusCache.set(ck, { at: Date.now(), v })
    return v
  } catch {
    /* no project scope */
  }
  boardStatusCache.set(ck, { at: Date.now(), v: null })
  return null
}

// Title for a PR or issue by number. Uses the REST issues endpoint, which covers
// both (a PR is an issue), so it works where `gh issue view` would reject a PR.
export async function refTitle(repo: string, number: number): Promise<string | null> {
  try {
    const r = await ghJson<{ title: string }>([
      'api',
      `repos/${repo}/issues/${number}`,
      '--jq',
      '{title: .title}'
    ])
    return r?.title ?? null
  } catch {
    return null
  }
}

export async function issueDetail(repo: string, number: number): Promise<GhIssueDetail> {
  type Raw = {
    number: number
    title: string
    body: string
    state: string
    author: { login: string }
    labels: { name: string; color: string }[]
    assignees: { login: string }[]
    url: string
    createdAt: string
    milestone: { title: string } | null
    comments: { author: { login: string }; body: string; createdAt: string }[]
  }
  const [r, boardStatus] = await Promise.all([
    ghJson<Raw>([
      'issue',
      'view',
      String(number),
      '-R',
      repo,
      '--json',
      'number,title,body,state,author,labels,assignees,url,createdAt,milestone,comments'
    ]),
    fetchBoardStatus(repo, number)
  ])
  return {
    number: r.number,
    title: r.title,
    body: r.body ?? '',
    state: r.state,
    author: r.author?.login ?? '',
    labels: (r.labels ?? []).map((l) => ({ name: l.name, color: l.color })),
    assignees: (r.assignees ?? []).map((a) => a.login),
    url: r.url,
    createdAt: r.createdAt,
    milestone: r.milestone?.title ?? null,
    boardStatus,
    comments: (r.comments ?? []).map((c) => ({
      author: c.author?.login ?? '',
      body: c.body ?? '',
      createdAt: c.createdAt
    }))
  }
}

export async function addIssueComment(repo: string, number: number, body: string): Promise<void> {
  await gh(['issue', 'comment', String(number), '-R', repo, '--body', body])
}

// Repo metadata for the sidebar editors rarely changes — cache per repo 5 min.
const metaCache = new Map<string, { at: number; data: unknown }>()
async function cachedMeta<T>(key: string, fetch: () => Promise<T>): Promise<T> {
  const c = metaCache.get(key)
  if (c && Date.now() - c.at < 300000) return c.data as T
  const data = await fetch()
  metaCache.set(key, { at: Date.now(), data })
  return data
}

// "My activity this week" for the header bar — cached 10 min (3 cheap searches).
let statsCache: { at: number; data: import('@shared/types').WeeklyStats } | null = null
export async function weeklyStats(): Promise<import('@shared/types').WeeklyStats> {
  if (statsCache && Date.now() - statsCache.at < 600000) return statsCache.data
  const now = new Date()
  const back = (now.getDay() + 6) % 7 // days since Monday
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - back)
  const since = `${monday.getFullYear()}-${String(monday.getMonth() + 1).padStart(2, '0')}-${String(monday.getDate()).padStart(2, '0')}`
  // null (not 0) on failure, so a transient gh error isn't cached as a real zero —
  // otherwise one blip pins the sidebar's weekly badge to 0 for the whole TTL.
  const count = (args: string[]): Promise<number | null> =>
    ghJson<unknown[]>(args)
      .then((r) => r.length)
      .catch(() => null)
  const [merged, open, toReview] = await Promise.all([
    count([
      'search',
      'prs',
      `author:@me`,
      `merged:>=${since}`,
      '--limit',
      '100',
      '--json',
      'number'
    ]),
    count(['search', 'prs', '--author=@me', '--state=open', '--limit', '100', '--json', 'number']),
    count([
      'search',
      'prs',
      '--review-requested=@me',
      '--state=open',
      '--limit',
      '100',
      '--json',
      'number'
    ])
  ])
  const data = { merged: merged ?? 0, open: open ?? 0, toReview: toReview ?? 0 }
  // Only cache a clean fetch; if any query failed, return what we have but let the
  // next call retry instead of serving zeros for the next 10 minutes.
  if (merged !== null && open !== null && toReview !== null) statsCache = { at: Date.now(), data }
  return data
}

export async function rateLimit(): Promise<import('@shared/types').GhRateLimit> {
  const out = await ghJson<{
    resources: Record<string, { remaining: number; limit: number; reset: number }>
  }>(['api', 'rate_limit'])
  const pick = (k: string): { remaining: number; limit: number; reset: number } => {
    const r = out.resources?.[k]
    return { remaining: r?.remaining ?? 0, limit: r?.limit ?? 0, reset: r?.reset ?? 0 }
  }
  return { graphql: pick('graphql'), core: pick('core') }
}

export async function repoLabels(repo: string): Promise<{ name: string; color: string }[]> {
  return cachedMeta(`labels:${repo}`, () =>
    ghJson<{ name: string; color: string }[]>([
      'label',
      'list',
      '-R',
      repo,
      '--limit',
      '200',
      '--json',
      'name,color'
    ])
  )
}

export async function repoAssignees(repo: string): Promise<string[]> {
  return cachedMeta(`assignees:${repo}`, async () => {
    const rows = await ghJson<{ login: string }[]>(['api', `repos/${repo}/assignees?per_page=100`])
    return rows.map((a) => a.login)
  })
}

export async function repoMilestones(repo: string): Promise<string[]> {
  return cachedMeta(`milestones:${repo}`, async () => {
    const rows = await ghJson<{ title: string }[]>([
      'api',
      `repos/${repo}/milestones?state=open&per_page=100`
    ])
    return rows.map((m) => m.title)
  })
}

export async function editIssue(
  repo: string,
  number: number,
  patch: GhIssueEditImport
): Promise<void> {
  const args = ['issue', 'edit', String(number), '-R', repo]
  for (const l of patch.addLabels ?? []) args.push('--add-label', l)
  for (const l of patch.removeLabels ?? []) args.push('--remove-label', l)
  for (const a of patch.addAssignees ?? []) args.push('--add-assignee', a)
  for (const a of patch.removeAssignees ?? []) args.push('--remove-assignee', a)
  if (patch.milestone === null) args.push('--remove-milestone')
  else if (patch.milestone) args.push('--milestone', patch.milestone)
  if (args.length > 5) await gh(args)
}
type GhIssueEditImport = import('@shared/types').GhIssueEdit

export async function setIssueState(
  repo: string,
  number: number,
  action: 'close' | 'reopen'
): Promise<void> {
  await gh(['issue', action, String(number), '-R', repo])
}

export async function editPullRequest(
  repo: string,
  number: number,
  patch: { title?: string; body?: string; addReviewer?: string; removeReviewer?: string }
): Promise<void> {
  const args = ['pr', 'edit', String(number), '-R', repo]
  if (patch.title != null) args.push('--title', patch.title)
  if (patch.body != null) args.push('--body', patch.body)
  if (patch.addReviewer) args.push('--add-reviewer', patch.addReviewer)
  if (patch.removeReviewer) args.push('--remove-reviewer', patch.removeReviewer)
  if (args.length > 6) await gh(args)
}

export async function setPullRequestState(
  repo: string,
  number: number,
  state: 'draft' | 'ready' | 'closed' | 'open'
): Promise<void> {
  if (state === 'closed') await gh(['pr', 'close', String(number), '-R', repo])
  else if (state === 'open') await gh(['pr', 'reopen', String(number), '-R', repo])
  else
    await gh(['pr', 'ready', String(number), '-R', repo, ...(state === 'draft' ? ['--undo'] : [])])
}

// ---- Pull requests ----

type RawPR = {
  number: number
  title: string
  state: string
  isDraft: boolean
  headRefName: string
  reviewDecision: string
  statusCheckRollup: unknown
  author: { login: string }
  updatedAt: string
  url: string
  body?: string
  baseRefName?: string
  additions?: number
  deletions?: number
  comments?: unknown[]
  latestReviews?: { author: { login: string } }[]
  reviewRequests?: { login: string }[]
}

function mapPR(r: RawPR, repo: string): GhPullRequest {
  const checks = mapCheckRuns(r.statusCheckRollup)
  return {
    number: r.number,
    title: r.title,
    state: r.state,
    isDraft: r.isDraft,
    headRefName: r.headRefName,
    reviewDecision: r.reviewDecision || null,
    checksState: rollupChecks(checks),
    checks,
    author: r.author?.login ?? '',
    updatedAt: r.updatedAt,
    url: r.url,
    repo,
    body: r.body ?? '',
    baseRefName: r.baseRefName ?? '',
    additions: r.additions ?? 0,
    deletions: r.deletions ?? 0,
    commentsCount: r.comments?.length ?? 0,
    comments:
      (
        r.comments as
          { author?: { login?: string }; body?: string; createdAt?: string }[] | undefined
      )?.map((comment) => ({
        author: comment.author?.login ?? '',
        body: comment.body ?? '',
        createdAt: comment.createdAt ?? ''
      })) ?? [],
    reviewers: [
      ...new Set(
        [
          ...(r.reviewRequests ?? []).map((reviewer) => reviewer.login),
          ...(r.latestReviews ?? []).map((review) => review.author?.login)
        ].filter(Boolean)
      )
    ]
  }
}

const PR_FIELDS =
  'number,title,state,isDraft,headRefName,baseRefName,reviewDecision,statusCheckRollup,author,updatedAt,url,body,additions,deletions,comments,latestReviews,reviewRequests'

export async function getPullRequest(repo: string, number: number): Promise<GhPullRequest> {
  return mapPR(
    await ghJson<RawPR>(['pr', 'view', String(number), '-R', repo, '--json', PR_FIELDS]),
    repo
  )
}

export async function listMyPRs(repo: string): Promise<GhPullRequest[]> {
  const rows = await ghJson<RawPR[]>([
    'pr',
    'list',
    '-R',
    repo,
    '--author',
    '@me',
    '--state',
    'open',
    '--limit',
    '50',
    '--json',
    PR_FIELDS
  ])
  return rows.map((r) => mapPR(r, repo))
}

let myPrsCache: { at: number; value: GhPullRequest[] } | null = null
let myPrsLoading: Promise<GhPullRequest[]> | null = null

export async function listMyPRsAll(force = false): Promise<GhPullRequest[]> {
  if (!force && myPrsCache && Date.now() - myPrsCache.at < 5 * 60_000) return myPrsCache.value
  if (myPrsLoading) return myPrsLoading
  myPrsLoading = loadMyPRsAll()
    .then((value) => {
      myPrsCache = { at: Date.now(), value }
      return value
    })
    .finally(() => {
      myPrsLoading = null
    })
  return myPrsLoading
}

async function loadMyPRsAll(): Promise<GhPullRequest[]> {
  type Raw = {
    number: number
    title: string
    repository: { nameWithOwner: string }
    url: string
    isDraft?: boolean
    updatedAt: string
  }
  const rows = await ghJson<Raw[]>([
    'search',
    'prs',
    '--author=@me',
    '--state=open',
    '--limit',
    '100',
    '--json',
    'number,title,repository,url,updatedAt,isDraft'
  ])
  // gh search can't return the head branch, so enrich per repo (only the handful
  // with your open PRs) via `gh pr list`, which does. Keyed repo#number.
  const repos = [...new Set(rows.map((r) => r.repository?.nameWithOwner).filter(Boolean))]
  const heads = new Map<string, string>()
  const checks = new Map<string, string | null>()
  const runs = new Map<string, GitDockCheck[]>()
  const decisions = new Map<string, string | null>()
  const details = new Map<
    string,
    {
      baseRefName: string
      body: string
      additions: number
      deletions: number
      comments: unknown[]
      author: { login: string }
      latestReviews: { author: { login: string } }[]
      reviewRequests: { login: string }[]
    }
  >()
  await Promise.all(
    repos.map(async (repo) => {
      try {
        // Also pull the check rollup and review decision here. `gh search prs` cannot
        // return them, and the dock was rendering "no checks" for every PR — which reads
        // as "there are none" when the truth was "we never asked".
        const prs = await ghJson<
          {
            number: number
            headRefName: string
            baseRefName: string
            statusCheckRollup: unknown
            reviewDecision: string | null
            body: string
            additions: number
            deletions: number
            comments: unknown[]
            author: { login: string }
            latestReviews: { author: { login: string } }[]
            reviewRequests: { login: string }[]
          }[]
        >([
          'pr',
          'list',
          '-R',
          repo as string,
          '--state',
          'open',
          '--limit',
          '100',
          '--json',
          'number,headRefName,baseRefName,statusCheckRollup,reviewDecision,body,additions,deletions,comments,author,latestReviews,reviewRequests'
        ])
        for (const p of prs) {
          const key = `${repo}#${p.number}`
          const mapped = mapCheckRuns(p.statusCheckRollup)
          heads.set(key, p.headRefName)
          checks.set(key, rollupChecks(mapped))
          runs.set(key, mapped)
          decisions.set(key, p.reviewDecision ?? null)
          details.set(key, p)
        }
      } catch {
        /* repo may be inaccessible; leave heads empty for it */
      }
    })
  )
  return rows.map((r) => ({
    number: r.number,
    title: r.title,
    state: 'OPEN',
    isDraft: r.isDraft ?? false,
    headRefName: heads.get(`${r.repository?.nameWithOwner}#${r.number}`) ?? '',
    reviewDecision: decisions.get(`${r.repository?.nameWithOwner}#${r.number}`) ?? null,
    checksState: checks.get(`${r.repository?.nameWithOwner}#${r.number}`) ?? null,
    checks: runs.get(`${r.repository?.nameWithOwner}#${r.number}`),
    author: details.get(`${r.repository?.nameWithOwner}#${r.number}`)?.author?.login ?? '',
    updatedAt: r.updatedAt,
    url: r.url,
    repo: r.repository?.nameWithOwner ?? '',
    body: details.get(`${r.repository?.nameWithOwner}#${r.number}`)?.body ?? '',
    baseRefName: details.get(`${r.repository?.nameWithOwner}#${r.number}`)?.baseRefName ?? '',
    additions: details.get(`${r.repository?.nameWithOwner}#${r.number}`)?.additions ?? 0,
    deletions: details.get(`${r.repository?.nameWithOwner}#${r.number}`)?.deletions ?? 0,
    commentsCount: details.get(`${r.repository?.nameWithOwner}#${r.number}`)?.comments?.length ?? 0,
    comments:
      (
        details.get(`${r.repository?.nameWithOwner}#${r.number}`)?.comments as
          { author?: { login?: string }; body?: string; createdAt?: string }[] | undefined
      )?.map((comment) => ({
        author: comment.author?.login ?? '',
        body: comment.body ?? '',
        createdAt: comment.createdAt ?? ''
      })) ?? [],
    reviewers: [
      ...new Set(
        [
          ...(details.get(`${r.repository?.nameWithOwner}#${r.number}`)?.reviewRequests ?? []).map(
            (reviewer) => reviewer.login
          ),
          ...(details.get(`${r.repository?.nameWithOwner}#${r.number}`)?.latestReviews ?? []).map(
            (review) => review.author?.login
          )
        ].filter(Boolean)
      )
    ]
  }))
}

// Head branches of your recently-merged PRs, as `repo#head`. Used to move a
// local branch into the sidebar's "Merged" section once its PR merges — git
// alone misses squash-merges (the branch isn't an ancestor) until a prune.
let mergedHeadsCache: { at: number; v: string[] } | null = null
export async function listMergedHeads(): Promise<string[]> {
  if (mergedHeadsCache && Date.now() - mergedHeadsCache.at < 120000) return mergedHeadsCache.v
  // `gh search prs --state` only accepts open|closed, so filter merged via the
  // search-query syntax instead.
  const rows = await ghJson<{ number: number; repository: { nameWithOwner: string } }[]>([
    'search',
    'prs',
    'author:@me',
    'is:merged',
    'sort:updated-desc',
    '--limit',
    '80',
    '--json',
    'number,repository'
  ])
  const byRepo = new Map<string, Set<number>>()
  for (const r of rows) {
    const repo = r.repository?.nameWithOwner
    if (!repo) continue
    ;(byRepo.get(repo) ?? byRepo.set(repo, new Set()).get(repo)!).add(r.number)
  }
  const heads: string[] = []
  await Promise.all(
    [...byRepo].map(async ([repo, nums]) => {
      try {
        const prs = await ghJson<{ number: number; headRefName: string }[]>([
          'pr',
          'list',
          '-R',
          repo,
          '--state',
          'merged',
          '--limit',
          '100',
          '--json',
          'number,headRefName'
        ])
        for (const p of prs)
          if (nums.has(p.number) && p.headRefName) heads.push(`${repo}#${p.headRefName}`)
      } catch {
        /* repo may be inaccessible */
      }
    })
  )
  mergedHeadsCache = { at: Date.now(), v: heads }
  return heads
}

export async function listReviewPRs(): Promise<GhPullRequest[]> {
  type Raw = {
    number: number
    title: string
    repository: { nameWithOwner: string }
    url: string
    author?: { login?: string } | string
    isDraft?: boolean
    updatedAt: string
  }
  const rows = await ghJson<Raw[]>([
    'search',
    'prs',
    '--review-requested=@me',
    '--state=open',
    '--limit',
    '50',
    '--json',
    'number,title,repository,url,author,updatedAt,isDraft'
  ])
  return rows.map((r) => ({
    number: r.number,
    title: r.title,
    state: 'OPEN',
    isDraft: r.isDraft ?? false,
    headRefName: '',
    reviewDecision: 'REVIEW_REQUIRED',
    checksState: null,
    author: typeof r.author === 'string' ? r.author : (r.author?.login ?? ''),
    updatedAt: r.updatedAt,
    url: r.url,
    repo: r.repository?.nameWithOwner ?? ''
  }))
}

// ---- Enrich session PR/issue refs with current state (cached, short TTL) ----

const stateCache = new Map<string, { at: number; data: Partial<SessionRefImport> }>()
type SessionRefImport = import('@shared/types').SessionRef

const STATUS_FRAG = `projectItems(first:5){nodes{st:fieldValueByName(name:"Status"){... on ProjectV2ItemFieldSingleSelectValue{name}}}}`

function refBlock(r: SessionRefImport, i: number, withBoard: boolean): string {
  const [owner, name] = r.repo.split('/')
  const frag = withBoard ? STATUS_FRAG : ''
  return `r${i}: repository(owner:"${owner}", name:"${name}"){ issueOrPullRequest(number:${r.number}){ __typename ... on Issue{ state ${frag} } ... on PullRequest{ state isDraft reviewDecision ${frag} } } }`
}

type GqlNode = {
  state?: string
  isDraft?: boolean
  reviewDecision?: string
  projectItems?: { nodes?: { st?: { name?: string } }[] }
}

// Fetch every ref's state (+ board status) in ONE GraphQL request via aliases,
// instead of 2 API calls per ref. Falls back to a board-less query if the token
// lacks read:project (so states still resolve).
async function batchStates(
  refs: SessionRefImport[]
): Promise<Map<string, Partial<SessionRefImport>>> {
  const map = new Map<string, Partial<SessionRefImport>>()
  if (refs.length === 0) return map
  const run = async (withBoard: boolean): Promise<void> => {
    const query = `query{ ${refs.map((r, i) => refBlock(r, i, withBoard)).join('\n')} }`
    const out = await ghJson<{ data?: Record<string, { issueOrPullRequest?: GqlNode }> }>([
      'api',
      'graphql',
      '-f',
      `query=${query}`
    ])
    refs.forEach((r, i) => {
      const node = out.data?.[`r${i}`]?.issueOrPullRequest
      if (!node) return
      const board = node.projectItems?.nodes?.find((n) => n?.st?.name)?.st?.name
      map.set(r.url, {
        state: node.state,
        isDraft: node.isDraft,
        reviewDecision: node.reviewDecision || undefined,
        boardStatus: board || undefined
      })
    })
  }
  try {
    await run(true)
  } catch (e) {
    if (/read:project|required scopes/i.test((e as Error).message))
      await run(false).catch(() => undefined)
  }
  return map
}

// The commit a PR was merged from, plus the branch it came from. Squash-merging makes
// git ancestry useless for "is this branch's work in main" (the squash commit is a new
// SHA that the branch never contained), so cleanup compares the local tip to THIS
// instead. headRefName is returned so the caller can prove the PR belongs to the branch
// it is about to delete.
const prHeadCache = new Map<
  string,
  { at: number; v: { oid: string; headRefName: string } | null }
>()
export async function prHead(
  repo: string,
  number: number
): Promise<{ oid: string; headRefName: string } | null> {
  const key = `${repo}#${number}`
  const hit = prHeadCache.get(key)
  if (hit && Date.now() - hit.at < 600000) return hit.v
  let v: { oid: string; headRefName: string } | null = null
  try {
    const r = await ghJson<{ headRefOid?: string; headRefName?: string }>([
      'pr',
      'view',
      String(number),
      '-R',
      repo,
      '--json',
      'headRefOid,headRefName'
    ])
    if (r?.headRefOid && r?.headRefName) v = { oid: r.headRefOid, headRefName: r.headRefName }
  } catch {
    /* gh down, no auth, PR gone — an unknown head blocks nothing and authorises nothing */
  }
  prHeadCache.set(key, { at: Date.now(), v })
  return v
}

export async function enrichLinks(refs: SessionRefImport[]): Promise<SessionRefImport[]> {
  const now = Date.now()
  const stale = refs.filter((r) => {
    const c = stateCache.get(r.url)
    return !(c && now - c.at < 600000) // cache 10 min
  })
  if (stale.length) {
    const states = await batchStates(stale)
    for (const [url, data] of states) stateCache.set(url, { at: now, data })
  }
  return refs.map((r) => ({ ...r, ...(stateCache.get(r.url)?.data ?? {}) }))
}

// ---- Projects v2 (needs read:project scope) ----

const projectsCache = new Map<string, { at: number; data: GhProjectSummary[] }>()

export async function listProjects(owner: string): Promise<GhProjectSummary[]> {
  const cached = projectsCache.get(owner)
  if (cached && Date.now() - cached.at < 300000) return cached.data // 5 min
  type Raw = { projects: { number: number; title: string; url: string }[] }
  const out = await ghJson<Raw>([
    'project',
    'list',
    '--owner',
    owner,
    '--format',
    'json',
    '--limit',
    '50'
  ])
  const data = (out.projects ?? []).map((p) => ({ number: p.number, title: p.title, url: p.url }))
  projectsCache.set(owner, { at: Date.now(), data })
  return data
}

function nameWithOwnerFromUrl(url: string | undefined): string | null {
  if (!url) return null
  const m = url.match(/github\.com\/([^/]+\/[^/]+)/)
  return m ? m[1] : null
}

// Board Status option names in column order for the owner's Technology Pipeline
// project — used to order the dock's "Mine" groups. Cheap (field-list only) and
// cached; the columns rarely change.
const statusOrderCache = new Map<string, { at: number; v: string[] }>()
async function pipelineStatusOrder(owner: string): Promise<string[]> {
  const c = statusOrderCache.get(owner)
  if (c && Date.now() - c.at < 600000) return c.v // 10 min
  try {
    const projects = await listProjects(owner)
    const proj = projects.find((p) => /technology pipeline/i.test(p.title)) ?? projects[0]
    if (!proj) return []
    const out = await ghJson<{ fields: { name: string; options?: { name: string }[] }[] }>([
      'project',
      'field-list',
      String(proj.number),
      '--owner',
      owner,
      '--format',
      'json',
      '--limit',
      '50'
    ])
    const status = out.fields.find((f) => /^status$/i.test(f.name))
    const v = status?.options?.map((o) => o.name) ?? []
    statusOrderCache.set(owner, { at: Date.now(), v })
    return v
  } catch {
    return []
  }
}

// The board status for many issues in ONE repo, batched into GraphQL requests via
// aliases (chunks of 25) rather than a per-issue round-trip. Returns null status
// for issues that aren't on any project board.
async function fetchBoardStatuses(
  repo: string,
  numbers: number[]
): Promise<Map<number, string | null>> {
  const result = new Map<number, string | null>()
  const [owner, name] = repo.split('/')
  if (!owner || !name || numbers.length === 0) return result
  const chunks: number[][] = []
  for (let i = 0; i < numbers.length; i += 25) chunks.push(numbers.slice(i, i + 25))
  await Promise.all(
    chunks.map(async (chunk) => {
      const body = chunk
        .map(
          (n) =>
            `_${n}: issueOrPullRequest(number:${n}){... on Issue{${STATUS_FRAG}} ... on PullRequest{${STATUS_FRAG}}}`
        )
        .join(' ')
      const query = `query{repository(owner:"${owner}",name:"${name}"){${body}}}`
      try {
        const out = await ghJson<{
          data?: {
            repository?: Record<
              string,
              { projectItems?: { nodes?: { st?: { name?: string } }[] } } | null
            >
          }
        }>(['api', 'graphql', '-f', `query=${query}`])
        const rep = out.data?.repository ?? {}
        for (const n of chunk) {
          const node = rep[`_${n}`]
          result.set(n, node?.projectItems?.nodes?.find((x) => x?.st?.name)?.st?.name ?? null)
        }
      } catch {
        for (const n of chunk) result.set(n, null)
      }
    })
  )
  return result
}

// Every issue assigned to the viewer in a repo, each tagged with its board status.
// Built from the issue search (authoritative + carries labels) plus a batched
// status lookup — NOT from the project item-list, which caps at 400 and silently
// drops most of a large project's cards.
export async function myIssuesByStatus(repo: string): Promise<GhMyIssues> {
  const [owner] = repo.split('/')
  // Fetch open and closed separately: a single `state:all` list is capped and gets
  // flooded by closed "Done" issues, which truncates older *open* work (the tickets
  // that were going missing). Open is fetched generously so active work is complete;
  // closed is bounded (it only feeds the collapsed Done/shipped groups).
  const [openIssues, closedIssues, statusOrder] = await Promise.all([
    listIssues(repo, 'open', '', 300, '@me'),
    listIssues(repo, 'closed', '', 200, '@me'),
    pipelineStatusOrder(owner)
  ])
  const issues = [...openIssues, ...closedIssues]
  const statuses = await fetchBoardStatuses(
    repo,
    issues.map((i) => i.number)
  )
  return {
    statusOrder,
    issues: issues.map((i) => ({
      number: i.number,
      title: i.title,
      url: i.url,
      state: i.state,
      status: statuses.get(i.number) ?? null,
      labels: i.labels
    }))
  }
}

const boardCache = new Map<string, { at: number; data: GhProjectBoard }>()

export async function projectItems(
  owner: string,
  number: number,
  force = false
): Promise<GhProjectBoard> {
  // The board fetch (item-list of all cards) is GraphQL-point-expensive; cache it
  // so re-opening the tab / re-rendering doesn't re-query. Refresh forces.
  const cacheKey = `${owner}/${number}`
  const cached = boardCache.get(cacheKey)
  if (!force && cached && Date.now() - cached.at < 300000) return cached.data // 5 min

  type RawItem = {
    id: string
    title?: string
    assignees?: string[]
    content?: { type?: string; url?: string; title?: string; repository?: string }
    [k: string]: unknown
  }
  type RawField = { id: string; name: string; options?: { id: string; name: string }[] }

  const [itemsOut, fieldsOut, viewOut, summaries] = await Promise.all([
    ghJson<{ items: RawItem[] }>([
      'project',
      'item-list',
      String(number),
      '--owner',
      owner,
      '--format',
      'json',
      '--limit',
      '400'
    ]),
    ghJson<{ fields: RawField[] }>([
      'project',
      'field-list',
      String(number),
      '--owner',
      owner,
      '--format',
      'json',
      '--limit',
      '50'
    ]),
    ghJson<{ id: string }>([
      'project',
      'view',
      String(number),
      '--owner',
      owner,
      '--format',
      'json'
    ]),
    listProjects(owner)
  ])

  const summary = summaries.find((p) => p.number === number)
  const fields = (fieldsOut.fields ?? [])
    .filter((f) => Array.isArray(f.options) && f.options.length > 0)
    .map((f) => ({
      id: f.id,
      name: f.name,
      options: (f.options ?? []).map((o) => ({ id: o.id, name: o.name }))
    }))

  const items: GhProjectItem[] = (itemsOut.items ?? []).map((it) => {
    const fieldValues: Record<string, string> = {}
    for (const f of fields) {
      const v = it[f.name.toLowerCase()]
      if (typeof v === 'string') fieldValues[f.name] = v
    }
    return {
      id: it.id,
      title: it.title ?? it.content?.title ?? '(untitled)',
      type: (it.content?.type as GhProjectItem['type']) ?? 'DraftIssue',
      url: it.content?.url ?? null,
      repo: it.content?.repository ?? nameWithOwnerFromUrl(it.content?.url),
      assignees: it.assignees ?? [],
      fieldValues
    }
  })

  const result: GhProjectBoard = {
    title: summary?.title ?? `Project #${number}`,
    number,
    url: summary?.url ?? '',
    projectId: viewOut.id,
    fields,
    items
  }
  boardCache.set(cacheKey, { at: Date.now(), data: result })
  return result
}

export async function setProjectItemField(
  projectId: string,
  itemId: string,
  fieldId: string,
  optionId: string
): Promise<void> {
  const base = [
    'project',
    'item-edit',
    '--id',
    itemId,
    '--project-id',
    projectId,
    '--field-id',
    fieldId
  ]
  // Empty optionId clears the field (drag back to "No status").
  await gh(optionId ? [...base, '--single-select-option-id', optionId] : [...base, '--clear'])
  boardCache.clear() // next non-optimistic load should see the change
}

// Small 5-min cache for the per-PR auxiliary lookups (status + greptile), keyed
// by type+repo#number, so re-renders don't re-query.
const prAuxCache = new Map<string, { at: number; data: unknown }>()
async function prAux<T>(key: string, fetch: () => Promise<T>, ttl = 300000): Promise<T> {
  const hit = prAuxCache.get(key)
  if (hit && Date.now() - hit.at < ttl) return hit.data as T
  const data = await fetch()
  prAuxCache.set(key, { at: Date.now(), data })
  return data
}

// Targeted query for just this issue/PR's project item(s) + Status field — ~1
// GraphQL point, vs. the whole-board fetch. One entry per project it's on.
export async function prProjectStatus(
  repo: string,
  number: number,
  kind: 'issue' | 'pr'
): Promise<import('@shared/types').PrProjectStatus[]> {
  return prAux(`status:${kind}:${repo}#${number}`, async () => {
    const [owner, name] = repo.split('/')
    const root = kind === 'pr' ? 'pullRequest' : 'issue'
    const q = `query{repository(owner:"${owner}",name:"${name}"){${root}(number:${number}){projectItems(first:10){nodes{id project{id title field(name:"Status"){... on ProjectV2SingleSelectField{id options{id name}}}} fieldValueByName(name:"Status"){... on ProjectV2ItemFieldSingleSelectValue{optionId name}}}}}}}`
    type Node = {
      id: string
      project?: {
        id: string
        title: string
        field?: { id: string; options?: { id: string; name: string }[] }
      }
      fieldValueByName?: { optionId?: string; name?: string } | null
    }
    let out: {
      data?: { repository?: Record<string, { projectItems?: { nodes?: Node[] } } | null> }
    }
    try {
      out = await ghJson(['api', 'graphql', '-f', `query=${q}`])
    } catch {
      return []
    }
    const nodes = out.data?.repository?.[root]?.projectItems?.nodes ?? []
    const res: import('@shared/types').PrProjectStatus[] = []
    for (const n of nodes) {
      if (!n.project?.field?.id) continue
      res.push({
        projectId: n.project.id,
        projectTitle: n.project.title,
        itemId: n.id,
        fieldId: n.project.field.id,
        current: n.fieldValueByName?.name ?? null,
        currentOptionId: n.fieldValueByName?.optionId ?? null,
        options: n.project.field.options ?? []
      })
    }
    return res
  })
}

// PRs that shipped between two deployed SHAs: the git compare range, with PR
// numbers/titles parsed from the commit messages (squash "title (#N)" or merge
// "Merge pull request #N"). One gh call, cached 5 min. base/head accept short SHAs.
export async function prsInRange(
  repo: string,
  base: string,
  head: string
): Promise<import('@shared/types').PrInRange[]> {
  if (!base || !head || base === head) return []
  return prAux(`range:${repo}:${base}..${head}`, async () => {
    let messages: string[]
    try {
      messages = await ghJson<string[]>([
        'api',
        `repos/${repo}/compare/${base}...${head}`,
        '--jq',
        '[.commits[].commit.message]'
      ])
    } catch {
      return []
    }
    const seen = new Map<number, import('@shared/types').PrInRange>()
    for (const msg of messages) {
      const first = (msg ?? '').split('\n')[0]
      const m = first.match(/\(#(\d+)\)\s*$/) || first.match(/#(\d+)/)
      if (!m) continue
      const number = Number(m[1])
      if (seen.has(number)) continue
      const title = first
        .replace(/\s*\(#\d+\)\s*$/, '')
        .replace(/^Merge pull request #\d+ from \S+/, '')
        .trim()
      seen.set(number, {
        number,
        title: title || `PR #${number}`,
        url: `https://github.com/${repo}/pull/${number}`
      })
    }
    return [...seen.values()]
  })
}

// Files changed by a PR (paths only), for deploy culprit-correlation. Cached 5 min.
export async function prFiles(repo: string, number: number): Promise<string[]> {
  return prAux(`files:${repo}#${number}`, () =>
    ghJson<string[]>([
      'pr',
      'view',
      String(number),
      '-R',
      repo,
      '--json',
      'files',
      '--jq',
      '[.files[].path]'
    ]).catch(() => [] as string[])
  )
}

// The full PR diff (checkout-independent), via gh. Cached 5 min.
export async function prDiff(repo: string, number: number): Promise<string> {
  return prAux(`diff:${repo}#${number}`, () =>
    gh(['pr', 'diff', String(number), '-R', repo]).catch(() => '')
  )
}

// Greptile review for a PR: the "Confidence Score: N/5" + summary from the PR
// description, plus the resolvable inline review threads. One GraphQL query,
// cached 60s so newly-posted Greptile feedback surfaces quickly.
export async function prGreptileReview(
  repo: string,
  number: number
): Promise<import('@shared/types').GreptileReview> {
  return prAux(
    `greptile:${repo}#${number}`,
    async () => {
      const [owner, name] = repo.split('/')
      const q = `query{repository(owner:"${owner}",name:"${name}"){pullRequest(number:${number}){body reviewThreads(first:100){nodes{id isResolved path line comments(first:30){nodes{databaseId author{login} body url}}}}}}}`
      type Comment = {
        databaseId?: number
        author?: { login?: string }
        body?: string
        url?: string
      }
      type Thread = {
        id: string
        isResolved: boolean
        path?: string
        line?: number
        comments?: { nodes?: Comment[] }
      }
      let out: {
        data?: {
          repository?: { pullRequest?: { body?: string; reviewThreads?: { nodes?: Thread[] } } }
        }
      }
      try {
        out = await ghJson(['api', 'graphql', '-f', `query=${q}`])
      } catch {
        return { confidence: null, summary: '', threads: [] }
      }
      const pr = out.data?.repository?.pullRequest
      const body = pr?.body ?? ''
      const m = body.match(/Confidence Score:\s*(\d)\s*\/\s*5/i)
      const confidence = m ? Number(m[1]) : null
      let summary = ''
      if (m) {
        const after = body.slice(body.indexOf(m[0]) + m[0].length)
        // up to the next markdown heading / "Important Files" section
        summary = after
          .split(/\n#{1,6}\s|\n\s*\*?\*?Important Files/i)[0]
          .trim()
          .slice(0, 1000)
      }
      const threads = (pr?.reviewThreads?.nodes ?? [])
        .filter((t) =>
          (t.comments?.nodes ?? []).some((c) =>
            (c.author?.login ?? '').toLowerCase().includes('greptile')
          )
        )
        .map((t) => {
          const comments = t.comments?.nodes ?? []
          return {
            id: t.id,
            isResolved: t.isResolved,
            replyToId: comments[0]?.databaseId ?? null,
            comments: comments.map((c) => ({
              author: c.author?.login ?? 'greptile',
              body: c.body ?? '',
              path: t.path,
              line: t.line,
              url: c.url ?? ''
            }))
          }
        })
      return { confidence, summary, threads }
    },
    60000
  )
}

async function resolveReviewThreadById(threadId: string): Promise<void> {
  const q = `mutation{resolveReviewThread(input:{threadId:"${threadId}"}){thread{id}}}`
  await ghJson(['api', 'graphql', '-f', `query=${q}`])
  prAuxCache.clear()
}

export async function resolveGreptileThread(threadId: string): Promise<void> {
  await resolveReviewThreadById(threadId)
}

// Defer: post a "deferred" reply, then resolve the thread.
export async function deferGreptileThread(
  repo: string,
  prNumber: number,
  threadId: string,
  replyToId: number | null
): Promise<void> {
  if (replyToId) {
    await gh([
      'api',
      `repos/${repo}/pulls/${prNumber}/comments/${replyToId}/replies`,
      '-f',
      'body=Deferred — will address in a follow-up.'
    ]).catch(() => '')
  }
  await resolveReviewThreadById(threadId)
}

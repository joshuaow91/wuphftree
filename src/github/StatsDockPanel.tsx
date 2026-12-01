import { useEffect, useMemo, useState } from 'react'
import {
  GH_STATS_OWNER,
  type GhRepoCommitStats,
  type GhStatPr,
  type GhStatsSnapshot
} from '@shared/types'
import { Icon } from '../components/Icon'
import { IconButton } from '../components/Button'

// "Fun numbers" panel: your whole authored-PR history plus your commit history on
// main, aggregated.
//
// Main sends both datasets once (see GitHubStatsService for why each is fetched the
// way it is). Every number below is derived here, in a useMemo over those arrays, so
// dragging the custom date range re-aggregates locally instead of costing a GitHub
// round-trip per keystroke.
//
// The panel deliberately reports three different counts of "work", because they are
// three different things and collapsing them is what made the old panel misleading:
//
//   commits on main    real history. Squash merge makes one merged PR one commit, so
//                      this splits cleanly into "from PRs" and "direct to main".
//   commits written    pre-squash. What the PRs were composed of before they landed
//                      as one commit each. Bigger, and not history.
//   lines              two measures. The commit-derived one is everything on main;
//                      the PR-derived one counts only what went through a PR.
//
// The PR figures cannot see direct-to-main work at all — that's ~60% of the commits
// in example_dashboard — so they are never the headline.

type RangeId = 'all' | 'd30' | 'm12' | 'custom'

const RANGES: { id: RangeId; label: string }[] = [
  { id: 'all', label: 'All time' },
  { id: 'd30', label: '30 days' },
  { id: 'm12', label: '12 months' },
  { id: 'custom', label: 'Custom' }
]

const DAY = 86400000

const nf = new Intl.NumberFormat('en-US')
const cf = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 })
// Full digits stay readable up to five figures; past that the compact form keeps
// a stat tile from wrapping in a 460px dock.
const compact = (n: number): string => (n >= 100000 ? cf.format(n) : nf.format(n))

function isoDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10)
}

/** "4m ago" / "2h ago" / "3d ago" — the snapshot's age, so stale numbers say so. */
function ago(ms: number): string {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000))
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.round(s / 60)}m ago`
  if (s < 86400) return `${Math.round(s / 3600)}h ago`
  return `${Math.round(s / 86400)}d ago`
}

function hours(h: number): string {
  if (h < 1) return `${Math.round(h * 60)}m`
  if (h < 48) return `${h.toFixed(1)}h`
  return `${(h / 24).toFixed(1)}d`
}

interface Bucketed {
  key: string
  label: string
  count: number
}

interface RepoRow {
  repo: string
  count: number
  additions: number
  deletions: number
}

interface Agg {
  merged: number
  closed: number
  open: number
  additions: number
  deletions: number
  commits: number
  files: number
  avgSize: number
  medianLead: number | null
  activeDays: number
  bestStreak: number
  buckets: Bucketed[]
  bucketUnit: 'day' | 'month'
  repos: RepoRow[]
  largest: GhStatPr | null
  busiest: Bucketed | null
}

const MONTH_LABEL = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec'
]

function aggregate(prs: GhStatPr[], from: number, to: number): Agg {
  const inRange = prs.filter((p) => {
    const t = Date.parse(p.at)
    return Number.isFinite(t) && t >= from && t <= to
  })
  const merged = inRange.filter((p) => p.bucket === 'merged')

  const sum = (rows: GhStatPr[], f: (p: GhStatPr) => number): number =>
    rows.reduce((a, p) => a + f(p), 0)
  const additions = sum(merged, (p) => p.additions)
  const deletions = sum(merged, (p) => p.deletions)

  // Lead time is a median, not a mean: one PR left open over a holiday would drag
  // an average into uselessness.
  const leads = merged
    .map((p) => (Date.parse(p.at) - Date.parse(p.createdAt)) / 3600000)
    .filter((h) => Number.isFinite(h) && h >= 0)
    .sort((a, b) => a - b)
  const medianLead = leads.length ? leads[Math.floor(leads.length / 2)] : null

  // Consecutive calendar days on which something merged.
  const days = [...new Set(merged.map((p) => p.at.slice(0, 10)))].sort()
  let bestStreak = 0
  let run = 0
  let prev: number | null = null
  for (const d of days) {
    const t = Date.parse(`${d}T00:00:00Z`)
    run = prev !== null && t - prev === DAY ? run + 1 : 1
    if (run > bestStreak) bestStreak = run
    prev = t
  }

  // Below ~2 months of span, monthly columns collapse to two or three bars and say
  // nothing — switch to daily buckets so a short range still shows its shape.
  const span = to - from
  const bucketUnit: 'day' | 'month' = span <= 62 * DAY ? 'day' : 'month'
  const counts = new Map<string, number>()
  for (const p of merged) {
    const key = bucketUnit === 'day' ? p.at.slice(0, 10) : p.at.slice(0, 7)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  // Zero-activity buckets are emitted too — a gap in the timeline is information,
  // and omitting them would silently compress the x-axis.
  const buckets: Bucketed[] = []
  if (merged.length) {
    const keys = [...counts.keys()].sort()
    const first = keys[0]
    const last = keys[keys.length - 1]
    if (bucketUnit === 'day') {
      for (
        let t = Date.parse(`${first}T00:00:00Z`);
        t <= Date.parse(`${last}T00:00:00Z`);
        t += DAY
      ) {
        const k = isoDay(t)
        buckets.push({ key: k, label: k.slice(5).replace('-', '/'), count: counts.get(k) ?? 0 })
      }
    } else {
      let [y, m] = first.split('-').map(Number)
      const [ly, lm] = last.split('-').map(Number)
      while (y < ly || (y === ly && m <= lm)) {
        const k = `${y}-${String(m).padStart(2, '0')}`
        buckets.push({
          key: k,
          label: `${MONTH_LABEL[m - 1]} ’${String(y).slice(2)}`,
          count: counts.get(k) ?? 0
        })
        m++
        if (m > 12) {
          m = 1
          y++
        }
      }
    }
  }

  const repoMap = new Map<string, RepoRow>()
  for (const p of merged) {
    const name = p.repo.split('/')[1] || p.repo || '(unknown)'
    const row = repoMap.get(name) ?? { repo: name, count: 0, additions: 0, deletions: 0 }
    row.count++
    row.additions += p.additions
    row.deletions += p.deletions
    repoMap.set(name, row)
  }
  const repos = [...repoMap.values()].sort((a, b) => b.count - a.count)

  const largest = merged.reduce<GhStatPr | null>(
    (best, p) => (!best || p.additions + p.deletions > best.additions + best.deletions ? p : best),
    null
  )
  const busiest = buckets.reduce<Bucketed | null>(
    (best, b) => (!best || b.count > best.count ? b : best),
    null
  )

  return {
    merged: merged.length,
    closed: inRange.filter((p) => p.bucket === 'closed').length,
    open: inRange.filter((p) => p.bucket === 'open').length,
    additions,
    deletions,
    commits: sum(merged, (p) => p.commits),
    files: sum(merged, (p) => p.changedFiles),
    avgSize: merged.length ? Math.round((additions + deletions) / merged.length) : 0,
    medianLead,
    activeDays: days.length,
    bestStreak,
    buckets,
    bucketUnit,
    repos,
    largest,
    busiest
  }
}

const WEEK = 7 * DAY

interface CommitAgg {
  /** Commits on the default branch, in range. */
  commits: number
  additions: number
  deletions: number
  /** Weekly columns, oldest first — a real time series, not derived from PR dates. */
  buckets: Bucketed[]
  busiest: Bucketed | null
  /** Keyed by bare repo name, to join against the PR-derived repo rows. */
  byRepo: Map<string, { commits: number; additions: number; deletions: number }>
  /**
   * The instants these numbers actually cover — the whole weeks that overlapped the
   * requested range, not the range itself. Anything compared against these commits
   * has to use THIS window or the two sides are measuring different spans.
   * `null` when nothing was in range.
   */
  window: { from: number; to: number } | null
  /** Weekly columns, or monthly once a week per column stops fitting. */
  unit: 'week' | 'month'
  /** True when the range clipped the series, so the "snaps to whole weeks" note applies. */
  clipped: boolean
}

// Above this many weekly columns a 460px dock gives each one under a pixel.
const MAX_WEEK_COLUMNS = 90

/**
 * Commit stats for a date range.
 *
 * GitHub's buckets are whole weeks, so a range boundary mid-week has no exact
 * answer. A week is counted when it *overlaps* the range rather than when it starts
 * inside it: dropping a week the range partly covers understates by up to a week's
 * work, which is a worse lie than including a few days either side. All-time is
 * exact either way, and the section labels the approximation for the rest.
 */
function aggregateCommits(rows: GhRepoCommitStats[], from: number, to: number): CommitAgg {
  const counts = new Map<number, number>()
  let commits = 0
  let additions = 0
  let deletions = 0
  let clipped = false
  const byRepo = new Map<string, { commits: number; additions: number; deletions: number }>()
  for (const r of rows) {
    const name = r.repo.split('/')[1] || r.repo
    const row = byRepo.get(name) ?? { commits: 0, additions: 0, deletions: 0 }
    for (const w of r.weeks) {
      const start = (w.w ?? 0) * 1000
      // A malformed week start would land in the totals while poisoning the bucket
      // keys — the chart would silently vanish and the headline would still count it.
      if (!Number.isFinite(start) || start <= 0) continue
      if (start + WEEK <= from || start > to) {
        clipped = true
        continue
      }
      commits += w.c
      additions += w.a
      deletions += w.d
      row.commits += w.c
      row.additions += w.a
      row.deletions += w.d
      counts.set(start, (counts.get(start) ?? 0) + w.c)
    }
    if (row.commits > 0) byRepo.set(name, row)
  }

  // Zero-activity weeks are emitted so a gap in the timeline reads as a gap rather
  // than silently compressing the x-axis. Main drops them before IPC, so they're
  // re-filled here from the min/max of what survived.
  const keys = [...counts.keys()].sort((a, b) => a - b)
  const window = keys.length ? { from: keys[0], to: keys[keys.length - 1] + WEEK } : null

  // Past ~90 columns a 460px dock cannot give each week even one pixel — the 2px
  // gaps alone would want more than the full width — so the series rolls up to
  // months, mirroring the day/month switch the PR chart already makes.
  const unit: 'week' | 'month' =
    keys.length && (keys[keys.length - 1] - keys[0]) / WEEK > MAX_WEEK_COLUMNS ? 'month' : 'week'
  const buckets: Bucketed[] = []
  if (keys.length) {
    if (unit === 'week') {
      for (let t = keys[0]; t <= keys[keys.length - 1]; t += WEEK) {
        const d = new Date(t)
        buckets.push({
          key: String(t),
          // Year included, same as the month labels: this series can span years, and
          // a bare "Jun 15" on both ends of a multi-year axis reads as two months.
          label: `${MONTH_LABEL[d.getUTCMonth()]} ${d.getUTCDate()} ’${String(d.getUTCFullYear()).slice(2)}`,
          count: counts.get(t) ?? 0
        })
      }
    } else {
      // A week is attributed to the month its Sunday falls in — the same whole-week
      // approximation the range filter already makes, not a new one.
      const months = new Map<string, number>()
      for (const t of keys) {
        const d = new Date(t)
        const k = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
        months.set(k, (months.get(k) ?? 0) + (counts.get(t) ?? 0))
      }
      const first = new Date(keys[0])
      const last = new Date(keys[keys.length - 1])
      let y = first.getUTCFullYear()
      let m = first.getUTCMonth() + 1
      while (
        y < last.getUTCFullYear() ||
        (y === last.getUTCFullYear() && m <= last.getUTCMonth() + 1)
      ) {
        const k = `${y}-${String(m).padStart(2, '0')}`
        buckets.push({
          key: k,
          label: `${MONTH_LABEL[m - 1]} ’${String(y).slice(2)}`,
          count: months.get(k) ?? 0
        })
        m++
        if (m > 12) {
          m = 1
          y++
        }
      }
    }
  }
  const busiest = buckets.reduce<Bucketed | null>(
    (best, b) => (!best || b.count > best.count ? b : best),
    null
  )
  return { commits, additions, deletions, buckets, busiest, byRepo, window, unit, clipped }
}

/**
 * The commit-derived line for one repo in the Repos readout. A repo with no entry
 * has no commit stats *yet* — GitHub was still computing them, or the range excludes
 * it — which is not the same as zero commits, so it says so rather than printing a 0
 * that would read as a measurement.
 */
function repoReadout(cagg: CommitAgg, repo: string): string {
  const row = cagg.byRepo.get(repo)
  if (!row) return 'no commit data'
  return `${nf.format(row.commits)} on main · +${compact(row.additions)} / −${compact(row.deletions)}`
}

function StatTile({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="gs-tile">
      <div className="gs-tile-v">{value}</div>
      <div className="gs-tile-l">{label}</div>
      {hint && <div className="gs-tile-h">{hint}</div>}
    </div>
  )
}

export function StatsDockPanel() {
  const [snap, setSnap] = useState<GhStatsSnapshot | null>(null)
  const [range, setRange] = useState<RangeId>('all')
  const [from, setFrom] = useState(() => isoDay(Date.now() - 90 * DAY))
  const [to, setTo] = useState(() => isoDay(Date.now()))
  // Which column/bar the pointer is on. Read out in the section header rather than
  // in a floating tooltip — at 460px a tooltip over an edge column would clip.
  const [hoverBucket, setHoverBucket] = useState<Bucketed | null>(null)
  const [hoverWeek, setHoverWeek] = useState<Bucketed | null>(null)
  const [hoverRepo, setHoverRepo] = useState<RepoRow | null>(null)

  const load = (force = false): void => {
    void window.api.github
      .stats(force)
      .then(setSnap)
      .catch(() => setSnap(null))
  }

  useEffect(() => {
    load()
  }, [])

  // While main is fetching, poll for the finished snapshot. This is an in-memory
  // read in main, not an API call — the GitHub traffic is bounded by the service's
  // own TTL, not by this interval.
  const refreshing = snap?.refreshing ?? false
  useEffect(() => {
    if (!refreshing) return
    const iv = setInterval(() => load(), 2000)
    return () => clearInterval(iv)
  }, [refreshing])

  const [fromMs, toMs] = useMemo((): [number, number] => {
    const now = Date.now()
    switch (range) {
      case 'd30':
        return [now - 30 * DAY, now]
      case 'm12':
        return [now - 365 * DAY, now]
      case 'custom': {
        const f = Date.parse(`${from}T00:00:00Z`)
        const t = Date.parse(`${to}T23:59:59Z`)
        // An inverted or unparseable range would silently render an empty panel;
        // fall back to all-time rather than showing zeros that look like real data.
        if (!Number.isFinite(f) || !Number.isFinite(t) || f > t) return [0, now]
        return [f, t]
      }
      default:
        return [0, now]
    }
  }, [range, from, to])

  const scoped = useMemo(
    () => (snap?.prs ?? []).filter((p) => p.repo.startsWith(`${GH_STATS_OWNER}/`)),
    [snap]
  )

  const agg = useMemo(() => aggregate(scoped, fromMs, toMs), [scoped, fromMs, toMs])
  const cagg = useMemo(
    () => aggregateCommits(snap?.commitStats ?? [], fromMs, toMs),
    [snap, fromMs, toMs]
  )

  const total = agg.merged + agg.closed + agg.open
  const cold = !snap || (snap.fetchedAt === 0 && snap.prs.length === 0)
  const maxBucket = Math.max(1, ...agg.buckets.map((b) => b.count))
  const maxWeek = Math.max(1, ...cagg.buckets.map((b) => b.count))
  const maxRepo = Math.max(1, ...agg.repos.map((r) => r.count))
  const churn = agg.additions + agg.deletions
  // Only read where churn > 0 (the split bar is skipped otherwise), so this can't
  // divide by zero.
  const addPct = (agg.additions / churn) * 100
  const commitChurn = cagg.additions + cagg.deletions
  const cAddPct = (cagg.additions / commitChurn) * 100

  // Squash merge makes a merged PR exactly one commit on main, so the merged-PR
  // count IS the from-PRs share and everything else was pushed straight to main.
  //
  // Both halves are counted over the SAME repos and the SAME instants, which neither
  // comes for free:
  //
  //   repos    a repo GitHub is still computing contributes its PRs but none of its
  //            commits, which would inflate "from PRs" against a total that excludes
  //            them and silently pad "direct" by the difference.
  //   instants `cagg` covers whole weeks that overlap the range, which for a 30-day
  //            range is up to ~13 days wider than the range itself. Counting PRs by
  //            the raw range instead would leave every commit in those two partial
  //            edge weeks unpaired, and "direct to main" would absorb all of them.
  //
  // So the PR side is re-counted over `cagg.window` — the weeks actually measured —
  // rather than reusing `agg.merged`, which is filtered to the raw range.
  const mergedHere = useMemo(() => {
    if (!cagg.window) return 0
    return scoped.filter((p) => {
      if (p.bucket !== 'merged') return false
      if (!cagg.byRepo.has(p.repo.split('/')[1] || p.repo)) return false
      const t = Date.parse(p.at)
      return Number.isFinite(t) && t >= cagg.window!.from && t < cagg.window!.to
    }).length
  }, [scoped, cagg])
  // Clamped because the two sources still differ at the edges — a PR merged into a
  // non-default branch has no commit on main to pair with — and a negative "direct"
  // segment would be nonsense rather than a finding.
  const fromPrs = Math.min(mergedHere, cagg.commits)
  const direct = Math.max(0, cagg.commits - mergedHere)
  const prsPct = cagg.commits > 0 ? (fromPrs / cagg.commits) * 100 : 0
  const squashRatio = agg.merged > 0 ? agg.commits / agg.merged : 0

  return (
    <div className="idock gs">
      <div className="idock-head">
        <Icon name="chart" size={13} />
        <span className="idock-title">Stats</span>
        {snap?.login && <span className="gs-login">@{snap.login}</span>}
        <IconButton
          icon="refresh"
          size="sm"
          variant="ghost"
          title="Refresh from GitHub"
          className={refreshing ? 'gs-spin' : undefined}
          disabled={refreshing}
          onClick={() => load(true)}
        />
      </div>

      <div className="gs-ranges">
        {RANGES.map((r) => (
          <button
            key={r.id}
            type="button"
            className={`idock-chip${range === r.id ? ' on' : ''}`}
            onClick={() => setRange(r.id)}
          >
            {r.label}
          </button>
        ))}
      </div>
      {range === 'custom' && (
        <div className="gs-dates">
          <input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
          <span className="gs-arrow">→</span>
          <input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
        </div>
      )}

      <div className="idock-list gs-body">
        {snap?.error && (
          <div className="gs-err">
            <Icon name="issue" size={12} />
            <span>{snap.error}</span>
          </div>
        )}

        {cold ? (
          <div className="idock-empty">
            {refreshing ? (
              <>
                Fetching your PR history…
                {snap?.progress && (
                  <div className="gs-progress">
                    {/* "steps", not "pages": the counter mixes PR-search pages with
                        one entry per repo swept for commit stats. */}
                    {snap.progress.done} / {Math.max(snap.progress.done, snap.progress.total)} steps
                  </div>
                )}
                <div className="gs-progress">This runs once, then it&rsquo;s cached.</div>
              </>
            ) : (
              'No PR history yet.'
            )}
          </div>
        ) : (
          <>
            {/* Hero — the one number the panel leads with. */}
            <section className="gs-hero">
              <div className="gs-hero-v">{nf.format(agg.merged)}</div>
              <div className="gs-hero-l">pull requests merged</div>
              <div className="gs-hero-sub">
                {total ? Math.round((agg.merged / total) * 100) : 0}% of {nf.format(total)} authored
              </div>
            </section>

            <div className="gs-grid gs-grid-2">
              <StatTile label="Still open" value={nf.format(agg.open)} />
              <StatTile label="Closed unmerged" value={nf.format(agg.closed)} />
            </div>

            {/* Part-to-whole of one measure. Both segments are one hue at two
                lightness steps rather than two hues: the app's palette is themeable
                per ANSI slot, so a fixed second hue can't be validated across
                themes, while a lightness step survives every theme AND every kind
                of colour blindness (ΔE 22 under deuteranopia/protanopia against the
                default theme). A 2px surface gap and a direct label on each segment
                carry the identity regardless. */}
            {cagg.commits > 0 && (
              <section className="gs-sec">
                <h3 className="gs-h">
                  Commits on main
                  <span className="gs-readout">real history, post-squash</span>
                </h3>
                <div className="gs-bignum">{nf.format(cagg.commits)}</div>
                <div
                  className="gs-split"
                  role="img"
                  aria-label={`${nf.format(fromPrs)} commits from merged PRs, ${nf.format(direct)} pushed directly to main`}
                >
                  <div className="gs-split-pr" style={{ width: `${prsPct}%` }} />
                  <div className="gs-split-direct" style={{ width: `${100 - prsPct}%` }} />
                </div>
                <div className="gs-keys">
                  <span className="gs-key">
                    <i className="gs-sw gs-sw-pr" />
                    from PRs <b>{nf.format(fromPrs)}</b>
                  </span>
                  <span className="gs-key">
                    <i className="gs-sw gs-sw-direct" />
                    direct to main <b>{nf.format(direct)}</b>
                  </span>
                </div>
                <div className="gs-note">
                  every PR squash-merges to one commit, so merged PRs and commits from PRs are 1:1 —
                  the rest never went through a PR
                </div>
                {cagg.clipped && (
                  <div className="gs-note">
                    counted over whole weeks — GitHub buckets commits by week, so this range snaps
                    outward to week boundaries
                  </div>
                )}
              </section>
            )}

            {/* Outside the section above, which is itself hidden when there are no
                commits: a range that came back empty *because* GitHub is still
                counting is exactly when this needs saying. */}
            {snap && (snap.commitStatsPending > 0 || snap.commitStatsStale > 0) && (
              <div className="gs-note gs-note-block">
                {snap.commitStatsPending > 0 && (
                  <>
                    commit figures exclude {snap.commitStatsPending} repo
                    {snap.commitStatsPending === 1 ? '' : 's'} GitHub is still counting
                  </>
                )}
                {snap.commitStatsPending > 0 && snap.commitStatsStale > 0 && ' · '}
                {snap.commitStatsStale > 0 && (
                  <>
                    {snap.commitStatsStale} repo{snap.commitStatsStale === 1 ? '' : 's'} showing
                    last-known figures
                  </>
                )}
              </div>
            )}

            {/* Commit-derived lines lead: this is every line on main, which is what
                "lines I've added" means. The PR-derived pair below is the narrower
                measure and is labeled as such. Additions vs deletions is polarity,
                so both bars wear the diff-conventional green/red, directly labeled.

                Hidden entirely when there are no commit stats — a "+0 / −0" here
                would read as a measurement of zero rather than an absence of data,
                which is the exact failure this whole change exists to fix. */}
            {cagg.commits > 0 && (
              <section className="gs-sec">
                <h3 className="gs-h">Lines on main</h3>
                <div className="gs-diffnums">
                  <span className="gs-add">+{nf.format(cagg.additions)}</span>
                  <span className="gs-del">&minus;{nf.format(cagg.deletions)}</span>
                </div>
                {/* A range whose commits changed no lines has no ratio to draw — a
                    50/50 bar of zeros would read as real data. */}
                {commitChurn > 0 && (
                  <div
                    className="gs-split"
                    role="img"
                    aria-label={`${nf.format(cagg.additions)} added, ${nf.format(cagg.deletions)} deleted on main`}
                  >
                    <div className="gs-split-a" style={{ width: `${cAddPct}%` }} />
                    <div className="gs-split-d" style={{ width: `${100 - cAddPct}%` }} />
                  </div>
                )}
                <div className="gs-note">
                  net {cagg.additions - cagg.deletions >= 0 ? '+' : '−'}
                  {nf.format(Math.abs(cagg.additions - cagg.deletions))} lines across every commit
                  on a default branch
                </div>
              </section>
            )}

            <section className="gs-sec">
              <h3 className="gs-h">Lines in merged PRs</h3>
              <div className="gs-diffnums">
                <span className="gs-add">+{nf.format(agg.additions)}</span>
                <span className="gs-del">&minus;{nf.format(agg.deletions)}</span>
              </div>
              {churn > 0 && (
                <div
                  className="gs-split"
                  role="img"
                  aria-label={`${nf.format(agg.additions)} added, ${nf.format(agg.deletions)} deleted in merged PRs`}
                >
                  <div className="gs-split-a" style={{ width: `${addPct}%` }} />
                  <div className="gs-split-d" style={{ width: `${100 - addPct}%` }} />
                </div>
              )}
              <div className="gs-note">
                the narrower measure — only what went through a PR, across {nf.format(agg.files)}{' '}
                file changes
              </div>
            </section>

            <div className="gs-grid gs-grid-2">
              <StatTile
                label="Commits written"
                value={compact(agg.commits)}
                hint={
                  squashRatio > 0
                    ? `pre-squash · ${squashRatio.toFixed(1)} per merged PR`
                    : 'pre-squash'
                }
              />
              <StatTile
                label="Avg PR size"
                value={`${compact(agg.avgSize)}`}
                hint="lines changed"
              />
              <StatTile
                label="Median time to merge"
                value={agg.medianLead === null ? '—' : hours(agg.medianLead)}
              />
              <StatTile label="Reviews given" value={nf.format(snap?.reviewsGiven ?? 0)} />
              <StatTile label="Active days" value={nf.format(agg.activeDays)} hint="with a merge" />
              <StatTile
                label="Best streak"
                value={`${agg.bestStreak}d`}
                hint="consecutive merge days"
              />
            </div>

            {/* Commits on main over time — one series, so no legend; only the peak
                is labeled, with the rest read out on hover. Weekly because that is
                the granularity GitHub buckets these in; a finer axis would be
                invented precision. */}
            {cagg.buckets.length > 1 && (
              <section className="gs-sec">
                <h3 className="gs-h">
                  Commits by {cagg.unit}
                  <span className="gs-readout">
                    {hoverWeek
                      ? `${hoverWeek.label} · ${hoverWeek.count}`
                      : cagg.busiest
                        ? `peak ${cagg.busiest.label} · ${cagg.busiest.count}`
                        : ''}
                  </span>
                </h3>
                <div className="gs-cols" onMouseLeave={() => setHoverWeek(null)}>
                  {cagg.buckets.map((b) => (
                    <div
                      key={b.key}
                      className={`gs-col${b === cagg.busiest ? ' peak' : ''}`}
                      title={`${cagg.unit === 'week' ? 'week of ' : ''}${b.label}: ${b.count}`}
                      onMouseEnter={() => setHoverWeek(b)}
                    >
                      <div
                        className="gs-col-fill"
                        style={{ height: `${(b.count / maxWeek) * 100}%` }}
                      />
                    </div>
                  ))}
                </div>
                <div className="gs-axis">
                  <span>{cagg.buckets[0].label}</span>
                  <span>{cagg.buckets[cagg.buckets.length - 1].label}</span>
                </div>
              </section>
            )}

            {/* Merged over time — one series, so no legend; only the peak is
                labeled, with the rest read out on hover. */}
            {agg.buckets.length > 1 && (
              <section className="gs-sec">
                <h3 className="gs-h">
                  Merged by {agg.bucketUnit}
                  <span className="gs-readout">
                    {hoverBucket
                      ? `${hoverBucket.label} · ${hoverBucket.count}`
                      : agg.busiest
                        ? `peak ${agg.busiest.label} · ${agg.busiest.count}`
                        : ''}
                  </span>
                </h3>
                <div className="gs-cols" onMouseLeave={() => setHoverBucket(null)}>
                  {agg.buckets.map((b) => (
                    <div
                      key={b.key}
                      className={`gs-col${b === agg.busiest ? ' peak' : ''}`}
                      title={`${b.label}: ${b.count}`}
                      onMouseEnter={() => setHoverBucket(b)}
                    >
                      <div
                        className="gs-col-fill"
                        style={{ height: `${(b.count / maxBucket) * 100}%` }}
                      />
                    </div>
                  ))}
                </div>
                <div className="gs-axis">
                  <span>{agg.buckets[0].label}</span>
                  <span>{agg.buckets[agg.buckets.length - 1].label}</span>
                </div>
              </section>
            )}

            {/* Repos — nominal categories, so every bar wears the same hue and the
                length does the comparing. Values are labeled at each tip. */}
            {agg.repos.length > 0 && (
              <section className="gs-sec">
                <h3 className="gs-h">
                  Repos
                  {/* Reads out the commit-derived numbers, not the PR ones: the bar
                      length already encodes merged PRs, so the readout is where the
                      wider truth for that repo belongs. */}
                  <span className="gs-readout">
                    {hoverRepo ? repoReadout(cagg, hoverRepo.repo) : `${agg.repos.length} touched`}
                  </span>
                </h3>
                <div className="gs-bars" onMouseLeave={() => setHoverRepo(null)}>
                  {agg.repos.slice(0, 8).map((r) => (
                    <div
                      key={r.repo}
                      className="gs-bar-row"
                      onMouseEnter={() => setHoverRepo(r)}
                      title={`${r.repo}: ${r.count} merged`}
                    >
                      <span className="gs-bar-name">{r.repo}</span>
                      <span className="gs-bar-track">
                        <span
                          className="gs-bar-fill"
                          style={{ width: `${(r.count / maxRepo) * 100}%` }}
                        />
                      </span>
                      <span className="gs-bar-v">{r.count}</span>
                    </div>
                  ))}
                </div>
                {agg.repos.length > 8 && (
                  <div className="gs-note">
                    + {agg.repos.length - 8} more repos ·{' '}
                    {nf.format(agg.repos.slice(8).reduce((a, r) => a + r.count, 0))} PRs
                  </div>
                )}
              </section>
            )}

            {agg.largest && (
              <section className="gs-sec">
                <h3 className="gs-h">Biggest PR</h3>
                <button
                  type="button"
                  className="gs-big"
                  onClick={() => void window.api.system.openExternal(agg.largest!.url)}
                >
                  <span className="gs-big-t">{agg.largest.title}</span>
                  <span className="gs-big-m">
                    <span className="gs-bar-name">{agg.largest.repo.split('/')[1]}</span>
                    <span className="gs-add">+{compact(agg.largest.additions)}</span>
                    <span className="gs-del">&minus;{compact(agg.largest.deletions)}</span>
                    <Icon name="external" size={11} />
                  </span>
                </button>
              </section>
            )}

            <div className="gs-foot">
              {snap && snap.fetchedAt > 0 ? `Updated ${ago(snap.fetchedAt)}` : 'Never fetched'}
              {refreshing && ' · refreshing…'}
            </div>
          </>
        )}
      </div>
    </div>
  )
}

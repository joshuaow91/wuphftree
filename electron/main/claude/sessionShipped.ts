import { createReadStream, existsSync, readdirSync, statSync } from 'fs'
import { join } from 'path'
import type { SessionPrLink, SessionRef, SessionShipped } from '@shared/types'
import { sessionLinks } from '../session/SessionLinksStore'
import { sessionBindings } from '../session/SessionBindingStore'
import { enrichLinks } from '../github/GitHubService'
import { gitDockStatus } from '../git/GitDockService'
import { CLAUDE_PROJECTS_DIR } from './sessionFile'

// What a session shipped, and whether it landed.
//
// Kept separate from getSessionLinks (sessionTasks.ts) on purpose. That one answers a
// different question — everything a session REFERENCED, including PRs it merely read —
// and its extras (anchoring a primary ref from the first user message, windowing to the
// segment after the last /clear) genuinely need the whole file, so it can't be made
// incremental. This scan wants only authoritative `pr-link` entries, which are
// order-independent and line-local, so it can resume from a byte offset.
//
// Authorship matters: across the eight largest transcripts here, seven were 100%
// pr-link with zero URL mentions, and the one exception was the session whose SUBJECT
// was other people's PRs — 15 opened vs 16 merely mentioned. Counting mentions would
// have claimed 16 PRs this machine never wrote.

/** Every transcript a session writes to: its own, plus one per subagent. A `/ship` run
 *  inside a subagent records its pr-link there and nowhere else. */
function transcriptFiles(sessionId: string): string[] {
  try {
    for (const slug of readdirSync(CLAUDE_PROJECTS_DIR)) {
      const main = join(CLAUDE_PROJECTS_DIR, slug, `${sessionId}.jsonl`)
      if (!existsSync(main)) continue
      const out = [main]
      try {
        const subs = join(CLAUDE_PROJECTS_DIR, slug, sessionId, 'subagents')
        for (const f of readdirSync(subs)) if (f.endsWith('.jsonl')) out.push(join(subs, f))
      } catch {
        /* no subagents for this session */
      }
      return out
    }
  } catch {
    /* ~/.claude/projects unreadable */
  }
  return []
}

function prLinkOf(line: string): SessionPrLink | null {
  // Cheap reject first: this runs over every line of every transcript.
  if (!line.includes('"pr-link"')) return null
  try {
    const o = JSON.parse(line) as {
      type?: string
      prNumber?: number
      prUrl?: string
      prRepository?: string
    }
    if (o.type !== 'pr-link' || !o.prUrl || !o.prRepository || !o.prNumber) return null
    return { repo: o.prRepository, number: o.prNumber, url: o.prUrl }
  } catch {
    return null
  }
}

/** Scan `path` from byte `from`, handing each COMPLETE line to `onLine`. Returns the
 *  offset to resume at. */
async function scanFrom(
  path: string,
  from: number,
  onLine: (line: string) => void
): Promise<number> {
  let size: number
  try {
    size = statSync(path).size
  } catch {
    return from
  }
  // Smaller than where we stopped means the file was rewritten, not appended to
  // (compaction, a manual edit) — the offset is meaningless, so start over.
  const start = size < from ? 0 : from
  if (size === start) return start

  let read = 0
  // Split on the 0x0A byte rather than decoding first: a newline byte can never appear
  // inside a UTF-8 multi-byte sequence, so this is safe AND keeps the byte accounting
  // exact, which a StringDecoder would not (its held partial bytes are invisible).
  let pending: Buffer = Buffer.alloc(0)
  await new Promise<void>((resolve, reject) => {
    const s = createReadStream(path, { start })
    s.on('data', (raw: string | Buffer) => {
      const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw)
      read += chunk.length
      pending = pending.length ? Buffer.concat([pending, chunk]) : Buffer.from(chunk)
      const nl = pending.lastIndexOf(0x0a)
      if (nl < 0) return
      for (const line of pending.subarray(0, nl).toString('utf8').split('\n'))
        if (line) onLine(line)
      pending = Buffer.from(pending.subarray(nl + 1))
    })
    s.on('end', () => resolve())
    s.on('error', reject)
  })
  // Stop short of a trailing partial line: a live session is mid-append, and the next
  // scan has to see that line whole.
  return start + read - pending.length
}

/** The PRs a session opened, scanning only what's new since last time. */
export async function refreshSessionPrs(sessionId: string): Promise<SessionPrLink[]> {
  const files = transcriptFiles(sessionId)
  const prev = sessionLinks.get(sessionId)
  if (!files.length) return prev?.prs ?? []

  const byUrl = new Map((prev?.prs ?? []).map((p) => [p.url, p]))
  const offsets: Record<string, number> = {}
  let changed = false

  for (const file of files) {
    const from = prev?.offsets?.[file] ?? 0
    let to = from
    try {
      to = await scanFrom(file, from, (line) => {
        const pr = prLinkOf(line)
        if (pr && !byUrl.has(pr.url)) {
          byUrl.set(pr.url, pr)
          changed = true
        }
      })
    } catch {
      // An unreadable file shouldn't lose the offsets of the readable ones.
      to = from
    }
    offsets[file] = to
    if (to !== from) changed = true
  }
  // Files absent from `offsets` were dropped (a subagent transcript deleted); rebuilding
  // the map rather than merging is what prunes them.
  if (changed || Object.keys(prev?.offsets ?? {}).length !== files.length)
    sessionLinks.set({ sessionId, prs: [...byUrl.values()], offsets })

  return [...byUrl.values()]
}

/** A session's shipped PRs, split by what GitHub says became of them.
 *
 *  State comes from GitHub, never from git. Squash-merging means a merged branch is
 *  never an ancestor of main, so git reports every one of these branches as unmerged
 *  forever — the PR's own state is the only honest answer, and it's identical across
 *  merge strategies. */
export async function getSessionShipped(sessionId: string): Promise<SessionShipped> {
  const prs = await refreshSessionPrs(sessionId)

  // Newer Claude/App sessions do not always emit Claude Code's top-level `pr-link`
  // transcript record. The bound worktree is still authoritative: the Git pane uses
  // the same current-branch lookup, and `gh pr view` cannot return a PR from some
  // other branch. This keeps sidebar classification and cleanup aligned with Git.
  if (!prs.length) {
    const binding = sessionBindings.get(sessionId)
    const refs: SessionRef[] = []
    await Promise.all(
      Object.values(binding?.worktrees ?? {}).map(async (worktree) => {
        const status = await gitDockStatus(worktree)
        if (!status.pr) return
        const match = status.pr.url.match(/github\.com\/([^/]+\/[^/]+)\/pull\/\d+/)
        if (!match) return
        refs.push({
          kind: 'pr',
          repo: match[1],
          number: status.pr.number,
          url: status.pr.url,
          state: status.pr.state,
          isDraft: status.pr.isDraft
        })
      })
    )
    const merged = refs.filter((ref) => ref.state === 'MERGED')
    const closed = refs.filter((ref) => ref.state === 'CLOSED')
    const open = refs.filter((ref) => ref.state !== 'MERGED' && ref.state !== 'CLOSED')
    return { merged, closed, open }
  }

  const refs: SessionRef[] = prs.map((p) => ({
    kind: 'pr',
    repo: p.repo,
    number: p.number,
    url: p.url
  }))
  let enriched: SessionRef[]
  try {
    enriched = await enrichLinks(refs)
  } catch {
    // gh down or unauthenticated: report them as open rather than inventing a state.
    // "Shipped" requires a known MERGED, so an unknown state can never qualify a
    // session for cleanup — failing closed is the safe direction here.
    return { merged: [], closed: [], open: refs }
  }

  const merged: SessionRef[] = []
  const closed: SessionRef[] = []
  const open: SessionRef[] = []
  for (const r of enriched) {
    if (r.state === 'MERGED') merged.push(r)
    else if (r.state === 'CLOSED') closed.push(r)
    else open.push(r)
  }
  merged.sort((a, b) => b.number - a.number)
  closed.sort((a, b) => b.number - a.number)
  open.sort((a, b) => b.number - a.number)
  return { merged, closed, open }
}

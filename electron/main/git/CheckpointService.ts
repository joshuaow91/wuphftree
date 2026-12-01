import { git as gitStrict, gitOut, repoRoot, reposUnder, run } from './exec'
import { mkdtemp, rm, writeFile, rename } from 'fs/promises'
import { readFileSync, writeFileSync, renameSync } from 'fs'
import { tmpdir } from 'os'
import { join, relative } from 'path'
import { app } from 'electron'
import type { TurnDiffFile, TurnDiffSummary } from '@shared/types'
import { applyCheckedReversePatches, type TurnPatch } from './revertTurn'
import {
  decodePersistedSession,
  type PersistedSession,
  type PersistedTurn
} from './checkpointPersistence'

// Per-turn git checkpoints — the "what did THIS turn change" source of truth, so
// the chat's changed-files card doesn't drift as later turns edit the same file
// and survives commits (mirrors t3code's GitVcsDriver checkpoints, adapted to
// WUPHFtree's multi-repo sessions). Each turn snapshots every git repo under the
// session cwd via a scratch-index `git write-tree` wrapped in a parentless
// commit under a hidden ref (refs/wuphftree/checkpoints/…), never touching the user's
// index/HEAD. A turn's diff is `git diff <base> <head>` between its snapshots,
// recomputed on demand.

const AUTHOR_ENV = {
  GIT_AUTHOR_NAME: 'WUPHFtree',
  GIT_AUTHOR_EMAIL: 'wuphftree@local',
  GIT_COMMITTER_NAME: 'WUPHFtree',
  GIT_COMMITTER_EMAIL: 'wuphftree@local',
  // Deterministic dates so identical trees can't diverge by timestamp.
  GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z',
  GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z'
}

// Checkpoint git runs against a scratch index (GIT_INDEX_FILE) and/or a fixed WUPHFtree
// author, and needs stdout even on non-zero exit (`git diff --no-index` exits 1 with
// real output). warnOnError logs a truly failed command so a dropped diff isn't silent.
async function git(
  cwd: string,
  args: string[],
  opts?: { indexFile?: string; author?: boolean }
): Promise<string> {
  const env = {
    ...(opts?.indexFile ? { GIT_INDEX_FILE: opts.indexFile } : {}),
    ...(opts?.author ? AUTHOR_ENV : {})
  }
  return gitOut(cwd, args, { env, maxBuffer: 128 * 1024 * 1024, warnOnError: 'checkpoint' })
}

// Snapshot a repo's whole worktree (incl. untracked) as a parentless commit,
// without mutating the user's index/HEAD. Reuses the previous commit when the
// tree is unchanged (no duplicate commit). Returns the commit oid ('' on failure).
async function snapshotRepo(repo: string, ref: string, reuseFrom?: string): Promise<string> {
  const tmp = await mkdtemp(join(tmpdir(), 'wuphftree-idx-'))
  const indexFile = join(tmp, 'index')
  try {
    const head = (await git(repo, ['rev-parse', '--verify', '-q', 'HEAD'])).trim()
    if (head) await git(repo, ['read-tree', 'HEAD'], { indexFile })
    await git(repo, ['add', '-A', '--', '.'], { indexFile })
    const tree = (await git(repo, ['write-tree'], { indexFile })).trim()
    if (!tree) return reuseFrom ?? ''
    if (reuseFrom) {
      const prevTree = (await git(repo, ['rev-parse', '-q', `${reuseFrom}^{tree}`])).trim()
      if (prevTree === tree) {
        await git(repo, ['update-ref', ref, reuseFrom])
        return reuseFrom
      }
    }
    const commit = (
      await git(repo, ['commit-tree', tree, '-m', `wuphftree checkpoint ${ref}`], {
        author: true
      })
    ).trim()
    if (!commit) return reuseFrom ?? ''
    await git(repo, ['update-ref', ref, commit])
    return commit
  } finally {
    await rm(tmp, { recursive: true, force: true })
  }
}

// Parse `git diff --numstat` + `--name-status` between two commits into files,
// scoped to `paths` (relative to the repo) as pathspecs. The scoping is what keeps
// a turn's card to only the files THIS turn touched — a whole-repo diff would also
// pick up concurrent edits by other sessions, background agents, or the human that
// happened to land in the same repo between the base and head snapshots.
async function diffFiles(
  repo: string,
  base: string,
  head: string,
  paths: string[]
): Promise<TurnDiffFile[]> {
  if (paths.length === 0) return []
  const pathspec = ['--', ...paths]
  const files = new Map<string, TurnDiffFile>()
  for (const line of (await git(repo, ['diff', '--numstat', base, head, ...pathspec])).split(
    '\n'
  )) {
    if (!line.trim()) continue
    const parts = line.split('\t')
    const a = parts[0]
    const d = parts[1]
    const p = parts.slice(2).join('\t')
    if (!p) continue
    files.set(p, {
      repo,
      path: join(repo, p),
      status: 'M',
      additions: a === '-' ? 0 : Number(a),
      deletions: d === '-' ? 0 : Number(d),
      binary: a === '-'
    })
  }
  for (const line of (await git(repo, ['diff', '--name-status', base, head, ...pathspec])).split(
    '\n'
  )) {
    if (!line.trim()) continue
    const parts = line.split('\t')
    const code = parts[0][0]
    const p = parts[parts.length - 1]
    const f = files.get(p) ?? {
      repo,
      path: join(repo, p),
      status: 'M',
      additions: 0,
      deletions: 0,
      binary: false
    }
    f.status = code
    files.set(p, f)
  }
  return [...files.values()]
}

type RepoSnapshot = Map<string, string> // repoRoot -> commit oid

interface TurnRecord {
  base: RepoSnapshot
  head: RepoSnapshot
  files: TurnDiffFile[]
}

// sessionKey -> turnId -> record. The git refs keep the snapshot commits alive
// across restarts; this index (which turnId maps to which base/head commits + the
// file summary) is persisted to disk (see loadStore/persistStore) so a "View diff"
// on an older turn still resolves after the app is relaunched.
const store = new Map<string, Map<string, TurnRecord>>()
// sessionKey -> repo -> the previous turn's head commit, reused as the next turn's
// base so only the first turn pays the full baseline-snapshot cost.
const lastHead = new Map<string, RepoSnapshot>()

function turnMap(key: string): Map<string, TurnRecord> {
  let m = store.get(key)
  if (!m) {
    m = new Map()
    store.set(key, m)
  }
  return m
}

function headMap(key: string): RepoSnapshot {
  let m = lastHead.get(key)
  if (!m) {
    m = new Map()
    lastHead.set(key, m)
  }
  return m
}

function sanitize(key: string): string {
  return key.replace(/[^A-Za-z0-9_.-]/g, '_')
}

function refFor(key: string, turnId: string, phase: 'base' | 'head'): string {
  return `refs/wuphftree/checkpoints/${sanitize(key)}/${sanitize(turnId)}/${phase}`
}

// --- Persistence ---------------------------------------------------------------
// Only the lightweight index is serialized (commit oids + the file summary); the
// snapshot trees themselves live in the repos' refs/wuphftree/checkpoints/* refs.
const PERSIST_PATH = join(app.getPath('userData'), 'checkpoints.json')

function loadStore(): void {
  try {
    const data = JSON.parse(readFileSync(PERSIST_PATH, 'utf8')) as Record<string, unknown>
    for (const [key, value] of Object.entries(data)) {
      const session = decodePersistedSession(value)
      const m = turnMap(key)
      for (const [turnId, t] of Object.entries(session.turns)) {
        const rec: TurnRecord = { base: new Map(t.base), head: new Map(t.head), files: t.files }
        m.set(turnId, rec)
      }
      // Seed the running head so a resumed session reuses baselines instead of
      // re-snapshotting every repo from scratch on its next turn.
      if (session.currentHead.length) lastHead.set(key, new Map(session.currentHead))
    }
  } catch {
    /* no persisted checkpoints yet (first run) or unreadable — start empty */
  }
}

// Cap persisted sessions: the map is now durable, so without a bound it would
// accumulate a key for every session ever seen. `store` is insertion-ordered, so
// the most recently-created sessions win. (Per-session turns are capped separately
// by pruneTurns.)
const MAX_SESSIONS_PERSISTED = 300

function serialize(): string {
  const data: Record<string, PersistedSession> = {}
  const entries = [...store]
  const kept =
    entries.length > MAX_SESSIONS_PERSISTED ? entries.slice(-MAX_SESSIONS_PERSISTED) : entries
  for (const [key, turns] of kept) {
    const t: Record<string, PersistedTurn> = {}
    for (const [turnId, rec] of turns)
      t[turnId] = { base: [...rec.base], head: [...rec.head], files: rec.files }
    data[key] = { turns: t, currentHead: [...(lastHead.get(key) ?? [])] }
  }
  return JSON.stringify(data)
}

// Write atomically (temp + rename) so a crash mid-write can't truncate the file and
// make loadStore() silently discard ALL history on the next run.
async function writeStore(): Promise<void> {
  const tmp = `${PERSIST_PATH}.tmp`
  try {
    await writeFile(tmp, serialize())
    await rename(tmp, PERSIST_PATH)
  } catch (e) {
    console.warn(`[checkpoint] persist failed: ${(e as Error).message}`)
  }
}

let saveTimer: ReturnType<typeof setTimeout> | null = null
function scheduleSave(): void {
  if (saveTimer) return
  saveTimer = setTimeout(() => {
    saveTimer = null
    void writeStore()
  }, 500)
}

// Synchronous flush for app quit: without this, a turn finished within 500ms of
// quitting (the common case) would never be written, so its diff would be gone on
// relaunch — the exact durability bug this file exists to prevent.
function flushStore(): void {
  if (!saveTimer) return
  clearTimeout(saveTimer)
  saveTimer = null
  const tmp = `${PERSIST_PATH}.tmp`
  try {
    writeFileSync(tmp, serialize())
    renameSync(tmp, PERSIST_PATH)
  } catch (e) {
    console.warn(`[checkpoint] flush failed: ${(e as Error).message}`)
  }
}

loadStore()

// Group a turn's touched absolute file paths by their git repo root, as
// repo-relative pathspecs. This is the scope of the turn's diff: only these exact
// files can appear on the card, so concurrent edits to the same repos by other
// sessions/agents/the human are excluded. An empty input yields an empty map —
// a no-edit turn (pure shell) shows nothing rather than the repo's churn.
async function touchedByRepo(touched: string[]): Promise<Map<string, string[]>> {
  const groups = new Map<string, Set<string>>()
  await Promise.all(
    touched.map(async (f) => {
      const dir = f.slice(0, f.lastIndexOf('/')) || f
      const repo = await repoRoot(dir)
      if (!repo) return
      const rel = relative(repo, f)
      // Between the git call and here there is no await, so this get/add is atomic
      // relative to the other paths — no lost update.
      const s = groups.get(repo)
      if (s) s.add(rel)
      else groups.set(repo, new Set([rel]))
    })
  )
  const out = new Map<string, string[]>()
  for (const [repo, s] of groups) out.set(repo, [...s])
  return out
}

// Cap retained turns per session so the in-memory maps and the hidden refs (which
// pin the snapshot commits alive) don't grow unbounded over a long session.
const MAX_TURNS_KEPT = 30
async function pruneTurns(key: string): Promise<void> {
  const m = turnMap(key)
  if (m.size <= MAX_TURNS_KEPT) return
  const drop = [...m.keys()].slice(0, m.size - MAX_TURNS_KEPT)
  for (const turnId of drop) {
    const rec = m.get(turnId)
    m.delete(turnId)
    if (!rec) continue
    const repos = new Set([...rec.base.keys(), ...rec.head.keys()])
    await Promise.all(
      [...repos].map(async (repo) => {
        await git(repo, ['update-ref', '-d', refFor(key, turnId, 'base')])
        await git(repo, ['update-ref', '-d', refFor(key, turnId, 'head')])
      })
    )
  }
}

export const checkpointService = {
  // Establish this turn's base = the previous turn's head, snapshotting only repos
  // not yet tracked for this session (so after turn 1 this is nearly free). Runs
  // before the agent edits, so a between-turns hand edit is attributed correctly.
  async captureBaseline(key: string, cwd: string, turnId: string): Promise<void> {
    const hm = headMap(key)
    const repos = await reposUnder(cwd)
    await Promise.all(
      repos.map(async (repo) => {
        if (hm.has(repo)) return
        const commit = await snapshotRepo(repo, refFor(key, turnId, 'base'))
        if (commit) hm.set(repo, commit)
      })
    )
    turnMap(key).set(turnId, { base: new Map(hm), head: new Map(), files: [] })
    scheduleSave()
  },

  // Snapshot the post-turn state and diff base→head — but scoped to only the files
  // the turn's tools actually touched (`touchedFiles`), grouped by repo. Diffing a
  // whole repo would attribute EVERY change that landed between the base and head
  // snapshots to this turn, including concurrent edits by other sessions, background
  // agents, or the human under the shared multi-repo cwd — the card's original bug.
  // Only repos containing a touched file are snapshotted/advanced; a no-edit turn
  // touches nothing and yields an empty summary.
  async captureTurn(
    key: string,
    _cwd: string,
    turnId: string,
    touchedFiles: string[] = []
  ): Promise<TurnDiffSummary> {
    const hm = headMap(key)
    const rec = turnMap(key).get(turnId) ?? { base: new Map(hm), head: new Map(), files: [] }
    const groups = await touchedByRepo(touchedFiles)
    const head: RepoSnapshot = new Map()
    await Promise.all(
      [...groups.keys()].map(async (repo) => {
        const base = rec.base.get(repo) ?? hm.get(repo)
        const commit = await snapshotRepo(repo, refFor(key, turnId, 'head'), base)
        if (commit) head.set(repo, commit)
      })
    )
    const files: TurnDiffFile[] = []
    for (const [repo, headCommit] of head) {
      hm.set(repo, headCommit)
      const baseCommit = rec.base.get(repo)
      if (!baseCommit || baseCommit === headCommit) continue
      files.push(...(await diffFiles(repo, baseCommit, headCommit, groups.get(repo) ?? [])))
    }
    files.sort((a, b) => a.path.localeCompare(b.path))
    rec.head = head
    rec.files = files
    turnMap(key).set(turnId, rec)
    await pruneTurns(key)
    scheduleSave()
    return { turnId, files }
  },

  // On-demand patch for one file in a turn — `git diff <base> <head> -- <file>`.
  // The repo is resolved from the turn's stored snapshot keys (not a live git
  // call), so it works even for a file the turn deleted.
  async turnFileDiff(
    key: string,
    turnId: string,
    absFile: string,
    fullFiles?: boolean
  ): Promise<string> {
    const rec = turnMap(key).get(turnId)
    if (!rec) return ''
    const repo = [...rec.base.keys()].find((r) => absFile === r || absFile.startsWith(`${r}/`))
    if (!repo) return ''
    const base = rec.base.get(repo)
    const head = rec.head.get(repo)
    if (!base || !head) return ''
    const rel = relative(repo, absFile)
    return git(repo, [
      'diff',
      '--no-color',
      ...(fullFiles ? ['--unified=999999'] : []),
      base,
      head,
      '--',
      rel
    ])
  },

  // Undo exactly the files captured for one turn. Every repo is checked first, so
  // a later human/agent edit produces a clear conflict instead of a partial revert.
  async revertTurn(key: string, turnId: string): Promise<{ ok: boolean; error?: string }> {
    const rec = turnMap(key).get(turnId)
    if (!rec) return { ok: false, error: 'This turn checkpoint is no longer available.' }
    const patches: TurnPatch[] = []
    const temp = await mkdtemp(join(tmpdir(), 'wuphftree-revert-'))
    try {
      for (const [repo, head] of rec.head) {
        const base = rec.base.get(repo)
        const files = rec.files
          .filter((file) => file.repo === repo)
          .map((file) => relative(repo, file.path))
        if (!base || files.length === 0) continue
        const patch = await gitStrict(repo, ['diff', '--binary', base, head, '--', ...files], {
          maxBuffer: 128 * 1024 * 1024
        })
        if (!patch) return { ok: false, error: `The saved changes for ${repo} are unavailable.` }
        const patchPath = join(temp, `${patches.length}.patch`)
        await writeFile(patchPath, patch)
        patches.push({ repo, path: patchPath })
      }
      if (patches.length === 0)
        return { ok: false, error: 'This turn has no saved changes to undo.' }
      const result = await applyCheckedReversePatches(patches, (repo, args) =>
        run('git', repo, args)
      )
      if (!result.ok) return result
      const hm = headMap(key)
      for (const { repo } of patches) {
        const snapshot = await snapshotRepo(
          repo,
          `refs/wuphftree/checkpoints/${sanitize(key)}/${sanitize(turnId)}/undo`,
          hm.get(repo)
        )
        if (snapshot) hm.set(repo, snapshot)
        else hm.delete(repo)
      }
      scheduleSave()
      return { ok: true }
    } finally {
      await rm(temp, { recursive: true, force: true })
    }
  },

  // Every git repo this session has edited across its turns (from the persisted
  // checkpoint index) — the reliable repo-resolution signal for the Git drawer on an
  // umbrella-cwd session with no linked PR, even after an app relaunch.
  sessionRepos(key: string): string[] {
    const repos = new Set<string>()
    for (const rec of turnMap(key).values()) for (const f of rec.files) repos.add(f.repo)
    return [...repos]
  },

  // The stored file summary for a turn (drives the Diff view's file list). A record
  // absent from the index means its checkpoint is gone (pre-durability capture, or
  // pruned) — flag it so the view distinguishes that from a genuine no-op turn.
  turnChanges(key: string, turnId: string): TurnDiffSummary {
    const rec = turnMap(key).get(turnId)
    if (!rec) return { turnId, files: [], missing: true }
    return { turnId, files: rec.files }
  },

  latestTurnChanges(key: string): TurnDiffSummary | null {
    const turns = [...turnMap(key).entries()]
    const latest = turns.at(-1)
    if (!latest) return null
    const [turnId, rec] = latest
    return { turnId, files: rec.files }
  },

  // Force any pending debounced save to disk synchronously — call on app quit so a
  // just-captured turn isn't lost inside the 500ms debounce window.
  flush(): void {
    flushStore()
  }
}

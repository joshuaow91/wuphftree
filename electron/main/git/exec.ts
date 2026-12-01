import { execFile, type ExecFileException } from 'child_process'
import { readdir } from 'fs/promises'
import { existsSync } from 'fs'
import { join } from 'path'
import { promisify } from 'util'

// One home for git/gh subprocess execution. Before this, eight services each
// re-implemented `promisify(execFile)` + a `git(cwd,args)`/`tryGit` wrapper with
// subtly different error handling (throw vs null vs stdout-on-error vs {ok,out}) —
// a real bug surface. These four helpers cover every prior variant.

const pexec = promisify(execFile)

// Generous default output cap; callers with large payloads (full-file diffs,
// checkpoint blobs) pass a bigger maxBuffer. Raising a cap only avoids truncation,
// so consolidating the old 1–128 MB spread onto this default never regresses.
const DEFAULT_MAX_BUFFER = 16 * 1024 * 1024

export interface ExecOpts {
  /** Extra env merged over process.env (commit author, GIT_INDEX_FILE, JAVA_HOME…). */
  env?: NodeJS.ProcessEnv
  /** Max captured stdout bytes; raise for large diffs. */
  maxBuffer?: number
  /** gitOut only: log a warning if the command errors with NO stdout (a dropped result). */
  warnOnError?: string
}

function execOpts(
  cwd: string,
  o?: ExecOpts
): { cwd: string; maxBuffer: number; env?: NodeJS.ProcessEnv } {
  return {
    cwd,
    maxBuffer: o?.maxBuffer ?? DEFAULT_MAX_BUFFER,
    ...(o?.env ? { env: { ...process.env, ...o.env } } : {})
  }
}

// ---- per-index serialization -------------------------------------------------
//
// Nothing serialized git before this, and the app races itself: the sidebar polls every
// 30s running `git status --porcelain` per repo (which WRITES .git/index.lock), while a
// pull needs that same lock for `git stash push`. The stash lost, repeatedly, with
// "error: could not write index".
//
// Commands that touch the index queue per INDEX rather than per directory: a linked
// worktree has its own index under .git/worktrees/<name>/, so worktrees of one repo must
// not block each other, while two different cwds inside one worktree must. That is what
// `--absolute-git-dir` returns, so it is the key. Resolution costs one extra git call
// per unique cwd, cached for the process lifetime.
//
// Read-only plumbing (rev-parse, log, for-each-ref, show…) is deliberately NOT queued —
// it never takes the lock, and making it wait behind a slow fetch would make the UI
// laggy for nothing.

const INDEX_WRITERS = new Set([
  'status',
  'stash',
  'add',
  'commit',
  'checkout',
  'switch',
  'merge',
  'pull',
  'rebase',
  'reset',
  'restore',
  'rm',
  'mv',
  'apply',
  'am',
  'cherry-pick',
  'revert',
  'clean',
  'worktree',
  'diff'
])

const gitDirCache = new Map<string, string>()
const queues = new Map<string, Promise<unknown>>()

async function indexKey(cwd: string): Promise<string> {
  const hit = gitDirCache.get(cwd)
  if (hit) return hit
  try {
    const { stdout } = await pexec('git', ['rev-parse', '--absolute-git-dir'], { cwd })
    const dir = stdout.trim() || cwd
    gitDirCache.set(cwd, dir)
    return dir
  } catch {
    // Not a repo (or git unavailable): key on the path so behaviour is unchanged.
    gitDirCache.set(cwd, cwd)
    return cwd
  }
}

/** Serialize `fn` against every other index-writing git command on the same index. */
async function withIndexLock<T>(cwd: string, args: string[], fn: () => Promise<T>): Promise<T> {
  const sub = args.find((a) => !a.startsWith('-'))
  if (!sub || !INDEX_WRITERS.has(sub)) return fn()
  const key = await indexKey(cwd)
  const prev = queues.get(key) ?? Promise.resolve()
  // The chain must not break on a rejection, or one failure strands the queue.
  const mine = prev.then(fn, fn)
  queues.set(
    key,
    mine.then(
      () => undefined,
      () => undefined
    )
  )
  // The map is keyed by git dir, so it is bounded by how many repos exist — no eviction
  // needed, and evicting would risk dropping a tail another call is already chained to.
  return mine
}

const stdoutOf = (e: unknown): string => (e as ExecFileException & { stdout?: string }).stdout ?? ''

/** Run git in `cwd`, THROWING on non-zero exit. Returns trimmed stdout. */
export async function git(cwd: string, args: string[], o?: ExecOpts): Promise<string> {
  return withIndexLock(cwd, args, async () => {
    const { stdout } = await pexec('git', args, execOpts(cwd, o))
    return stdout.trim()
  })
}

/** Like `git` but returns null on any failure (missing repo, non-zero exit). */
export async function tryGit(cwd: string, args: string[], o?: ExecOpts): Promise<string | null> {
  try {
    return await git(cwd, args, o)
  } catch {
    return null
  }
}

/** Run git returning stdout EVEN on non-zero exit — some git commands (diff with
 *  changes, `diff --no-index`) signal via exit code but still produce the output we
 *  want. Untrimmed; '' when nothing ran. Pass `warnOnError` to log a dropped result. */
export async function gitOut(cwd: string, args: string[], o?: ExecOpts): Promise<string> {
  return withIndexLock(cwd, args, async () => {
    try {
      const { stdout } = await pexec('git', args, execOpts(cwd, o))
      return stdout
    } catch (e) {
      const out = stdoutOf(e)
      if (!out && o?.warnOnError)
        console.warn(`[${o.warnOnError}] git ${args[0]} failed in ${cwd}: ${(e as Error).message}`)
      return out
    }
  })
}

/** Run an arbitrary binary (git|gh) in `cwd`, never throwing. On success `out` is
 *  trimmed stdout; on failure it's stderr/stdout/message (stderr first — that's where
 *  git and gh write their errors). */
export async function run(
  bin: string,
  cwd: string,
  args: string[],
  o?: ExecOpts
): Promise<{ ok: boolean; out: string }> {
  // `run` is used for gh AND for git — GitDockService reaches for it to shell
  // `git status --porcelain`, which writes the index. Route git through the same queue;
  // gh never touches a git index, so it stays unserialized.
  if (bin === 'git') return withIndexLock(cwd, args, () => runInner(bin, cwd, args, o))
  return runInner(bin, cwd, args, o)
}

async function runInner(
  bin: string,
  cwd: string,
  args: string[],
  o?: ExecOpts
): Promise<{ ok: boolean; out: string }> {
  try {
    const { stdout } = await pexec(bin, args, execOpts(cwd, o))
    return { ok: true, out: stdout.trim() }
  } catch (e) {
    const err = e as ExecFileException & { stdout?: string; stderr?: string }
    return { ok: false, out: (err.stderr || err.stdout || err.message || '').trim() }
  }
}

/** The live branch checked out at `cwd` (abbrev-ref HEAD); null if detached, a bare
 *  'HEAD', or not a git checkout. The canonical session↔stack key — every place that
 *  maps a cwd to its branch must compute it identically. */
export async function branchOf(cwd: string): Promise<string | null> {
  if (!cwd) return null
  const b = await tryGit(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'])
  return b && b !== 'HEAD' ? b : null
}

/** The git repo root containing `path`, or null if `path` isn't inside a repo. */
export async function repoRoot(path: string): Promise<string | null> {
  return tryGit(path, ['rev-parse', '--show-toplevel'])
}

/** Like `repoRoot` but falls back to `path` itself when it isn't in a repo — for
 *  callers that just need a stable cwd to run further git from (git reports
 *  repo-root-relative pathspecs, so file-list and per-file diff must share a root). */
export async function toplevel(path: string): Promise<string> {
  return (await repoRoot(path)) ?? path
}

/** Every distinct git repo root at or directly under `cwd`: the toplevel of `cwd`
 *  itself plus each immediate child dir that is its own checkout. Scopes multi-repo
 *  operations (per-turn checkpoints, the git dock's dirty scan) to a session's cwd. */
export async function reposUnder(cwd: string): Promise<string[]> {
  const roots = new Set<string>()
  const top = await repoRoot(cwd)
  if (top) roots.add(top)
  try {
    for (const entry of await readdir(cwd, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const child = join(cwd, entry.name)
      if (!existsSync(join(child, '.git'))) continue
      const t = await repoRoot(child)
      if (t) roots.add(t)
    }
  } catch {
    /* cwd unreadable — just the toplevel, if any */
  }
  return [...roots]
}

import { run, reposUnder } from './exec'
import { detectDefaultBranch } from './defaultBranch'
import { activeProvider } from '../agents/registry'
import type { GitDockStatus, GitDockResult, GitDockCheck, GitDockCommit } from '@shared/types'

// The Git dock's write surface: branch/PR status plus the one-click commit → push
// → PR → merge loop, scoped to the focused session's repo. Read-only diff still
// lives in DiffService; this file owns the mutating git/gh calls. GitHub-only.

// Git/gh execution is shared (./exec `run`): never throws — a failed git/gh call is a
// normal outcome the dock surfaces to the user, not a crash.
const asResult = (r: { ok: boolean; out: string }): GitDockResult => ({ ok: r.ok, detail: r.out })

// The dock always needs a concrete base branch, so it falls back to 'main'.
const defaultBranch = async (repo: string): Promise<string> =>
  (await detectDefaultBranch(repo, { fallback: 'main' })) ?? 'main'

// Child repos under an umbrella cwd whose working tree is dirty — the last-resort
// repo-resolution signal for a session that edited a sub-repo but has no linked PR,
// no live turn-diffs, and no persisted checkpoints (e.g. edits made directly in the
// terminal, or a session replayed from history). Enumerates the cwd's own toplevel
// plus immediate child repos (bounded, mirrors CheckpointService.reposUnder) and
// keeps those with uncommitted changes.
export async function gitDockDirtyRepos(cwd: string): Promise<string[]> {
  const dirty: string[] = []
  for (const repo of await reposUnder(cwd)) {
    if ((await run('git', repo, ['status', '--porcelain'])).out) dirty.push(repo)
  }
  return dirty
}

export async function gitDockStatus(repo: string | null): Promise<GitDockStatus> {
  const empty: GitDockStatus = {
    repo,
    branch: '',
    hasUpstream: false,
    ahead: 0,
    behind: 0,
    changed: 0,
    pr: null,
    onDefault: false
  }
  if (!repo) return empty

  const branch = (await run('git', repo, ['rev-parse', '--abbrev-ref', 'HEAD'])).out
  if (!branch) return empty

  const upstream = await run('git', repo, [
    'rev-parse',
    '--abbrev-ref',
    '--symbolic-full-name',
    '@{u}'
  ])
  const hasUpstream = upstream.ok
  let ahead = 0
  let behind = 0
  if (hasUpstream) {
    const counts = (await run('git', repo, ['rev-list', '--left-right', '--count', '@{u}...HEAD']))
      .out
    const [b, a] = counts.split(/\s+/).map((n) => Number(n) || 0)
    behind = b ?? 0
    ahead = a ?? 0
  }

  const porcelain = (await run('git', repo, ['status', '--porcelain'])).out
  const changed = porcelain ? porcelain.split('\n').filter((l) => l.trim()).length : 0

  const onDefault = branch === (await defaultBranch(repo))

  // The branch's PR, if any. `gh pr view` with no arg uses the current branch;
  // it exits non-zero when there's no PR, which `run` turns into ok:false.
  let pr: GitDockStatus['pr'] = null
  if (!onDefault) {
    const v = await run('gh', repo, ['pr', 'view', '--json', 'number,url,state,title,isDraft'])
    if (v.ok) {
      try {
        const p = JSON.parse(v.out) as {
          number: number
          url: string
          state: string
          title: string
          isDraft: boolean
        }
        pr = { number: p.number, url: p.url, state: p.state, title: p.title, isDraft: p.isDraft }
      } catch {
        /* no PR / unparseable — leave null */
      }
    }
  }

  return { repo, branch, hasUpstream, ahead, behind, changed, pr, onDefault }
}

// `files` (repo-relative paths) commits only that subset — the per-file exclude in
// the Changes tab. Omitted/empty → stage and commit everything (Commit all).
// CI checks on the branch's PR. `gh pr checks` exits non-zero when checks fail or
// are pending but still prints the JSON to stdout (which run() surfaces), so parse
// regardless of ok.
export async function gitDockChecks(repo: string): Promise<GitDockCheck[]> {
  const out = await run('gh', repo, ['pr', 'checks', '--json', 'name,state,link'])
  try {
    const arr = JSON.parse(out.out) as GitDockCheck[]
    return Array.isArray(arr) ? arr : []
  } catch {
    return []
  }
}

// The branch's own commits (ahead of the remote base) — the mini-graph.
export async function gitDockCommits(repo: string): Promise<GitDockCommit[]> {
  const base = await defaultBranch(repo)
  const out = await run('git', repo, [
    'log',
    `origin/${base}..HEAD`,
    '--format=%h%x1f%s%x1f%cr',
    '-n',
    '50'
  ])
  if (!out.out) return []
  return out.out
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [sha, subject, when] = line.split('\x1f')
      return { sha, subject: subject ?? '', when: when ?? '' }
    })
}

export async function gitDockCommit(
  repo: string,
  message: string,
  files?: string[]
): Promise<GitDockResult> {
  if (!message.trim()) return { ok: false, detail: 'Empty commit message.' }
  const subset = files && files.length > 0
  if (subset) {
    // Stage exactly the chosen subset. Unstage everything first (index → HEAD, working
    // tree untouched) so anything the caller didn't pick stays out, then `add -A` the
    // subset — the -A is what stages deletions/renames, which a bare `add -- <path>`
    // rejects with "pathspec did not match any files". A plain commit then records only
    // the staged subset, sidestepping the same pathspec-match failure on `commit -- `.
    const reset = await run('git', repo, ['reset', '--quiet'])
    if (!reset.ok) return asResult(reset)
    const add = await run('git', repo, ['add', '-A', '--', ...files])
    if (!add.ok) return asResult(add)
    return asResult(await run('git', repo, ['commit', '-m', message]))
  }
  const add = await run('git', repo, ['add', '-A'])
  if (!add.ok) return asResult(add)
  return asResult(await run('git', repo, ['commit', '-m', message]))
}

export async function gitDockPull(repo: string): Promise<GitDockResult> {
  return asResult(await run('git', repo, ['pull', '--ff-only']))
}

export async function gitDockPush(repo: string): Promise<GitDockResult> {
  // Always push the current branch to the same-named remote branch and (re)set its
  // upstream to it. A feature branch created off origin/master (the standard
  // `checkout -b … origin/master`) tracks origin/master until its first push, so a
  // bare `git push` refuses under push.default=simple (name mismatch) — and pushing
  // to that upstream would wrongly target master. An explicit HEAD refspec sidesteps
  // push.default, creates the branch on first push, and fixes ahead/behind afterwards.
  return asResult(await run('git', repo, ['push', '-u', 'origin', 'HEAD']))
}

export async function gitDockCreatePr(
  repo: string,
  title: string,
  body: string
): Promise<GitDockResult> {
  if (!title.trim()) return { ok: false, detail: 'PR needs a title.' }
  // Ensure the branch is pushed first, else `gh pr create` has no head to open from.
  const push = await gitDockPush(repo)
  if (!push.ok) return push
  return asResult(
    await run('gh', repo, [
      'pr',
      'create',
      '--title',
      title,
      '--body',
      body,
      '--base',
      await defaultBranch(repo)
    ])
  )
}

export async function gitDockMerge(
  repo: string,
  number: number,
  method: 'squash' | 'merge' | 'rebase' = 'squash'
): Promise<GitDockResult> {
  // Don't auto-delete the branch (the sidebar's branch-cleanup handles that after
  // the merge is confirmed upstream).
  return asResult(await run('gh', repo, ['pr', 'merge', String(number), `--${method}`]))
}

// Create + check out a new branch off the current HEAD — used by the default-branch
// guard so a commit doesn't land on main/master.
export async function gitDockCreateBranch(repo: string, name: string): Promise<GitDockResult> {
  const safe = name.trim().replace(/\s+/g, '-')
  if (!safe) return { ok: false, detail: 'Empty branch name.' }
  return asResult(await run('git', repo, ['checkout', '-b', safe]))
}

// Draft a commit message (or PR title+body) from the working diff via the active
// agent's non-interactive one-shot. Returns '' when there's nothing to describe.
export async function gitDockAiMessage(repo: string, kind: 'commit' | 'pr'): Promise<string> {
  let diff: string
  if (kind === 'pr') {
    // A PR describes the whole branch, not the working tree — by the time this runs
    // the changes are already committed, so `git diff HEAD` (working tree) is near-
    // empty and the model hallucinates from ambient context. Diff the branch against
    // its base instead. A --stat header guarantees the file list survives the cap.
    const base = await defaultBranch(repo)
    const baseRef = (await run('git', repo, ['rev-parse', '--verify', '--quiet', `origin/${base}`]))
      .ok
      ? `origin/${base}`
      : (await run('git', repo, ['rev-parse', '--verify', '--quiet', base])).ok
        ? base
        : ''
    const range = baseRef ? `${baseRef}...HEAD` : 'HEAD'
    const stat = (await run('git', repo, ['diff', '--stat', range])).out
    const patch = (await run('git', repo, ['diff', range])).out
    diff = `${stat}\n\n${patch}`.trim()
  } else {
    const tracked = (await run('git', repo, ['diff', 'HEAD'])).out
    const untracked = (await run('git', repo, ['ls-files', '--others', '--exclude-standard'])).out
    diff = `${tracked}\n${untracked ? `\nUntracked files:\n${untracked}` : ''}`.trim()
  }
  if (!diff) return ''
  const capped = diff.slice(0, 12000)
  // The one-shot agent runs with the user's global CLAUDE.md + memory loaded, so it
  // must be told to describe ONLY the diff — otherwise it blends in unrelated project
  // knowledge (a dead-code removal came back described as CDK/Java-25 work).
  const anchor =
    'Describe ONLY the change in the diff below. Ignore any repository, project, or memory context you may have; do not mention anything not present in this diff. If it removes or deletes code, say that.'
  const prompt =
    kind === 'commit'
      ? `${anchor}\n\nWrite a single concise git commit message for the following diff. Use imperative mood, no more than ~72 chars on the subject line; add a short body only if it clarifies the why. Output ONLY the commit message — no code fences, no preamble.\n\nDiff:\n${capped}`
      : `${anchor}\n\nWrite a GitHub pull request title and body for the following diff. First line = the title (concise, imperative). Then a blank line, then a short markdown body summarizing what changed and why. Output ONLY the title and body — no code fences, no preamble.\n\nDiff:\n${capped}`
  let out: string
  try {
    out = await activeProvider().oneShot(prompt)
  } catch {
    // Agent unavailable / errored — the caller falls back to a default message.
    return ''
  }
  return out
    .replace(/^\s*```[a-z]*\s*/i, '')
    .replace(/\s*```\s*$/i, '')
    .trim()
}

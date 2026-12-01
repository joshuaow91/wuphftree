import { gitOut as gitOutBase, toplevel } from './exec'
import { defaultBase } from './defaultBranch'
import type { FileChange, GitChanges } from '@shared/types'

// Diff output can be large; keep the 64 MB cap this service always used. gitOut
// returns stdout even on non-zero exit (git diff --no-index returns 1 when files differ).
const gitOut = (cwd: string, args: string[]): Promise<string> =>
  gitOutBase(cwd, args, { maxBuffer: 64 * 1024 * 1024 })

// `ref` lets the Changes tab diff a branch that isn't checked out (base...<ref>),
// not just the working copy's HEAD. Falls back to HEAD when omitted.
export async function gitChanges(
  input: string,
  branchMode: boolean,
  ref?: string
): Promise<GitChanges> {
  const path = await toplevel(input)
  const tip = ref || 'HEAD'
  const base = branchMode ? await defaultBase(path) : null
  const range = base ? [`${base}...${tip}`] : ['HEAD']
  const files = new Map<string, FileChange>()

  for (const line of (await gitOut(path, ['diff', '--numstat', ...range])).split('\n')) {
    if (!line.trim()) continue
    const parts = line.split('\t')
    const a = parts[0]
    const d = parts[1]
    const p = parts.slice(2).join('\t')
    if (!p) continue
    files.set(p, {
      path: p,
      status: 'M',
      additions: a === '-' ? 0 : Number(a),
      deletions: d === '-' ? 0 : Number(d),
      binary: a === '-'
    })
  }
  for (const line of (await gitOut(path, ['diff', '--name-status', ...range])).split('\n')) {
    if (!line.trim()) continue
    const parts = line.split('\t')
    const code = parts[0][0]
    const p = parts[parts.length - 1]
    const f = files.get(p) ?? { path: p, status: 'M', additions: 0, deletions: 0, binary: false }
    f.status = code
    files.set(p, f)
  }
  if (!base) {
    for (const line of (await gitOut(path, ['status', '--porcelain'])).split('\n')) {
      if (line.startsWith('?? ')) {
        const p = line.slice(3)
        files.set(p, { path: p, status: '?', additions: 0, deletions: 0, binary: false })
      }
    }
  }
  return { base, files: [...files.values()].sort((a, b) => a.path.localeCompare(b.path)) }
}

// `ignoreWs` maps to `git diff -w` so the toolbar's hide-whitespace toggle drops
// whitespace-only hunks from the rendered patch.
export async function gitFileDiff(
  input: string,
  file: string,
  branchMode: boolean,
  ref?: string,
  ignoreWs?: boolean,
  fullFiles?: boolean
): Promise<string> {
  const path = await toplevel(input)
  const options = [...(ignoreWs ? ['-w'] : []), ...(fullFiles ? ['--unified=999999'] : [])]
  if (branchMode) {
    const base = await defaultBase(path)
    return gitOut(path, ['diff', ...options, `${base}...${ref || 'HEAD'}`, '--', file])
  }
  const tracked = (await gitOut(path, ['ls-files', '--error-unmatch', '--', file])).trim()
  if (!tracked) return gitOut(path, ['diff', ...options, '--no-index', '--', '/dev/null', file])
  return gitOut(path, ['diff', ...options, 'HEAD', '--', file])
}

import { useEffect, useState, type ReactNode } from 'react'
import { shortRepo } from '../sidebar/featureActions'
import { useRepos } from '../sidebar/useRepos'
import { mergeRepos, reposOnBranch } from '../lib/branchRepos'
import { Dropdown } from '../components/Dropdown'

// Which repo the Changes view is showing, for a session that works in more than one.
//
// The repos come from the session's BINDING — the same source the sidebar's feature
// rows use, and the only thing that authoritatively answers "where does this session
// work". A multi-repo feature has a worktree per repo on one branch, and the diff panel
// takes a single path, so without this it silently shows whichever repo the session's
// cwd happens to point at and the other one's changes are invisible.
//
// Renders nothing for a session with one repo (or none): a single selector is just noise.

export function DiffRepoTabs({
  sessionId,
  value,
  onChange,
  fallback,
  drag
}: {
  sessionId?: string
  value: string
  onChange: (path: string) => void
  /** Rendered instead when there's nothing to choose between — lets a caller hand over
   *  its whole title slot without losing the title on a single-repo session. */
  fallback?: ReactNode
  /** Reorder drag, forwarded to the strip itself. These tabs REPLACE the pane title,
   *  which WAS the drag handle — taking over the header without this silently removes
   *  drag-to-reorder for the pane. A click still selects a tab; a drag still reorders. */
  drag?: {
    draggable: boolean
    onDragStart: () => void
    onDragEnd: () => void
  }
}): JSX.Element | null {
  const [repos, setRepos] = useState<{ name: string; path: string }[]>([])
  const { repos: allRepos } = useRepos()

  useEffect(() => {
    if (!sessionId) {
      setRepos([])
      return
    }
    let alive = true
    void (async () => {
      const b = await window.api.sessionBinding.get(sessionId).catch(() => null)
      const entries = Object.entries(b?.worktrees ?? {}).map(([name, path]) => ({ name, path }))
      // The binding only learns about a repo at session start or via the sidebar's
      // add-repo action, so a worktree the agent created itself is missing from it —
      // and that repo's changes had no tab at all. Union it with what git reports on
      // this branch. See src/lib/branchRepos.ts.
      const branch =
        b?.branch ??
        (entries[0] ? await window.api.worktree.branchOf(entries[0].path).catch(() => null) : null)
      const all = mergeRepos(entries, branch ? await reposOnBranch(branch, allRepos) : [])
      if (!alive) return
      // An unbound session has no worktrees; its cwd is the only thing to show, and
      // one tab is not worth a tab bar.
      setRepos(all.length > 1 ? all : [])
    })()
    return () => {
      alive = false
    }
  }, [sessionId, allRepos])

  // A session's cwd is often the umbrella feature dir, which is not one of the repos and
  // so has no tab. Land on the first repo rather than leaving every tab unhighlighted
  // while the panel shows an umbrella diff nobody asked for.
  useEffect(() => {
    if (repos.length > 1 && !repos.some((r) => r.path === value)) onChange(repos[0].path)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repos, value])

  if (repos.length < 2) return <>{fallback ?? null}</>

  return (
    <span
      className="diff-repo-picker"
      draggable={drag?.draggable}
      onDragStart={drag?.onDragStart}
      onDragEnd={drag?.onDragEnd}
    >
      <Dropdown
        className="diff-repo-dropdown"
        value={value}
        options={repos.map((repo) => ({
          value: repo.path,
          label: shortRepo(repo.name),
          sublabel: repo.path
        }))}
        onChange={onChange}
        minWidth={220}
      />
    </span>
  )
}

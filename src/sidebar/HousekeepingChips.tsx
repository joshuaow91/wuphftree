import { useEffect, useState } from 'react'
import type { GitDockCommit } from '@shared/types'
import { Icon } from '../components/Icon'
import { Tooltip } from '../components/Tooltip'
import { alertDialog, confirmDialog } from '../components/Confirm'
import type { BranchIndex } from './useBranchIndex'
import type { FeatureActions } from './featureActions'

// The two cross-repo chores, as full-width banners pinned above the sidebar footer:
// fast-forward every repo behind its upstream, and delete every merged branch.
//
// Pinned rather than in the scrolling list because they're a STANDING condition, not a
// list item — "3 repos are behind" stays true until you act on it, and a chip that
// scrolls out of view is one you stop noticing. Each renders only when there's
// something to do, so the footer grows and shrinks with the actual chores.

export function HousekeepingChips({
  index,
  actions
}: {
  index: BranchIndex
  actions: FeatureActions
}): JSX.Element | null {
  const { behind, merged } = index
  const { run } = actions

  // The actual incoming commits per behind repo, so "Pull all" can show what it'll
  // bring in. Keyed on the behind set so it refetches only when that changes.
  const [behindDetail, setBehindDetail] = useState<Record<string, GitDockCommit[]>>({})
  const behindKey = behind.map((b) => `${b.repoPath}:${b.behind}`).join(',')
  useEffect(() => {
    let alive = true
    void Promise.all(
      behind.map((b) =>
        window.api.branch
          .behindCommits(b.repoPath)
          .then((c) => [b.repoPath, c] as const)
          .catch(() => null)
      )
    ).then((entries) => {
      if (!alive) return
      const map: Record<string, GitDockCommit[]> = {}
      for (const e of entries) if (e) map[e[0]] = e[1]
      setBehindDetail(map)
    })
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [behindKey])

  // ONE run() for the whole batch, pulling repos in sequence.
  //
  // It used to fire a separate run() per repo, and run() refreshes the branch index in
  // its `finally` — so every completing pull kicked off `diff.changes` across ALL repos,
  // and that runs `git status --porcelain`, which takes .git/index.lock. Meanwhile a
  // slower repo was still inside its own pullDefault, between its fetch and its
  // `git stash push` — which needs the same lock. The stash retries for ~1.35s and every
  // retry landed in the next burst, so the pull failed with "could not write index".
  // example_dashboard hit it every time because it is the repo that is always dirty (local
  // dev config), so it is the only one that takes the stash path at all.
  //
  // Sequential is slower in wall-clock — these are network-bound — but two git processes
  // can no longer touch one repo at once, and one refresh at the end is what you want to
  // see anyway. Failures are collected rather than aborting the batch, which is what
  // pullDefault's repo-scoped error messages were written for.
  const pullAll = (): void => {
    void run('pull:all', async () => {
      const failed: string[] = []
      for (const b of behind) {
        try {
          await window.api.branch.pullDefault(b.repoPath)
        } catch (e) {
          failed.push(e instanceof Error ? e.message : String(e))
        }
      }
      if (failed.length) throw new Error(failed.join('\n\n'))
    })
  }

  const cleanUpAll = async (): Promise<void> => {
    const total = merged.reduce((n, m) => n + m.names.length, 0)
    if (total === 0) return
    const ok = await confirmDialog({
      title: `Delete ${total} merged branch${total === 1 ? '' : 'es'} across ${merged.length} repo${
        merged.length === 1 ? '' : 's'
      }?`,
      detail: merged.map((m) => `${m.repo}:\n  ${m.names.join('\n  ')}`).join('\n\n'),
      confirmLabel: 'Delete',
      danger: true
    })
    if (!ok) return
    // Same shape as pullAll, and the same reason: one run() for the batch, repos in
    // sequence, one refresh at the end. Deleting a branch can remove its worktree, and
    // a refresh mid-batch runs `git status` across every repo.
    void run('clean:all', async () => {
      const failed: string[] = []
      for (const m of merged) {
        try {
          const res = await window.api.branch.delete(m.repoPath, m.names)
          for (const f of res.failed) failed.push(`${m.repo} ${f.name}: ${f.error}`)
        } catch (e) {
          failed.push(`${m.repo}: ${e instanceof Error ? e.message : String(e)}`)
        }
      }
      if (failed.length) await alertDialog('Some branches could not be deleted', failed.join('\n'))
    })
  }

  if (behind.length === 0 && merged.length === 0) return null

  return (
    <div className="sb-banners">
      {behind.length > 0 && (
        <Tooltip
          tip={
            <div className="pull-tip">
              {behind.map((b) => (
                <div key={b.repoPath} className="pull-tip-repo">
                  <div className="pull-tip-name">
                    {b.repo} <span className="pull-tip-count">↓{b.behind}</span>
                  </div>
                  {(behindDetail[b.repoPath] ?? []).map((c) => (
                    <div key={c.sha} className="pull-tip-commit">
                      <span className="pull-tip-sha">{c.sha}</span>
                      <span className="pull-tip-subject">{c.subject}</span>
                      <span className="pull-tip-when">{c.when}</span>
                    </div>
                  ))}
                  {!behindDetail[b.repoPath] && <div className="pull-tip-load">loading…</div>}
                </div>
              ))}
            </div>
          }
        >
          <button className="sb-banner" onClick={pullAll}>
            <span className="sb-banner-icon">
              <Icon name="refresh" size={12} />
            </span>
            <span className="sb-banner-copy">
              <strong>Updates available</strong>
              <small>
                {behind.length} repo{behind.length > 1 ? 's' : ''} behind upstream
              </small>
            </span>
            <span className="sb-banner-act">Pull all</span>
          </button>
        </Tooltip>
      )}
      {merged.length > 0 && (
        <button
          className="sb-banner danger"
          onClick={() => void cleanUpAll()}
          title="Delete merged branches in every repo"
        >
          <span className="sb-banner-icon">
            <Icon name="trash" size={12} />
          </span>
          <span className="sb-banner-copy">
            <strong>Branches ready to clean</strong>
            <small>
              {merged.reduce((n, m) => n + m.names.length, 0)} merged branch
              {merged.reduce((n, m) => n + m.names.length, 0) > 1 ? 'es' : ''}
            </small>
          </span>
          <span className="sb-banner-act">Clean up</span>
        </button>
      )}
    </div>
  )
}

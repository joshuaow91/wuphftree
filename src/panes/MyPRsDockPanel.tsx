import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { GhPullRequest, GreptileReview } from '@shared/types'
import { useRepos } from '../sidebar/useRepos'
import { alertDialog, confirmDialog } from '../components/Confirm'
import { PullRequestDetail } from '../github/PullRequestDetail'
import { injectBus } from '../lib/injectBus'
import { workspaceBus } from '../lib/workspaceBus'

const keyOf = (pr: GhPullRequest): string => `${pr.repo}#${pr.number}`

export function MyPRsDockPanel(): JSX.Element {
  const [prs, setPrs] = useState<GhPullRequest[]>([])
  const [reviews, setReviews] = useState<Record<string, GreptileReview>>({})
  const [selectedKey, setSelectedKey] = useState('')
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(true)
  const [showCompactList, setShowCompactList] = useState(true)
  const inFlight = useRef(false)
  const { repos } = useRepos()

  const load = useCallback(async (): Promise<void> => {
    if (inFlight.current) return
    inFlight.current = true
    try {
      const list = await window.api.github.myPRsAll().catch(() => [] as GhPullRequest[])
      setPrs(list)
      setSelectedKey((current) =>
        current && list.some((pr) => keyOf(pr) === current)
          ? current
          : list[0]
            ? keyOf(list[0])
            : ''
      )
    } finally {
      setLoading(false)
      inFlight.current = false
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    const selected = prs.find((pr) => keyOf(pr) === selectedKey)
    if (!selected || reviews[selectedKey]) return
    void window.api.github
      .prGreptile(selected.repo, selected.number)
      .then((review) => setReviews((current) => ({ ...current, [selectedKey]: review })))
      .catch(() => undefined)
  }, [prs, reviews, selectedKey])

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return needle
      ? prs.filter((pr) =>
          `${pr.title} ${pr.repo} ${pr.headRefName}`.toLowerCase().includes(needle)
        )
      : prs
  }, [prs, query])
  const selected = prs.find((pr) => keyOf(pr) === selectedKey) ?? visible[0]

  const merge = async (pr: GhPullRequest): Promise<void> => {
    const repoName = pr.repo.split('/').pop()
    const path = repos.find((repo) => repo.name === repoName)?.path
    if (!path) return
    if (
      !(await confirmDialog({
        title: `Squash-merge ${repoName} #${pr.number}?`,
        detail: pr.title,
        confirmLabel: 'Squash & merge'
      }))
    )
      return
    const result = await window.api.gitdock.merge(path, pr.number, 'squash')
    if (!result.ok) await alertDialog('Merge failed', result.detail)
    else await load()
  }

  const chat = (pr: GhPullRequest): void => {
    const sessionId = workspaceBus.focusedSnapshot()
    if (!sessionId) return
    injectBus.emit(sessionId, `Review ${pr.repo} pull request #${pr.number}\n${pr.url}`)
    workspaceBus.act()?.focus(sessionId)
  }

  return (
    <div className={`prx-workspace${showCompactList ? ' show-list' : ''}`}>
      <aside className="prx-list">
        <div className="prx-search">
          <span>⌕</span>
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search pull requests"
          />
        </div>
        <div className="prx-list-label">Authored</div>
        {loading && !prs.length && <div className="prx-empty">Loading…</div>}
        {visible.map((pr) => (
          <button
            key={keyOf(pr)}
            className={`prx-row${keyOf(pr) === selectedKey ? ' selected' : ''}`}
            onClick={() => {
              setSelectedKey(keyOf(pr))
              setShowCompactList(false)
            }}
          >
            <span className="prx-row-title">
              <i />
              {pr.title}
            </span>
            <span className="prx-row-meta">
              <span>
                {pr.repo} · {pr.headRefName}
              </span>
              <b className="good">+{pr.additions ?? 0}</b>
              <b className="bad">−{pr.deletions ?? 0}</b>
            </span>
          </button>
        ))}
        {!loading && !visible.length && <div className="prx-empty">No authored pull requests.</div>}
      </aside>
      {selected ? (
        <PullRequestDetail
          pr={selected}
          review={reviews[keyOf(selected)]}
          onBack={() => setShowCompactList(true)}
          onChanged={load}
          onChat={workspaceBus.focusedSnapshot() ? () => chat(selected) : undefined}
          onMerge={
            repos.some((repo) => repo.name === selected.repo.split('/').pop())
              ? () => void merge(selected)
              : undefined
          }
        />
      ) : (
        <div className="prx-empty">Select a pull request.</div>
      )}
    </div>
  )
}

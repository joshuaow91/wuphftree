import { useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Repo } from '@shared/types'
import { Icon } from '../components/Icon'
import { useSuspendBrowserViews } from '../lib/browserViewBus'
import { displayRepo } from './featureActions'
import { loadRepoPins, toggledRepoPins } from './repoPins'

export function RepoMultiPicker({
  repos,
  excluded,
  onAdd,
  onClose
}: {
  repos: Repo[]
  excluded: Set<string>
  onAdd: (repos: Repo[]) => void
  onClose: () => void
}) {
  useSuspendBrowserViews()
  const panel = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [pinned, setPinned] = useState<string[]>(loadRepoPins)
  const isPinned = (name: string): boolean => pinned.includes(name)
  const available = useMemo(() => {
    const candidates = repos.filter((repo) => !excluded.has(repo.name))
    const pins = pinned
      .map((name) => candidates.find((repo) => repo.name === name))
      .filter((repo): repo is Repo => !!repo)
    const rest = candidates
      .filter((repo) => !pinned.includes(repo.name))
      .sort((a, b) => displayRepo(a.name).localeCompare(displayRepo(b.name)))
    const normalized = query.trim().toLowerCase()
    return [...pins, ...rest].filter((repo) =>
      displayRepo(repo.name).toLowerCase().includes(normalized)
    )
  }, [repos, excluded, query, pinned])
  const toggle = (name: string): void =>
    setSelected((previous) => {
      const next = new Set(previous)
      if (next.has(name)) next.delete(name)
      else next.add(name)
      return next
    })

  return createPortal(
    <div className="cf-scrim" onMouseDown={onClose}>
      <div ref={panel} className="cf repo-multi-picker" onMouseDown={(e) => e.stopPropagation()}>
        <div className="cf-title">Add repos</div>
        <div className="dsc-field">
          <label>Search</label>
          <div className="repo-picker-search">
            <Icon name="search" size={14} />
            <input
              autoFocus
              value={query}
              placeholder="Find a repository…"
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') onClose()
              }}
            />
          </div>
        </div>
        <div className="dsc-field">
          <label>{selected.size ? `${selected.size} selected` : 'Select one or more repos'}</label>
          <div className="nsp-repos">
            {available.map((repo) => (
              <div
                key={repo.name}
                className={`nsp-repo${selected.has(repo.name) ? ' sel' : ''}`}
                onClick={() => toggle(repo.name)}
              >
                <span className="nsp-check">
                  <Icon name="check" size={11} />
                </span>
                <span className="nsp-name">{displayRepo(repo.name)}</span>
                <button
                  type="button"
                  className={`nsp-star${isPinned(repo.name) ? ' on' : ''}`}
                  title={isPinned(repo.name) ? 'Unpin' : 'Pin to top'}
                  onClick={(event) => {
                    event.stopPropagation()
                    setPinned((previous) => toggledRepoPins(previous, repo.name))
                  }}
                >
                  <Icon name="pin" size={13} />
                </button>
              </div>
            ))}
            {!available.length && <div className="repo-picker-empty">No matching repos</div>}
          </div>
        </div>
        <div className="cf-actions">
          <button className="cf-btn" onClick={onClose}>
            Cancel
          </button>
          <button
            className="cf-btn primary"
            disabled={!selected.size}
            onClick={() => {
              onAdd(repos.filter((repo) => selected.has(repo.name)))
              onClose()
            }}
          >
            Add {selected.size || ''} repo{selected.size === 1 ? '' : 's'}
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}

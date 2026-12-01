import { useRef, useState } from 'react'
import { Icon } from '../components/Icon'
import { IconButton } from '../components/Button'
import type { GhPullRequest } from '@shared/types'
import { useAsync } from '../lib/useAsync'
import { BrowserView } from '../panes/BrowserView'
import { GhHeader } from './GhShared'
import { prBus } from '../lib/prBus'
import { useEffect } from 'react'

// The GitHub tabs unmount when you switch away, so keep the open PR preview in
// localStorage to restore it when you come back (and across restarts).
const SEL_KEY = 'harness:myprs:selected'
function loadSelected(): GhPullRequest | null {
  try {
    return JSON.parse(localStorage.getItem(SEL_KEY) || 'null') as GhPullRequest | null
  } catch {
    return null
  }
}

export function MyPRsTab() {
  const forceRefresh = useRef(false)
  const { data, reload } = useAsync(() => {
    const force = forceRefresh.current
    forceRefresh.current = false
    return window.api.github.myPRsAll(force)
  }, [])
  const prs = data ?? []
  const [selected, setSelectedState] = useState<GhPullRequest | null>(loadSelected)
  const setSelected = (pr: GhPullRequest | null): void => {
    setSelectedState(pr)
    try {
      if (pr) localStorage.setItem(SEL_KEY, JSON.stringify(pr))
      else localStorage.removeItem(SEL_KEY)
    } catch {
      /* ignore quota / serialization errors */
    }
  }
  useEffect(() => prBus.subscribe((pr) => setSelected(pr)), [])

  return (
    <div className="gh-tab">
      <GhHeader
        onRefresh={() => {
          forceRefresh.current = true
          reload()
        }}
        count={prs.length}
      >
        <span className="gh-heading">My open PRs — by repo</span>
      </GhHeader>
      {selected ? (
        <div className="pr-preview">
          <div className="pr-preview-bar">
            <span className="pr-preview-title" title={selected.title}>
              #{selected.number} {selected.title}
            </span>
            <button
              className="tbtn"
              onClick={() => void window.api.system.openExternal(selected.url)}
            >
              Open <Icon name="external" size={12} />
            </button>
            <IconButton
              icon="close"
              size="xs"
              variant="ghost"
              title="Close preview"
              onClick={() => setSelected(null)}
            />
          </div>
          <div className="pr-preview-frame">
            <BrowserView viewId="my-pr-preview" src={selected.url} editableAddress={false} />
          </div>
        </div>
      ) : (
        <div className="gh-pick">Pick a pull request from the list to open it here.</div>
      )}
    </div>
  )
}

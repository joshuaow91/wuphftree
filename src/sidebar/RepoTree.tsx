import { useState } from 'react'
import { ContextMenu } from '../components/ContextMenu'
import { Icon } from '../components/Icon'
import type { BranchIndex, BranchRow } from './useBranchIndex'
import { Row, BucketHeader, Branch, PrChip } from './panel/Primitives'
import { branchMenuItems, shortRepo, type FeatureActions } from './featureActions'

// Branches you could switch to but aren't in: checked out nowhere, or living only on
// the remote. Collapsed by default — most of the time you don't care.
//
// This used to also list every repo, with launch buttons, pins, drag-to-reorder and a
// weekly PR stat. That section is gone: a session already carries its own repos, dev
// servers and branch actions on its row, so the repo list mostly restated what the
// sessions said. The weekly stat moved to the Shipped bucket header, which is the thing
// it actually describes.
//
// The index is owned by the Sidebar and passed in, not read here: the session rows join
// against the same branches, and two `useBranchIndex()` instances would mean two sets of
// per-repo git reads AND two refresh cycles that can disagree with each other.

interface MenuState {
  row: BranchRow
  x: number
  y: number
}

export function RepoTree({ index, actions }: { index: BranchIndex; actions: FeatureActions }) {
  const { others } = index
  const { run } = actions
  const [menu, setMenu] = useState<MenuState | null>(null)
  const [showOthers, setShowOthers] = useState(false)

  const checkout = (row: BranchRow): void =>
    void run(row.key, async () => {
      // No local branch yet: fetch so origin/<branch> exists to track from.
      if (row.remoteOnly) await window.api.branch.status(row.repoPath, true)
      await window.api.branch.checkout(row.repoPath, row.branch)
    })

  const openMenu = (e: React.MouseEvent, row: BranchRow): void => {
    e.preventDefault()
    e.stopPropagation()
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    setMenu({ row, x: r.right, y: r.bottom + 6 })
  }

  if (!others.length) return null

  return (
    <div>
      <BucketHeader
        label="Other branches"
        collapsed={!showOthers}
        onClick={() => setShowOthers((v) => !v)}
      />
      {showOthers &&
        others.map((r) => (
          <Row
            key={r.key}
            kind="allrepo"
            dotTone="idle"
            onClick={(e) => openMenu(e, r)}
            onContextMenu={(e) => openMenu(e, r)}
            title={`${r.repo} · ${r.branch}`}
            label={shortRepo(r.repo)}
            after={<Branch>{r.branch}</Branch>}
            meta={
              <>
                {r.remoteOnly && <span className="text-[10px] text-sx-faint">remote</span>}
                {r.pr && <PrChip number={r.pr.number} draft={r.pr.isDraft} />}
                <button
                  className="inline-flex flex-none text-sx-faint hover:text-sx-text"
                  title={`Check out ${r.branch}`}
                  onClick={(e) => {
                    e.stopPropagation()
                    checkout(r)
                  }}
                >
                  <Icon name="branch" size={11} />
                </button>
              </>
            }
          />
        ))}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={branchMenuItems(menu.row, run)}
        />
      )}
    </div>
  )
}

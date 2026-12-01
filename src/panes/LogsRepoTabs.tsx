import { useEffect, useState, type ReactNode } from 'react'
import type { DevStackEntry } from '@shared/types'

// Which dev stack's output the Logs pane is showing, rendered in the PANE HEADER.
//
// A split-out Logs pane's header said "Logs", which the pane's own position already
// tells you, while the thing you actually switch between — server / form / dashboard —
// sat on a second row below it. So the tabs take the header, as the diff's repo tabs do,
// and the title only comes back when there's nothing to switch between.
//
// Stack list is polled here rather than lifted out of LogsPanel: the panel is rendered
// in a different part of the tree from the header, and threading one list through
// PaneGrid would put per-pane devstack state into a component that has no other reason
// to know about dev stacks. The poll is a cheap IPC read on a 3s tick, same as the
// panel's own.

export function LogsRepoTabs({
  filterBranch,
  value,
  onChange,
  fallback,
  drag
}: {
  /** Scopes to one session's stacks — a stack belongs to it iff its branch matches. */
  filterBranch?: string | null
  /** The selected stack's cwd, or undefined to follow the panel's own default. */
  value?: string
  onChange: (cwd: string) => void
  /** Rendered instead when there's nothing to choose between. */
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
  const [stacks, setStacks] = useState<DevStackEntry[]>([])

  useEffect(() => {
    let alive = true
    const filt = (s: DevStackEntry[]): DevStackEntry[] =>
      s.filter((x) => x.running && !!filterBranch && x.branch === filterBranch)
    const load = (): void => {
      void window.api.devstack.state().then((s) => alive && setStacks(filt(s)))
    }
    load()
    const off = window.api.devstack.onStatus?.((s) => alive && setStacks(filt(s)))
    const iv = setInterval(load, 3000)
    return () => {
      alive = false
      off?.()
      clearInterval(iv)
    }
  }, [filterBranch])

  // One stack is not a choice, and zero means the panel is showing its empty state —
  // in both cases the header is better off saying what the pane is.
  if (stacks.length < 2) return <>{fallback ?? null}</>

  // Undefined selection means the panel fell back to its first running stack, so mirror
  // that here rather than leaving every tab unhighlighted.
  const current = value && stacks.some((s) => s.cwd === value) ? value : stacks[0]?.cwd

  return (
    <div
      className="pane-tabs pane-tabs-flush"
      draggable={drag?.draggable}
      onDragStart={drag?.onDragStart}
      onDragEnd={drag?.onDragEnd}
    >
      {stacks.map((s) => (
        <div
          key={s.cwd}
          // pane-tab-repo: these are label-only, and the narrow-pane rule that collapses
          // a tab to its icon would leave them empty.
          className={`pane-tab pane-tab-repo${s.cwd === current ? ' on' : ''}`}
          title={`${s.repo} · ${s.branch ?? ''} · :${s.port}\n${s.cwd}`}
          onClick={() => onChange(s.cwd)}
        >
          <span>{s.repo.replace('example_', '')}</span>
        </div>
      ))}
    </div>
  )
}

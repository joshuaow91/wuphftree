// The one drag-a-divider implementation in the app.
//
// Every resizable seam here — the panels stacked above the composer, the pane grid's
// column split, the Git pane's Changes rail — wants the same four things: window
// listeners (not pointer capture, because the pointer leaves the 1-3px handle
// immediately and whatever it crosses would eat the move events), a body cursor +
// userSelect lock for the duration, a clamp, and a teardown that always runs. Only
// the axis and the value mapping differ, so only those are arguments.

export interface DragResizeOpts {
  axis: 'x' | 'y'
  /** The value at drag start, in px. */
  from: number
  /** +1 when the value grows as the pointer moves right/down; -1 when it grows the
   *  other way (a panel whose BOTTOM edge is pinned grows as you drag its top up). */
  dir?: 1 | -1
  min: number
  /** A function, not a number: the ceiling is usually viewport- or container-derived
   *  and must be re-read at drag time, not at render time. */
  max: () => number
  onChange: (value: number) => void
  onEnd?: () => void
}

export function startDragResize(e: React.MouseEvent, opts: DragResizeOpts): void {
  e.preventDefault()
  const { axis, from, dir = 1, min, max, onChange, onEnd } = opts
  const start = axis === 'x' ? e.clientX : e.clientY
  const onMove = (ev: MouseEvent): void => {
    const at = axis === 'x' ? ev.clientX : ev.clientY
    const ceiling = max()
    // Never let the clamp invert on a container too small to honour both bounds.
    onChange(Math.min(Math.max(from + dir * (at - start), min), Math.max(min, ceiling)))
  }
  const onUp = (): void => {
    window.removeEventListener('mousemove', onMove)
    window.removeEventListener('mouseup', onUp)
    document.body.style.cursor = ''
    document.body.style.userSelect = ''
    onEnd?.()
  }
  document.body.style.cursor = axis === 'x' ? 'col-resize' : 'row-resize'
  document.body.style.userSelect = 'none'
  window.addEventListener('mousemove', onMove)
  window.addEventListener('mouseup', onUp)
}

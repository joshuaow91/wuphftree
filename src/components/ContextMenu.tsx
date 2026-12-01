import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Icon } from './Icon'
import { createPortal } from 'react-dom'
import { useSuspendBrowserViews } from '../lib/browserViewBus'

export interface ContextMenuItem {
  label: string
  danger?: boolean
  /** Optional leading icon name. */
  icon?: string | ReactNode
  /** Shown as a right-pointing flyout on hover; onClick is ignored when present. */
  submenu?: ContextMenuItem[]
  /** A dot/check marker before the label (e.g. current status). */
  selected?: boolean
  separatorBefore?: boolean
  disabled?: boolean
  onClick?: () => void
}

export function ContextMenu({
  x,
  y,
  upY,
  alignLeft,
  className,
  items,
  onClose
}: {
  x: number
  y: number
  /** When the menu flips up (would overflow bottom), anchor its BOTTOM here —
   * the trigger's top — so it hugs the trigger instead of an approximate offset. */
  upY?: number
  /** Treat x as the menu's LEFT edge (for bottom-left triggers that open upward),
   * rather than the default top-RIGHT anchor (kebab/right-click menus). */
  alignLeft?: boolean
  className?: string
  items: ContextMenuItem[]
  onClose: () => void
}) {
  useSuspendBrowserViews() // native browser views paint over DOM — hide while open
  const menuRef = useRef<HTMLDivElement>(null)
  // Measure the rendered menu and place it hugging the trigger, flipping up if it
  // would overflow the bottom, so it always stays on-screen.
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  useEffect(() => {
    const el = menuRef.current
    if (!el) return
    const w = el.offsetWidth
    const h = el.offsetHeight
    const left = alignLeft
      ? Math.min(Math.max(8, x), window.innerWidth - w - 8)
      : Math.min(Math.max(8, x - w), window.innerWidth - w - 8)
    const top = y + h > window.innerHeight - 8 ? Math.max(8, upY != null ? upY - h : y - h - 24) : y
    setPos({ left, top })
  }, [x, y, upY, alignLeft])

  useEffect(() => {
    // Close on clicks/right-clicks OUTSIDE the menu. Crucially, ignore events
    // inside the menu — otherwise mousedown closes (and unmounts) the menu
    // before a menu item's click can fire.
    const onDown = (e: MouseEvent): void => {
      if (menuRef.current?.contains(e.target as Node)) return
      onClose()
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('mousedown', onDown, true)
    document.addEventListener('contextmenu', onDown, true)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown, true)
      document.removeEventListener('contextmenu', onDown, true)
      document.removeEventListener('keydown', onKey)
    }
  }, [onClose])

  return createPortal(
    <div
      ref={menuRef}
      className={`ctx-menu${className ? ` ${className}` : ''}`}
      style={{ top: pos?.top ?? y, left: pos?.left ?? x, visibility: pos ? 'visible' : 'hidden' }}
    >
      {items.map((item) => (
        <CtxRow key={item.label} item={item} onClose={onClose} alignBottom={upY != null} />
      ))}
    </div>,
    document.body
  )
}

function CtxRow({
  item,
  onClose,
  alignBottom = false
}: {
  item: ContextMenuItem
  onClose: () => void
  alignBottom?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [left, setLeft] = useState(false)
  const [shift, setShift] = useState(0)
  const flyoutRef = useRef<HTMLDivElement>(null)
  const rowRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!open) return
    const row = rowRef.current
    const flyout = flyoutRef.current
    if (!row || !flyout) return
    const rowTop = row.getBoundingClientRect().top
    const height = flyout.offsetHeight
    const preferred = alignBottom
      ? (row.parentElement?.clientHeight ?? 0) - row.offsetTop - height
      : -5
    setShift(Math.max(8 - rowTop, Math.min(preferred, window.innerHeight - 8 - rowTop - height)))
  }, [open, alignBottom])
  if (item.submenu) {
    return (
      <div
        ref={rowRef}
        className={`ctx-sub${item.separatorBefore ? ' ctx-separated' : ''}`}
        onMouseEnter={() => {
          if (item.disabled) return
          // Flip the flyout to the left when the right edge can't fit it.
          const r = rowRef.current?.getBoundingClientRect()
          setLeft(!!r && window.innerWidth - r.right < 180)
          setOpen(true)
        }}
        onMouseLeave={() => {
          setOpen(false)
          setShift(0)
        }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node)) {
            setOpen(false)
            setShift(0)
          }
        }}
      >
        <button
          className={`ctx-item${item.danger ? ' danger' : ''}`}
          disabled={item.disabled}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => {
            const r = rowRef.current?.getBoundingClientRect()
            setLeft(!!r && window.innerWidth - r.right < 180)
            if (!open) setShift(0)
            setOpen(true)
          }}
        >
          {typeof item.icon === 'string' ? <Icon name={item.icon} size={13} /> : item.icon}
          {item.selected && <span className="ctx-dot" />}
          {item.label}
          <span className="ctx-caret" aria-hidden="true">
            <Icon name="chevronRight" size={13} />
          </span>
        </button>
        {open && (
          <div
            ref={flyoutRef}
            className={`ctx-menu ctx-flyout${left ? ' left' : ''}`}
            style={{ top: shift }}
          >
            {item.submenu.map((s) => (
              <CtxRow key={s.label} item={s} onClose={onClose} alignBottom={alignBottom} />
            ))}
          </div>
        )}
      </div>
    )
  }
  return (
    <button
      className={`ctx-item${item.danger ? ' danger' : ''}${item.separatorBefore ? ' ctx-separated' : ''}`}
      disabled={item.disabled}
      onClick={() => {
        item.onClick?.()
        onClose()
      }}
    >
      {typeof item.icon === 'string' ? <Icon name={item.icon} size={13} /> : item.icon}
      {item.selected && <span className="ctx-dot" />}
      {item.label}
    </button>
  )
}

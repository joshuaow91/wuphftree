import { useEffect, useMemo } from 'react'
import { createPortal } from 'react-dom'
import { useSuspendBrowserViews } from '../lib/browserViewBus'
import { Icon } from '../components/Icon'
import { IconButton } from '../components/Button'
import { useModalClose } from '../components/useModalClose'
import { SHORTCUTS, chordTokens, type ShortcutDef } from '../lib/shortcuts'

// The keyboard cheat-sheet — rendered straight from the shortcuts registry so it
// never drifts from what's actually bound. Grouped by category, opened with ⌘/
// or the ? button in the dock rail.
export function ShortcutsModal({ onClose }: { onClose: () => void }) {
  useSuspendBrowserViews()
  const { closing, close } = useModalClose(onClose)

  const groups = useMemo(() => {
    const order: string[] = []
    const map = new Map<string, ShortcutDef[]>()
    for (const s of SHORTCUTS) {
      if (!map.has(s.category)) {
        map.set(s.category, [])
        order.push(s.category)
      }
      map.get(s.category)!.push(s)
    }
    return order.map((c) => ({ category: c, items: map.get(c)! }))
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [close])

  return createPortal(
    <div className={`modal-backdrop${closing ? ' modal-exit' : ''}`} onMouseDown={close}>
      <div className="sc-modal" onMouseDown={(e) => e.stopPropagation()}>
        <div className="sc-head">
          <Icon name="keyboard" size={15} />
          <span className="sc-title">Keyboard shortcuts</span>
          <IconButton icon="close" size="xs" variant="ghost" onClick={close} />
        </div>
        <div className="sc-body">
          {groups.map((g) => (
            <div key={g.category} className="sc-group">
              <div className="sc-group-head">{g.category}</div>
              {g.items.map((s) => (
                <div key={s.id} className="sc-row">
                  <span className="sc-row-ico">
                    <Icon name={s.icon} size={14} />
                  </span>
                  <span className="sc-label">{s.label}</span>
                  <span className="sc-keys">
                    {chordTokens(s.keys).map((t, i) => (
                      <kbd key={i} className="sc-key">
                        {t}
                      </kbd>
                    ))}
                  </span>
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>,
    document.body
  )
}

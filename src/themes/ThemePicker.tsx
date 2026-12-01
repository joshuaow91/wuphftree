import { useEffect, useMemo, useRef, useState } from 'react'
import { settingsStore, useSettings } from '../lib/settingsStore'
import { Icon } from '../components/Icon'
import { IconButton } from '../components/Button'
import { THEMES, themeStore, useTheme } from './themeStore'

// The theme picker as a right-dock panel (not a modal). The highlighted row is
// previewed live; hovering or ↑↓ moves the highlight, clicking or ↵ commits +
// saves, and leaving the list reverts the preview to the committed theme. The
// terminal-transparency slider lives at the bottom.
export function ThemeDockPanel({ onClose }: { onClose: () => void }) {
  const current = useTheme()
  const opacity = useSettings()?.appOpacity ?? 0.9
  const names = useMemo(() => THEMES.map((t) => t.name), [])
  const [committed, setCommitted] = useState(current.name)
  const [idx, setIdx] = useState(() => Math.max(0, names.indexOf(current.name)))
  const listRef = useRef<HTMLDivElement>(null)
  // While arrow-navigating, scrolling the list moves rows under the stationary
  // cursor and fires mouseenter/leave — which would fight the keyboard. Ignore
  // hover until the mouse actually moves again.
  const kbNav = useRef(false)
  useEffect(() => {
    const onMove = (): void => {
      kbNav.current = false
    }
    window.addEventListener('mousemove', onMove)
    return () => window.removeEventListener('mousemove', onMove)
  }, [])

  // Preview whatever row is highlighted, live, and keep it in view.
  useEffect(() => {
    themeStore.apply(names[idx])
    listRef.current?.querySelector('.thm-row.active')?.scrollIntoView({ block: 'nearest' })
  }, [idx, names])

  const commit = (i: number): void => {
    themeStore.apply(names[i])
    void settingsStore.update({ themeName: names[i] })
    setCommitted(names[i])
    setIdx(i)
  }

  // ↑↓ preview, ↵ keep — ignored while typing in a field so it doesn't hijack.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const el = document.activeElement
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) return
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        kbNav.current = true
        setIdx((i) => Math.min(names.length - 1, i + 1))
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        kbNav.current = true
        setIdx((i) => Math.max(0, i - 1))
      } else if (e.key === 'Enter') {
        e.preventDefault()
        commit(idx)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [names, idx])

  return (
    <div className="idock thm-dock">
      <div className="idock-head">
        <Icon name="palette" size={13} />
        <span className="idock-title">Theme &amp; appearance</span>
        <span className="thm-hint">↑↓ preview · ↵ keep</span>
        <IconButton icon="close" size="xs" variant="ghost" onClick={onClose} />
      </div>

      <div
        className="thm-list thm-dock-list"
        ref={listRef}
        onMouseLeave={() => {
          if (!kbNav.current) setIdx(Math.max(0, names.indexOf(committed)))
        }}
      >
        {THEMES.map((t, i) => (
          <button
            key={t.name}
            className={`thm-row${i === idx ? ' active' : ''}`}
            onMouseEnter={() => {
              if (!kbNav.current) setIdx(i)
            }}
            onClick={() => commit(i)}
          >
            <span className="thm-swatches">
              {[t.palette[1], t.palette[2], t.palette[3], t.palette[4], t.palette[5]].map(
                (c, k) => (
                  <i key={k} style={{ background: c }} />
                )
              )}
            </span>
            <span className="thm-name">{t.name}</span>
            {t.name === committed && <span className="thm-badge">Current</span>}
            {i === idx && <Icon name="check" size={12} />}
          </button>
        ))}
      </div>

      <div className="thm-opacity">
        <label>Transparency</label>
        <div className="thm-opacity-row">
          <input
            type="range"
            min={0.6}
            max={1}
            step={0.01}
            value={opacity}
            onChange={(e) => void settingsStore.update({ appOpacity: Number(e.target.value) })}
          />
          <span>{Math.round(opacity * 100)}%</span>
        </div>
      </div>
    </div>
  )
}

import { useCallback, useState, type MouseEvent } from 'react'
import {
  resolveTimelineMinimapHeightStyle,
  resolveTimelineMinimapIndexFromPointer,
  resolveTimelineMinimapInteractiveWidth,
  resolveTimelineMinimapTopPercent,
  TIMELINE_MINIMAP_MIN_ITEMS,
  type TimelineMinimapItem
} from './timelineRows'

// The left-gutter minimap: a rail of ticks (one per user message) with a hover
// preview, click to jump. Ported from t3code MessagesTimeline's TimelineMinimap
// (MIT) with Tailwind translated to .cht-minimap* classes. Ticks in view are
// marked via data-in-view (driven imperatively from the list's scroll handler
// through `stripMap`) to avoid a React commit per scroll frame.
export function TimelineMinimap({
  bottomInset,
  hasPersistentGutter,
  hitStripWidth,
  items,
  stripMap,
  onSelect
}: {
  bottomInset: number
  hasPersistentGutter: boolean
  hitStripWidth: number
  items: ReadonlyArray<TimelineMinimapItem>
  stripMap: Map<string, HTMLSpanElement>
  onSelect: (item: TimelineMinimapItem) => void
}) {
  const [activeIndex, setActiveIndex] = useState<number | null>(null)

  const resolvedActiveIndex =
    activeIndex !== null && activeIndex < items.length ? activeIndex : null
  const activeItem = resolvedActiveIndex === null ? null : (items[resolvedActiveIndex] ?? null)
  const activeTopPercent =
    resolvedActiveIndex === null
      ? 0
      : resolveTimelineMinimapTopPercent(resolvedActiveIndex, items.length)
  const activeTooltipTranslate =
    resolvedActiveIndex === null
      ? '-50%'
      : resolvedActiveIndex === 0
        ? '0%'
        : resolvedActiveIndex === items.length - 1
          ? '-100%'
          : '-50%'

  const resolveActiveIndexFromPointer = useCallback(
    (event: MouseEvent<HTMLElement>) => {
      const rect = event.currentTarget.getBoundingClientRect()
      return resolveTimelineMinimapIndexFromPointer({
        itemCount: items.length,
        railTop: rect.top,
        railHeight: rect.height,
        pointerY: event.clientY
      })
    },
    [items.length]
  )

  const updateActiveIndexFromPointer = useCallback(
    (event: MouseEvent<HTMLElement>) => setActiveIndex(resolveActiveIndexFromPointer(event)),
    [resolveActiveIndexFromPointer]
  )

  const moveActiveIndex = useCallback(
    (delta: number) =>
      setActiveIndex((current) => Math.max(0, Math.min(items.length - 1, (current ?? 0) + delta))),
    [items.length]
  )

  if (items.length < TIMELINE_MINIMAP_MIN_ITEMS) return null

  const safeBottomInset = Math.max(0, Math.ceil(bottomInset))

  return (
    <div
      className={`cht-minimap${hasPersistentGutter ? ' persistent' : ''}`}
      data-persistent-gutter={hasPersistentGutter ? 'true' : 'false'}
      style={{ bottom: safeBottomInset }}
    >
      <div className="cht-minimap-inner">
        <button
          type="button"
          aria-label={`Jump to message: ${activeItem?.userText ?? 'User message'}`}
          className="cht-minimap-hit"
          style={{
            height: resolveTimelineMinimapHeightStyle(items.length),
            width: resolveTimelineMinimapInteractiveWidth(hitStripWidth, activeItem !== null),
            pointerEvents: hitStripWidth > 0 ? 'auto' : 'none'
          }}
          onBlur={() => setActiveIndex(null)}
          onFocus={() => setActiveIndex((current) => current ?? 0)}
          onMouseLeave={() => setActiveIndex(null)}
          onMouseMove={updateActiveIndexFromPointer}
          onMouseDown={(event) => {
            if (eventTargetsPreview(event.target)) return
            event.preventDefault()
          }}
          onClick={(event) => {
            if (eventTargetsPreview(event.target)) return
            const nextIndex = resolveActiveIndexFromPointer(event)
            const nextItem = nextIndex === null ? null : (items[nextIndex] ?? null)
            if (nextItem) onSelect(nextItem)
            event.currentTarget.blur()
          }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown') {
              event.preventDefault()
              moveActiveIndex(1)
            } else if (event.key === 'ArrowUp') {
              event.preventDefault()
              moveActiveIndex(-1)
            } else if (event.key === 'Home') {
              event.preventDefault()
              setActiveIndex(0)
            } else if (event.key === 'End') {
              event.preventDefault()
              setActiveIndex(items.length - 1)
            } else if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              if (activeItem) onSelect(activeItem)
            }
          }}
        >
          <div className="cht-minimap-line" />
          {items.map((item, index) => {
            const top = `${resolveTimelineMinimapTopPercent(index, items.length)}%`
            const activeDistance =
              resolvedActiveIndex === null ? null : Math.abs(index - resolvedActiveIndex)
            return (
              <span
                aria-hidden="true"
                className={`cht-minimap-tick${
                  activeDistance === 0
                    ? ' d0'
                    : activeDistance === 1
                      ? ' d1'
                      : activeDistance === 2
                        ? ' d2'
                        : ''
                }`}
                data-in-view="false"
                key={item.id}
                ref={(node) => {
                  if (node) stripMap.set(item.id, node)
                  else stripMap.delete(item.id)
                }}
                style={{ top }}
              />
            )
          })}
          {activeItem ? (
            <span
              className="cht-minimap-preview"
              data-minimap-preview
              onMouseMove={(event) => event.stopPropagation()}
              style={{
                top: `${activeTopPercent}%`,
                transform: `translateY(${activeTooltipTranslate})`
              }}
            >
              <span className="cht-minimap-card">
                <span className="cht-minimap-user">{activeItem.userText ?? 'User message'}</span>
                {activeItem.assistantText ? (
                  <span className="cht-minimap-asst">{activeItem.assistantText}</span>
                ) : null}
              </span>
            </span>
          ) : null}
        </button>
      </div>
    </div>
  )
}

function eventTargetsPreview(target: EventTarget): boolean {
  return target instanceof Element && target.closest('[data-minimap-preview]') !== null
}

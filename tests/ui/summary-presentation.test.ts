import { describe, expect, it } from 'vitest'
import {
  initialSummaryPresentation,
  summaryIsVisible,
  summaryMeasurementTarget,
  summaryPresentationReducer
} from '../../src/chat/summaryPresentation'

const reduce = (
  state = initialSummaryPresentation,
  ...actions: Parameters<typeof summaryPresentationReducer>[1][]
) => actions.reduce(summaryPresentationReducer, state)

describe('responsive pinned summary presentation', () => {
  it('measures the stable pane container instead of the padded chat content box', () => {
    const pane = document.createElement('div')
    const chat = document.createElement('div')
    pane.appendChild(chat)

    expect(summaryMeasurementTarget(chat)).toBe(pane)
    expect(summaryMeasurementTarget(pane)).toBe(pane)
  })

  it('pins beside a wide chat, disappears when narrowed, and returns after widening', () => {
    const pinned = reduce(
      initialSummaryPresentation,
      { type: 'resize', width: 1200 },
      { type: 'toggle' }
    )
    expect(pinned).toMatchObject({ rail: true, pinned: true, overlayOpen: false })
    expect(summaryIsVisible(pinned)).toBe(true)

    const compact = reduce(pinned, { type: 'resize', width: 900 })
    expect(compact).toMatchObject({ rail: false, pinned: true, overlayOpen: false })
    expect(summaryIsVisible(compact)).toBe(false)

    const overlay = reduce(compact, { type: 'toggle' })
    expect(overlay).toMatchObject({ rail: false, pinned: true, overlayOpen: true })

    const wideAgain = reduce(overlay, { type: 'resize', width: 1100 })
    expect(wideAgain).toMatchObject({ rail: true, pinned: true, overlayOpen: false })
    expect(summaryIsVisible(wideAgain)).toBe(true)
  })

  it('uses separate close behavior for the rail and overlay', () => {
    const railClosed = reduce(
      initialSummaryPresentation,
      { type: 'resize', width: 1200 },
      { type: 'toggle' },
      { type: 'close' }
    )
    expect(railClosed.pinned).toBe(false)

    const overlayClosed = reduce(initialSummaryPresentation, { type: 'toggle' }, { type: 'close' })
    expect(overlayClosed.overlayOpen).toBe(false)
  })

  it('uses a hysteresis gap so divider dragging does not flicker', () => {
    const rail = reduce(initialSummaryPresentation, { type: 'resize', width: 1040 })
    expect(reduce(rail, { type: 'resize', width: 990 }).rail).toBe(true)
    expect(reduce(rail, { type: 'resize', width: 970 }).rail).toBe(false)

    const compact = reduce(initialSummaryPresentation, { type: 'resize', width: 1000 })
    expect(compact.rail).toBe(false)
    expect(reduce(compact, { type: 'resize', width: 1030 }).rail).toBe(true)
  })
})

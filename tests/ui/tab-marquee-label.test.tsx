import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TabMarqueeLabel } from '../../src/components/TabMarqueeLabel'

afterEach(cleanup)

describe('TabMarqueeLabel', () => {
  it('measures hidden text and configures the sidebar-style hover distance', () => {
    let measure: (() => void) | undefined
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          measure = callback
        }
        observe(): void {}
        disconnect(): void {}
      }
    )
    const { container } = render(<TabMarqueeLabel>Long browser page title</TabMarqueeLabel>)
    const viewport = container.querySelector<HTMLElement>('.workspace-tab-marquee')!
    const text = container.querySelector<HTMLElement>('.workspace-tab-marquee-text')!
    Object.defineProperty(viewport, 'clientWidth', { configurable: true, value: 100 })
    Object.defineProperty(text, 'scrollWidth', { configurable: true, value: 180 })
    measure?.()

    expect(viewport.classList.contains('is-overflowing')).toBe(true)
    expect(viewport.style.getPropertyValue('--workspace-tab-marquee-distance')).toBe('-80px')
    expect(viewport.style.getPropertyValue('--workspace-tab-marquee-duration')).toBe('2720ms')
  })
})

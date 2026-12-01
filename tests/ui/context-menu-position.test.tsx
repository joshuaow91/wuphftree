import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ContextMenu } from '../../src/components/ContextMenu'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('keeps a footer submenu above the bottom edge, including after clicking its hovered trigger', () => {
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(200)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(160)
  vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockReturnValue(100)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement
  ) {
    return {
      bottom: this.classList.contains('ctx-flyout') ? window.innerHeight + 100 : 100,
      right: window.innerWidth,
      top: 600,
      left: 0,
      width: 200,
      height: 200
    } as DOMRect
  })
  render(
    <ContextMenu
      x={100}
      y={100}
      upY={700}
      items={[{ label: 'Stop', submenu: [{ label: 'Stop all' }] }]}
      onClose={vi.fn()}
    />
  )
  const trigger = screen.getByRole('button', { name: 'Stop' })
  fireEvent.mouseEnter(trigger.parentElement!)
  const flyout = document.querySelector('.ctx-flyout') as HTMLElement
  expect(flyout.style.top).toBe('-140px')
  expect(flyout.style.transform).toBe('')
  expect(flyout.classList.contains('left')).toBe(true)
  fireEvent.click(trigger)
  expect(flyout.style.top).toBe('-140px')
  expect(screen.getByRole('button', { name: 'Stop all' })).toBeTruthy()
})

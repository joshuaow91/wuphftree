import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { NotesToggle } from '../../src/obsidian/NotesToggle'
import { shortcuts } from '../../src/lib/shortcuts'

afterEach(cleanup)

it('uses the compact session-header button and the shared Notes action', async () => {
  let changed: (open: boolean) => void = () => {}
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      obsidian: {
        windowOpen: vi.fn().mockResolvedValue(true),
        onWindowChanged: vi.fn((cb) => {
          changed = cb
          return vi.fn()
        })
      }
    }
  })
  const run = vi.spyOn(shortcuts, 'run').mockImplementation(() => {})
  const { unmount } = render(<NotesToggle />)
  const toggle = screen.getByRole('button', { name: 'Toggle Notes' })
  expect(toggle.className).toContain('btn-sm')
  expect(toggle.className).toContain('btn-ghost')
  await waitFor(() => expect(toggle.getAttribute('aria-pressed')).toBe('true'))
  fireEvent.click(toggle)
  expect(run).toHaveBeenCalledWith('toggle-notes')
  act(() => changed(false))
  await waitFor(() => expect(toggle.getAttribute('aria-pressed')).toBe('false'))
  unmount()
})

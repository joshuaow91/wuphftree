import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

const { apply } = vi.hoisted(() => ({ apply: vi.fn() }))
vi.mock('../../src/lib/settingsStore', () => ({
  useSettings: () => ({ themeName: 'SeaShells' })
}))
vi.mock('../../src/themes/themeStore', () => ({ themeStore: { apply } }))
vi.mock('../../src/obsidian/ObsidianTab', () => ({
  ObsidianTab: () => <textarea aria-label="Note content" defaultValue="Existing note" />
}))
vi.mock('../../src/components/Confirm', () => ({ ConfirmHost: () => null }))

import { FloatingNotes } from '../../src/obsidian/FloatingNotes'

afterEach(cleanup)

it('keeps notes editable after outside clicks and Escape, and closes only through its X', async () => {
  const hideWindow = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { obsidian: { hideWindow } }
  })
  render(<FloatingNotes />)
  expect(apply).toHaveBeenCalledWith('SeaShells')
  fireEvent.change(screen.getByRole('textbox', { name: 'Note content' }), {
    target: { value: 'Unsaved edit' }
  })
  fireEvent.keyDown(window, { key: 'Escape' })
  fireEvent.mouseDown(document.body)
  expect(hideWindow).not.toHaveBeenCalled()
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Unsaved edit')
  fireEvent.click(screen.getByRole('button', { name: 'Close Notes' }))
  await waitFor(() => expect(hideWindow).toHaveBeenCalledOnce())
})

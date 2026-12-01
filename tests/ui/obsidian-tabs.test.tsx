import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { confirmDialog } = vi.hoisted(() => ({ confirmDialog: vi.fn() }))

vi.mock('../../src/lib/settingsStore', () => ({
  useSettings: () => ({ obsidianVault: '/vault' }),
  settingsStore: { update: vi.fn() }
}))
vi.mock('../../src/obsidian/WysiwygEditor', () => ({
  WysiwygEditor: ({ doc }: { doc: string }) => <div data-testid="note-editor">{doc}</div>
}))
vi.mock('../../src/components/Confirm', () => ({ confirmDialog }))

import { ObsidianTab } from '../../src/obsidian/ObsidianTab'

describe('Notes workspace tabs', () => {
  let notes: Array<{ path: string; title: string; folder: string }>

  beforeEach(() => {
    notes = [
      { path: '/vault/Notes.md', title: 'Notes', folder: '' },
      { path: '/vault/todo.md', title: 'todo', folder: '' }
    ]
    confirmDialog.mockResolvedValue(true)
    vi.stubGlobal('localStorage', {
      getItem: vi.fn(() => '[]'),
      setItem: vi.fn()
    })
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        obsidian: {
          listNotes: vi.fn(() => Promise.resolve([...notes])),
          readNote: vi.fn((path: string) => Promise.resolve(`content:${path}`)),
          saveNote: vi.fn(),
          createNote: vi.fn((name: string) => {
            const path = `/vault/${name}.md`
            notes.push({ path, title: name, folder: '' })
            return Promise.resolve(path)
          }),
          renameNote: vi.fn((path: string, name: string) => {
            const nextPath = `/vault/${name}.md`
            notes = notes.map((note) =>
              note.path === path ? { ...note, path: nextPath, title: name } : note
            )
            return Promise.resolve(nextPath)
          }),
          deleteNote: vi.fn((path: string) => {
            notes = notes.filter((note) => note.path !== path)
            return Promise.resolve()
          })
        }
      }
    })
  })

  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('renders notes with the shared side-workspace tabs and switches content', async () => {
    render(<ObsidianTab />)

    const notesTab = await screen.findByRole('button', { name: 'Notes' })
    const todoTab = screen.getByRole('button', { name: 'todo' })
    expect(notesTab.closest('.workspace-tab')).not.toBeNull()
    expect(document.querySelector('.obs-note-picker')).toBeNull()
    await waitFor(() => expect(screen.getByTestId('note-editor').textContent).toContain('Notes.md'))

    fireEvent.click(todoTab)
    await waitFor(() => expect(screen.getByTestId('note-editor').textContent).toContain('todo.md'))
    expect(todoTab.getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: 'New note' })).toBeTruthy()
  })

  it('renames a note from the same double-click interaction', async () => {
    render(<ObsidianTab />)
    const notesTab = await screen.findByRole('button', { name: 'Notes' })
    fireEvent.doubleClick(notesTab)
    const input = screen.getByRole('textbox', { name: 'Rename Notes' })
    fireEvent.change(input, { target: { value: 'Reference' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(window.api.obsidian.renameNote).toHaveBeenCalledWith('/vault/Notes.md', 'Reference')
    expect(await screen.findByRole('button', { name: 'Reference' })).toBeTruthy()
  })

  it('creates notes and keeps the add button after the tab row', async () => {
    render(<ObsidianTab />)
    fireEvent.click(await screen.findByRole('button', { name: 'New note' }))
    const input = screen.getByRole('textbox', { name: 'New note name' })
    fireEvent.change(input, { target: { value: 'Ideas' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(await screen.findByRole('button', { name: 'Ideas' })).toBeTruthy()
    expect(window.api.obsidian.createNote).toHaveBeenCalledWith('Ideas')
  })

  it('selects a surviving note when the active note is deleted', async () => {
    render(<ObsidianTab />)
    await screen.findByRole('button', { name: 'Notes' })
    fireEvent.click(screen.getByRole('button', { name: 'Delete Notes' }))
    await waitFor(() =>
      expect(window.api.obsidian.deleteNote).toHaveBeenCalledWith('/vault/Notes.md')
    )
    expect(screen.queryByRole('button', { name: 'Notes' })).toBeNull()
    expect(screen.getByRole('button', { name: 'todo' }).getAttribute('aria-pressed')).toBe('true')
    await waitFor(() => expect(screen.getByTestId('note-editor').textContent).toContain('todo.md'))
  })

  it('keeps a note when deletion is cancelled', async () => {
    confirmDialog.mockResolvedValueOnce(false)
    render(<ObsidianTab />)
    await screen.findByRole('button', { name: 'Notes' })
    fireEvent.click(screen.getByRole('button', { name: 'Delete Notes' }))
    await waitFor(() => expect(confirmDialog).toHaveBeenCalled())
    expect(window.api.obsidian.deleteNote).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Notes' })).toBeTruthy()
  })

  it('shows an empty state after deleting the last note', async () => {
    notes = [{ path: '/vault/Notes.md', title: 'Notes', folder: '' }]
    render(<ObsidianTab />)
    await screen.findByRole('button', { name: 'Notes' })
    fireEvent.click(screen.getByRole('button', { name: 'Delete Notes' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Notes' })).toBeNull())
    expect(screen.getByText(/Select a note/)).toBeTruthy()
  })

  it('reorders once while repeated dragover events remain on the same tab', async () => {
    render(<ObsidianTab />)
    const notesTab = await screen.findByRole('button', { name: 'Notes' })
    const todoTab = screen.getByRole('button', { name: 'todo' })
    const setItem = localStorage.setItem as ReturnType<typeof vi.fn>
    setItem.mockClear()
    const dataTransfer = { effectAllowed: '' }

    fireEvent.dragStart(notesTab.closest('.workspace-tab')!, { dataTransfer })
    fireEvent.dragOver(todoTab.closest('.workspace-tab')!, { dataTransfer })
    fireEvent.dragOver(todoTab.closest('.workspace-tab')!, { dataTransfer })
    fireEvent.dragEnd(notesTab.closest('.workspace-tab')!, { dataTransfer })

    expect(setItem).toHaveBeenCalledTimes(1)
    expect(setItem).toHaveBeenLastCalledWith(
      'harness:obsTabOrder:/vault',
      JSON.stringify(['/vault/todo.md', '/vault/Notes.md'])
    )
  })
})

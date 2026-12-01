import { useEffect, useState } from 'react'
import { IconButton } from '../components/Button'
import { Tooltip } from '../components/Tooltip'
import { shortcuts } from '../lib/shortcuts'

export function NotesToggle() {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!window.api.obsidian.onWindowChanged) return
    const off = window.api.obsidian.onWindowChanged(setOpen)
    void window.api.obsidian.windowOpen().then(setOpen)
    return off
  }, [])
  return (
    <Tooltip tip="Notes (⌘E)">
      <IconButton
        icon="notebook"
        size="sm"
        variant="ghost"
        active={open}
        aria-label="Toggle Notes"
        aria-pressed={open}
        onClick={() => shortcuts.run('toggle-notes')}
      />
    </Tooltip>
  )
}

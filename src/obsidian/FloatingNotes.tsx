import { useEffect } from 'react'
import { Icon } from '../components/Icon'
import { ConfirmHost } from '../components/Confirm'
import { useSettings } from '../lib/settingsStore'
import { themeStore } from '../themes/themeStore'
import { ObsidianTab } from './ObsidianTab'

export function FloatingNotes() {
  const settings = useSettings()
  useEffect(() => {
    if (settings?.themeName) themeStore.apply(settings.themeName)
  }, [settings?.themeName])
  return (
    <section className="floating-notes" aria-label="Notes">
      <header className="floating-notes-header">
        <Icon name="notebookPen" size={16} />
        <span>Notes</span>
        <button
          type="button"
          aria-label="Close Notes"
          onClick={() => void window.api.obsidian.hideWindow()}
        >
          <Icon name="close" size={16} />
        </button>
      </header>
      <div className="floating-notes-content">
        <ObsidianTab />
      </div>
      <ConfirmHost />
    </section>
  )
}

import React from 'react'
import ReactDOM from 'react-dom/client'
import { AppShell } from './app/AppShell'
import { FloatingNotes } from './obsidian/FloatingNotes'
import './styles.css'
import './chat/t3/tailwind.css'

// (The <browser-action-list> custom element is registered from the preload via
// injectBrowserAction — it needs preload-context APIs, not the renderer.)
ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    {window.location.hash === '#notes' ? <FloatingNotes /> : <AppShell />}
  </React.StrictMode>
)

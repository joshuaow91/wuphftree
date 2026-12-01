import { useCallback, useEffect, useRef, useState } from 'react'
import type { AgentProviderId, ProviderAuthStatus, ProviderUpdateStatus } from '@shared/types'
import { ArrowUpCircle } from 'lucide-react'
import { useSuspendBrowserViews } from '../lib/browserViewBus'
import { AgentLogo } from './BrandLogos'
import { Icon } from '../components/Icon'
import { ProviderUsageSection } from './ProviderUsageSection'

export function ProviderStatusBar() {
  const [statuses, setStatuses] = useState<ProviderAuthStatus[]>([])
  const [open, setOpen] = useState<AgentProviderId | null>(null)
  const [busy, setBusy] = useState<AgentProviderId | 'refresh' | null>(null)
  const [message, setMessage] = useState('')
  const [updates, setUpdates] = useState<Partial<Record<AgentProviderId, ProviderUpdateStatus>>>({})
  const [updateBusy, setUpdateBusy] = useState(false)
  const [updateMessage, setUpdateMessage] = useState<Partial<Record<AgentProviderId, string>>>({})
  const root = useRef<HTMLDivElement>(null)
  useSuspendBrowserViews(open !== null)

  const checkUpdate = useCallback(async (id: AgentProviderId, force = false) => {
    try {
      const result = await window.api.agent.checkUpdate(id, force)
      setUpdates((previous) => ({ ...previous, [id]: result }))
    } catch (error) {
      setUpdateMessage((previous) => ({ ...previous, [id]: String(error) }))
    }
  }, [])

  useEffect(() => {
    const check = () => {
      void checkUpdate('claude')
      void checkUpdate('codex')
    }
    check()
    const timer = window.setInterval(check, 6 * 60 * 60_000)
    return () => window.clearInterval(timer)
  }, [checkUpdate])

  const installUpdate = async (id: AgentProviderId) => {
    setUpdateBusy(true)
    setUpdateMessage((previous) => ({
      ...previous,
      [id]: 'Installing update… Existing chats will not be interrupted.'
    }))
    try {
      const result = await window.api.agent.installUpdate(id)
      setUpdates((previous) => ({ ...previous, [id]: result }))
      setUpdateMessage((previous) => ({
        ...previous,
        [id]: result.error
          ? `Installer finished, but verification failed: ${result.error}`
          : result.updateAvailable
            ? 'Installer finished. A newer release is still available; check your installation channel.'
            : id === 'codex'
              ? 'Installed. Restart WUPHFtree when your turns finish to activate the new Codex runtime and model list.'
              : 'Installed for new Claude terminal sessions. WUPHFtree chat uses its bundled Claude SDK, updated with WUPHFtree.'
      }))
    } catch (error) {
      setUpdateMessage((previous) => ({ ...previous, [id]: `Update failed: ${String(error)}` }))
    } finally {
      setUpdateBusy(false)
    }
  }

  const refresh = useCallback(async () => {
    setBusy('refresh')
    try {
      setStatuses(await window.api.agent.authStatus())
    } catch (error) {
      setMessage(`Status check failed: ${String(error)}`)
    } finally {
      setBusy(null)
    }
  }, [])

  useEffect(() => {
    void refresh()
    const timer = window.setInterval(() => void refresh(), 60_000)
    const onFocus = () => void refresh()
    const onPointerDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(null)
    }
    window.addEventListener('focus', onFocus)
    window.addEventListener('pointerdown', onPointerDown)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('pointerdown', onPointerDown)
    }
  }, [refresh])

  const reconnect = async (providerId: AgentProviderId) => {
    setBusy(providerId)
    setMessage('Complete sign-in in the browser window that opens.')
    try {
      const result = await window.api.agent.reauthenticate(providerId)
      setMessage(result.message)
      await refresh()
    } finally {
      setBusy(null)
    }
  }

  const selected = statuses.find((status) => status.providerId === open)
  const update = open ? updates[open] : undefined

  return (
    <div className="provider-status-bar" ref={root}>
      <div className="provider-status-items" aria-label="AI provider authentication">
        {(['claude', 'codex'] as const).map((providerId) => {
          const status = statuses.find((item) => item.providerId === providerId)
          const authenticated = status?.authenticated === true
          return (
            <button
              key={providerId}
              type="button"
              className={`provider-status-item${open === providerId ? ' active' : ''}`}
              onClick={() => {
                setMessage('')
                setOpen((current) => (current === providerId ? null : providerId))
              }}
              aria-expanded={open === providerId}
            >
              <AgentLogo providerId={providerId} size={12} />
              <span>{providerId === 'claude' ? 'Claude' : 'Codex'}</span>
              {updates[providerId]?.updateAvailable && (
                <ArrowUpCircle
                  size={13}
                  className="provider-update-badge"
                  aria-label="Update available"
                />
              )}
              <span
                className={`provider-auth-dot ${status ? (authenticated ? 'ok' : 'error') : 'checking'}`}
                aria-label={
                  status ? (authenticated ? 'Authenticated' : 'Authentication needed') : 'Checking'
                }
              />
            </button>
          )
        })}
      </div>

      <button
        type="button"
        className="provider-status-refresh"
        title="Refresh provider status"
        aria-label="Refresh provider status"
        onClick={() => void refresh()}
        disabled={busy === 'refresh'}
      >
        <Icon name="refresh" size={12} />
      </button>

      {open && (
        <div
          className="provider-status-popover"
          role="dialog"
          aria-label={`${selected?.label || open} status and updates`}
          onKeyDown={(event) => {
            if (event.key === 'Escape') setOpen(null)
          }}
        >
          <div className="provider-status-popover-head">
            <AgentLogo providerId={open} size={18} />
            <div>
              <strong>{selected?.label || (open === 'claude' ? 'Claude' : 'Codex')}</strong>
              <span>{selected?.authenticated ? 'Authenticated' : 'Authentication required'}</span>
            </div>
          </div>
          <p>{message || selected?.detail || 'Checking authentication…'}</p>
          <div className="provider-status-actions">
            <button type="button" onClick={() => void refresh()} disabled={busy !== null}>
              Refresh
            </button>
            <button
              type="button"
              className="primary"
              onClick={() => void reconnect(open)}
              disabled={busy !== null}
            >
              {busy === open ? 'Signing in…' : 'Reauthenticate'}
            </button>
          </div>
          <ProviderUsageSection key={open} providerId={open} />
          <section className="provider-update-section" aria-label="CLI updates">
            <strong>CLI updates</strong>
            <p>
              Installed: {update?.installedVersion || 'Unknown'} · Latest:{' '}
              {update?.latestVersion || 'Unknown'}
            </p>
            {update?.executable && <p className="provider-executable">{update.executable}</p>}
            {open === 'claude' && (
              <p>Claude chat uses WUPHFtree’s bundled SDK; this updates the terminal CLI.</p>
            )}
            <p role="status">
              {updateMessage[open] ||
                update?.error ||
                (update
                  ? update.updateAvailable
                    ? 'Update available'
                    : 'No newer stable CLI release found'
                  : 'Checking for updates…')}
            </p>
            <div className="provider-status-actions">
              <button
                type="button"
                disabled={updateBusy}
                onClick={async () => {
                  setUpdateBusy(true)
                  setUpdateMessage((previous) => ({ ...previous, [open]: '' }))
                  try {
                    await checkUpdate(open, true)
                  } finally {
                    setUpdateBusy(false)
                  }
                }}
              >
                Check for updates
              </button>
              <button
                type="button"
                disabled={updateBusy || !update?.canUpdate || !update.updateAvailable}
                onClick={() => void installUpdate(open)}
              >
                {updateBusy ? 'Working…' : 'Install update'}
              </button>
            </div>
            {update && !update.canUpdate && (
              <p>Use the original installer for this installation.</p>
            )}
          </section>
        </div>
      )}
    </div>
  )
}

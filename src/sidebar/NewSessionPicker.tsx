import { useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from '../components/Icon'
import { alertDialog } from '../components/Confirm'
import { useRepos } from './useRepos'
import type { AgentProviderId, Repo } from '@shared/types'
import { settingsStore } from '../lib/settingsStore'
import { ProviderSelector } from '../components/ProviderSelector'
import { loadRepoPins, toggledRepoPins } from './repoPins'
import { useSuspendBrowserViews } from '../lib/browserViewBus'

function displayRepo(name: string): string {
  return name === 'wuphftree' ? 'example_wuphftree' : name
}

// New session. Picking repos BINDS the session to a feature branch (a worktree per repo
// cut off origin/<default> + a SessionBinding), so its diff/logs/browser are
// authoritative. Star a repo to pin your favorites to the top (shared with every repo
// picker). New Chat always
// starts bound (example_server by default); Quick Chat owns the scratch-session path.
// The picker only
// collects intent — the caller (TerminalsTab) decides where the session lands (a new
// window vs a split).
export function NewSessionPicker({
  onSubmit,
  onClose
}: {
  onSubmit: (r: { name: string; repos: string[]; providerId: AgentProviderId }) => Promise<void>
  onClose: () => void
}) {
  useSuspendBrowserViews()
  const { repos } = useRepos()
  const [selected, setSelected] = useState<Set<string>>(() => new Set(['example_server']))
  const [pinned, setPinned] = useState<string[]>(loadRepoPins)
  const [name, setName] = useState('')
  const [repoQuery, setRepoQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const [providerId, setProviderId] = useState<AgentProviderId>(() =>
    settingsStore.get()?.agent === 'codex' ? 'codex' : 'claude'
  )

  const isPinned = (n: string): boolean => pinned.includes(n)
  const toggle = (n: string): void =>
    setSelected((prev) => {
      const s = new Set(prev)
      if (s.has(n)) s.delete(n)
      else s.add(n)
      return s
    })
  const toggleStar = (n: string): void => setPinned((prev) => toggledRepoPins(prev, n))

  // Pinned repos first (in pin order), then the rest alphabetically.
  const ordered = useMemo(() => {
    const pins = pinned.map((n) => repos.find((r) => r.name === n)).filter((r): r is Repo => !!r)
    const rest = repos
      .filter((r) => !pinned.includes(r.name))
      .sort((a, b) => a.name.localeCompare(b.name))
    const query = repoQuery.trim().toLowerCase()
    return [...pins, ...rest].filter((repo) => displayRepo(repo.name).toLowerCase().includes(query))
  }, [repos, pinned, repoQuery])

  const submit = async (): Promise<void> => {
    if (busy || selected.size === 0) return
    setBusy(true)
    try {
      await onSubmit({ name: name.trim(), repos: [...selected], providerId })
      onClose()
    } catch (e) {
      void alertDialog('Could not start the session', e instanceof Error ? e.message : String(e))
      setBusy(false)
    }
  }

  return createPortal(
    <div className="cf-scrim" onMouseDown={onClose}>
      <div className="cf nsp-modal" onMouseDown={(e) => e.stopPropagation()}>
        <div className="nsp-header">
          <div className="nsp-header-icon">
            <Icon name="edit" size={17} />
          </div>
          <div>
            <div className="cf-title">New chat</div>
            <div className="nsp-subtitle">Choose an agent and the repos it can work across.</div>
          </div>
        </div>
        <div className="nsp-section">
          <label className="nsp-section-label">Agent</label>
          <ProviderSelector value={providerId} onChange={setProviderId} />
        </div>
        <div className="nsp-section">
          <label className="nsp-section-label">
            Name <span>optional</span>
          </label>
          <input
            autoFocus
            className="nsp-name-input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="AI-generated after your first message"
            onKeyDown={(e) => {
              if (e.key === 'Enter') void submit()
            }}
          />
        </div>
        <div className="nsp-section nsp-repo-section">
          <div className="nsp-section-heading">
            <label className="nsp-section-label">Repositories</label>
            <span>{selected.size} selected</span>
          </div>
          <div className="repo-picker-search">
            <Icon name="search" size={14} />
            <input
              value={repoQuery}
              onChange={(e) => setRepoQuery(e.target.value)}
              placeholder="Find a repository…"
            />
          </div>
          <div className="nsp-repos">
            {ordered.map((r) => (
              <div
                key={r.name}
                className={`nsp-repo${selected.has(r.name) ? ' sel' : ''}`}
                onClick={() => toggle(r.name)}
              >
                <span className="nsp-check">
                  <Icon name="check" size={11} />
                </span>
                <span className="nsp-name">{displayRepo(r.name)}</span>
                <button
                  className={`nsp-star${isPinned(r.name) ? ' on' : ''}`}
                  title={isPinned(r.name) ? 'Unpin' : 'Pin to top'}
                  onClick={(e) => {
                    e.stopPropagation()
                    toggleStar(r.name)
                  }}
                >
                  <Icon name="pin" size={13} />
                </button>
              </div>
            ))}
          </div>
        </div>
        <div className="cf-actions">
          <button className="cf-btn" onClick={onClose}>
            Cancel
          </button>
          <button
            className="cf-btn primary"
            disabled={busy || selected.size === 0}
            onClick={() => void submit()}
          >
            {busy ? 'Starting…' : 'Start chat'}
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}

import { useEffect, useState } from 'react'
import type { AppSettings, WorktreeCleanupStatus } from '@shared/types'
import { settingsStore, useSettings } from '../lib/settingsStore'

export function WorktreeSettings() {
  const settings = useSettings()
  const supported = typeof window.api?.worktree?.cleanupStatus === 'function'
  const [status, setStatus] = useState<WorktreeCleanupStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const refresh = (): void => {
    if (!window.api?.worktree?.cleanupStatus) return
    void window.api.worktree
      .cleanupStatus()
      .then(setStatus)
      .catch(() => setStatus(null))
  }
  useEffect(refresh, [])

  const run = async (): Promise<void> => {
    if (!supported) return
    setBusy(true)
    try {
      await window.api.worktree.cleanupRun()
      refresh()
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="settings-section">
      <div className="settings-label">Worktrees</div>
      <div className="settings-row">
        <span>
          {status?.worktrees ?? '…'} worktrees across {status?.bindings ?? '…'} session bindings
          <small>
            Cleanup runs only when Git, GitHub, and the filesystem all prove the work is safe.
          </small>
        </span>
        <button className="tbtn" disabled={busy || !supported} onClick={() => void run()}>
          {!supported ? 'Restart to enable' : 'Clean safe now'}
        </button>
      </div>
      {busy && (
        <div className="settings-cleanup-progress" role="status" aria-live="polite">
          <span aria-hidden="true" />
          Checking inactive sessions, Git state, and pull requests…
        </div>
      )}
      {status && (
        <div className="settings-worktree-groups">
          {(['active', 'archived', 'unbound'] as const).map((group) => {
            const rows = status.entries.filter((entry) => entry.group === group)
            return (
              <details key={group} open={group !== 'active'}>
                <summary>
                  <span>{group[0].toUpperCase() + group.slice(1)}</span>
                  <span>{rows.length}</span>
                </summary>
                {rows.length ? (
                  rows.map((entry) => (
                    <div className="settings-worktree-row" key={entry.path} title={entry.path}>
                      <span>{entry.repo}</span>
                      <code>{entry.branch ?? 'detached'}</code>
                      <small>
                        {entry.sessionId ? entry.sessionId.slice(0, 8) : 'No session binding'}
                      </small>
                    </div>
                  ))
                ) : (
                  <p>None</p>
                )}
              </details>
            )
          })}
        </div>
      )}
      <div className="settings-label" style={{ marginTop: 12 }}>
        Automatic cleanup
      </div>
      <div className="settings-seg">
        {(['off', 'daily', 'weekly'] as const).map((interval) => (
          <button
            key={interval}
            className={`settings-seg-btn${settings?.autoCleanupWorktrees === interval ? ' on' : ''}`}
            onClick={() =>
              void settingsStore.update({
                autoCleanupWorktrees: interval as AppSettings['autoCleanupWorktrees']
              })
            }
          >
            {interval[0].toUpperCase() + interval.slice(1)}
          </button>
        ))}
      </div>
      {status?.lastRunAt ? (
        <p className="settings-hint">
          Last checked {new Date(status.lastRunAt).toLocaleString()}.
          {status.results.length
            ? ` ${status.results.filter((result) => result.status === 'cleaned').length} cleaned; ${status.results.filter((result) => result.status !== 'cleaned').length} left alone.`
            : ' Nothing eligible was found.'}
        </p>
      ) : (
        <p className="settings-hint">Automatic cleanup is off by default.</p>
      )}
      {status?.results.some((result) => result.status !== 'cleaned') && (
        <details className="settings-cleanup-details">
          <summary>Left alone</summary>
          {status.results
            .filter((result) => result.status !== 'cleaned')
            .map((result) => (
              <div key={result.sessionId}>
                <code>{result.branch ?? result.sessionId.slice(0, 8)}</code> — {result.detail}
              </div>
            ))}
        </details>
      )}
    </section>
  )
}

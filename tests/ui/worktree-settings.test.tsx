import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/lib/settingsStore', () => ({
  settingsStore: { update: vi.fn() },
  useSettings: () => ({ autoCleanupWorktrees: 'off' })
}))

import { WorktreeSettings } from '../../src/settings/WorktreeSettings'

describe('worktree settings', () => {
  afterEach(cleanup)
  beforeEach(() => {
    let finish!: () => void
    const cleanupRun = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve
        })
    )
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        worktree: {
          cleanupStatus: vi.fn(async () => ({
            interval: 'off',
            lastRunAt: null,
            running: false,
            bindings: 2,
            worktrees: 3,
            entries: [
              {
                repo: 'active-repo',
                path: '/active',
                branch: 'feature/active',
                sessionId: 'active-session',
                group: 'active'
              },
              {
                repo: 'archived-repo',
                path: '/archived',
                branch: 'feature/done',
                sessionId: 'archived-session',
                group: 'archived'
              },
              {
                repo: 'orphan-repo',
                path: '/orphan',
                branch: 'feature/orphan',
                sessionId: null,
                group: 'unbound'
              }
            ],
            results: []
          })),
          cleanupRun
        }
      }
    })
    Object.assign(window, { finishCleanup: finish })
  })

  it('shows progress for the full cleanup operation', () => {
    render(<WorktreeSettings />)
    fireEvent.click(screen.getByRole('button', { name: 'Clean safe now' }))

    expect(screen.getByRole('status').textContent).toContain('Checking inactive sessions')
    expect(screen.getByRole('button', { name: 'Clean safe now' }).hasAttribute('disabled')).toBe(
      true
    )
  })

  it('shows active, archived, and unbound worktrees separately', async () => {
    render(<WorktreeSettings />)

    await waitFor(() => expect(screen.getByText('archived-repo')).toBeTruthy())
    expect(screen.getByText('Active')).toBeTruthy()
    expect(screen.getByText('Archived')).toBeTruthy()
    expect(screen.getByText('Unbound')).toBeTruthy()
    expect(screen.getByText('orphan-repo')).toBeTruthy()
  })
})

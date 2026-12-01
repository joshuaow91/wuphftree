import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/sidebar/featureActions', () => ({
  displayRepo: (name: string) => name,
  editorForRepo: () => 'VS Code',
  shortRepo: (name: string) => name,
  WORKOS_REPOS: new Set<string>()
}))

import { SessionFooter } from '../../src/panes/SessionFooter'

describe('SessionFooter previews', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        sessionBinding: {
          ensure: vi.fn().mockResolvedValue({
            branch: 'feature/test',
            worktrees: {
              example_server: '/repo/server',
              example_dashboard: '/repo/dashboard'
            }
          })
        },
        devstack: {
          state: vi.fn().mockResolvedValue([
            { repo: 'example_form', cwd: '/another-session/form', running: true, ready: true },
            {
              repo: 'example_server',
              cwd: '/repo/server',
              running: true,
              ready: true,
              profile: 'prod',
              workos: 'prod',
              mongo: 'prod'
            },
            {
              repo: 'example_dashboard',
              cwd: '/repo/dashboard',
              running: true,
              ready: true,
              browserUrl: 'http://wt-1.localhost:7420'
            }
          ]),
          onStatus: vi.fn(() => vi.fn()),
          activate: vi.fn().mockResolvedValue([]),
          stop: vi.fn().mockResolvedValue([])
        },
        system: { openExternal: vi.fn().mockResolvedValue(undefined) },
        github: { myPRsAll: vi.fn().mockResolvedValue([]) }
      }
    })
  })

  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('groups open, restart and stop actions and preserves restart environments', async () => {
    const onPreview = vi.fn()
    render(
      <SessionFooter
        sessionId="session-1"
        providerId="codex"
        cwd="/repo"
        repos={[]}
        onPreview={onPreview}
      />
    )
    const openMenu = async (name: string) => {
      fireEvent.click(await screen.findByRole('button', { name: '2 running' }))
      fireEvent.click(screen.getByRole('button', { name, exact: true }))
    }
    await openMenu('Restart')
    fireEvent.click(screen.getByRole('button', { name: 'Restart example_server' }))
    await waitFor(() =>
      expect(window.api.devstack.activate).toHaveBeenCalledWith('example_server', '/repo/server', {
        profile: 'prod',
        workos: 'prod',
        mongo: 'prod'
      })
    )
    expect(window.api.devstack.activate).toHaveBeenCalledTimes(1)
    await openMenu('Restart')
    fireEvent.click(screen.getByRole('button', { name: 'Restart all' }))
    await waitFor(() => expect(window.api.devstack.activate).toHaveBeenCalledTimes(3))
    await openMenu('Stop')
    fireEvent.click(screen.getByRole('button', { name: 'Stop example_dashboard' }))
    expect(window.api.devstack.stop).toHaveBeenCalledWith('/repo/dashboard')
    expect(window.api.devstack.stop).toHaveBeenCalledTimes(1)
    await openMenu('Stop')
    fireEvent.click(screen.getByRole('button', { name: 'Stop all' }))
    expect(window.api.devstack.stop).toHaveBeenCalledTimes(3)
    await openMenu('Open in WUPHFtree')
    fireEvent.click(
      within(document.querySelector('.ctx-flyout') as HTMLElement).getByRole('button', {
        name: 'example_dashboard',
        exact: true
      })
    )
    expect(onPreview).toHaveBeenCalledWith('http://wt-1.localhost:7420')
    await openMenu('Open externally')
    fireEvent.click(
      within(document.querySelector('.ctx-flyout') as HTMLElement).getByRole('button', {
        name: 'example_dashboard',
        exact: true
      })
    )
    expect(window.api.system.openExternal).toHaveBeenCalledWith('http://wt-1.localhost:7420')
  })

  it('opens the running web app instead of a backend process without a URL', async () => {
    const onPreview = vi.fn()
    render(
      <SessionFooter
        sessionId="session-1"
        providerId="codex"
        cwd="/repo"
        repos={[]}
        onPreview={onPreview}
      />
    )

    const preview = await screen.findByRole('button', { name: 'Preview in WUPHFtree' })
    await waitFor(() => expect((preview as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(preview)

    expect(onPreview).toHaveBeenCalledWith('http://wt-1.localhost:7420')
  })

  it('shows startup progress and disables preview until the bound backend is ready', async () => {
    window.api.devstack.state = vi.fn().mockResolvedValue([
      { repo: 'example_server', cwd: '/repo/server', running: true, ready: false },
      {
        repo: 'example_dashboard',
        cwd: '/repo/dashboard',
        running: true,
        ready: true,
        browserUrl: 'http://wt-1.localhost:7420'
      }
    ])
    render(
      <SessionFooter
        sessionId="session-1"
        providerId="codex"
        cwd="/repo"
        repos={[]}
        onPreview={vi.fn()}
      />
    )

    expect(await screen.findByText('Starting servers…')).toBeTruthy()
    expect(
      (screen.getByRole('button', { name: 'Preview in WUPHFtree' }) as HTMLButtonElement).disabled
    ).toBe(true)
  })
})

import React from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ProviderStatusBar } from '../../src/app/ProviderStatusBar'
import { browserViewBus } from '../../src/lib/browserViewBus'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('shows updates separately from authentication and preserves the update progress through auth refresh', async () => {
  const checkUpdate = vi.fn(async (providerId) => ({
    providerId,
    installedVersion: '0.153.4',
    latestVersion: '0.159.2',
    updateAvailable: providerId === 'codex',
    canUpdate: true,
    executable: '/bin/codex',
    checkedAt: 1
  }))
  let finish!: (result: unknown) => void
  const installUpdate = vi.fn(
    () =>
      new Promise((resolve) => {
        finish = resolve
      })
  )
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      agent: {
        usage: vi.fn(async () => ({ checkedAt: Date.now(), windows: [], resets: null })),
        checkUpdate,
        installUpdate,
        authStatus: vi.fn(async () => [
          { providerId: 'codex', label: 'Codex', authenticated: true, detail: 'Signed in' }
        ])
      }
    }
  })
  render(<ProviderStatusBar />)
  await screen.findByLabelText('Update available')
  expect(screen.getByLabelText('Authenticated')).toBeTruthy()
  fireEvent.click(screen.getByText('Codex'))
  expect(browserViewBus.isSuspended()).toBe(true)
  fireEvent.click(screen.getByText('Install update'))
  expect((screen.getByText('Working…') as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(screen.getByText('Refresh'))
  await waitFor(() => expect(installUpdate).toHaveBeenCalledTimes(1))
  expect((screen.getByText('Working…') as HTMLButtonElement).disabled).toBe(true)
  finish({
    providerId: 'codex',
    installedVersion: '0.159.2',
    latestVersion: '0.159.2',
    updateAvailable: false,
    canUpdate: true
  })
  await screen.findByText(/Restart WUPHFtree when your turns finish/)
  expect(screen.queryByLabelText('Update available')).toBeNull()
  fireEvent.click(screen.getByText('Check for updates'))
  await waitFor(() => expect(checkUpdate).toHaveBeenCalledWith('codex', true))
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
  expect(browserViewBus.isSuspended()).toBe(false)
})

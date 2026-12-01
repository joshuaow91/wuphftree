import React from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, act } from '@testing-library/react'
import { ProviderUsageSection } from '../../src/app/ProviderUsageSection'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})
function api(value: unknown) {
  const usage = vi.fn().mockResolvedValue(value)
  const consumeCodexReset = vi.fn().mockResolvedValue('reset')
  const openExternal = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { agent: { usage, consumeCodexReset }, system: { openExternal } }
  })
  return { usage, consumeCodexReset, openExternal }
}
const snapshot = {
  checkedAt: Date.now(),
  windows: [{ label: 'Weekly', usedPercent: 35, resetsAt: Date.now() + 86400000 }],
  resets: { availableCount: 1, credits: [] }
}

it('shows real usage and refreshes after an explicitly requested reset', async () => {
  const mocks = api(snapshot)
  render(<ProviderUsageSection providerId="codex" />)
  await screen.findByText('35% used')
  expect(mocks.consumeCodexReset).not.toHaveBeenCalled()
  expect(screen.getByRole('progressbar').getAttribute('value')).toBe('35')
  fireEvent.click(screen.getByText('Use a reset…'))
  await screen.findByText('Reset used.')
  await waitFor(() => expect(mocks.usage).toHaveBeenCalledTimes(2))
})

it('never displays missing usage as zero and sends Claude resets to the official settings page', async () => {
  const mocks = api({
    ...snapshot,
    windows: [{ ...snapshot.windows[0], usedPercent: null }],
    resets: null
  })
  render(<ProviderUsageSection providerId="claude" />)
  await screen.findByText('Unavailable')
  expect(screen.queryByRole('progressbar')).toBeNull()
  fireEvent.click(screen.getByText('Open Claude Usage'))
  expect(mocks.openExternal).toHaveBeenCalledWith('https://claude.ai/settings/usage')
})

it('polls only while mounted and labels stale readings on failure', async () => {
  vi.useFakeTimers()
  const mocks = api(snapshot)
  const view = render(<ProviderUsageSection providerId="codex" />)
  await act(async () => {})
  mocks.usage.mockRejectedValue(new Error('offline'))
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000)
  })
  expect(screen.getByRole('alert').textContent).toContain('last successful reading')
  view.unmount()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000)
  })
  expect(mocks.usage).toHaveBeenCalledTimes(2)
})

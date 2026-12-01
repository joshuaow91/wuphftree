import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ update: vi.fn() }))

vi.mock('../../src/lib/settingsStore', () => ({
  followUpQueueModes: ['steer', 'queue'],
  settingsStore: { update: mocks.update },
  useSettings: () => ({
    uiFontSize: 13,
    codeFontSize: 12,
    fontSmoothing: true,
    followUpQueueMode: 'steer'
  })
}))
vi.mock('../../src/settings/AgentPicker', () => ({ AgentPicker: () => null }))
vi.mock('../../src/settings/RateLimitMeter', () => ({ RateLimitMeter: () => null }))
vi.mock('../../src/settings/AutoUpdateSettings', () => ({ AutoUpdateSettings: () => null }))
vi.mock('../../src/settings/DatadogSettings', () => ({ DatadogSettings: () => null }))
vi.mock('../../src/settings/MongoSettings', () => ({ MongoSettings: () => null }))
vi.mock('../../src/pet/PetPreview', () => ({ PetPreview: () => null }))
vi.mock('../../src/pet/sprites', () => ({ PETS: [] }))

import { SettingsTab } from '../../src/settings/SettingsTab'

describe('typography settings', () => {
  beforeEach(() => {
    cleanup()
    mocks.update.mockReset()
  })

  it('persists UI size, code size, and font smoothing changes', () => {
    render(<SettingsTab />)

    fireEvent.change(screen.getByLabelText(/UI font size/), { target: { value: '16' } })
    fireEvent.change(screen.getByLabelText(/Code font size/), { target: { value: '14' } })
    fireEvent.click(screen.getByLabelText(/Font smoothing/))

    expect(mocks.update).toHaveBeenNthCalledWith(1, { uiFontSize: 16 })
    expect(mocks.update).toHaveBeenNthCalledWith(2, { codeFontSize: 14 })
    expect(mocks.update).toHaveBeenNthCalledWith(3, { fontSmoothing: false })
  })

  it('persists the Codex follow-up behavior', () => {
    render(<SettingsTab />)

    fireEvent.click(screen.getByRole('button', { name: 'Queue' }))

    expect(mocks.update).toHaveBeenCalledWith({ followUpQueueMode: 'queue' })
  })

  it('opens safely before the worktree preload bridge is installed', () => {
    render(<SettingsTab />)

    expect(screen.getByRole('button', { name: 'Restart to enable' }).hasAttribute('disabled')).toBe(
      true
    )
  })
})

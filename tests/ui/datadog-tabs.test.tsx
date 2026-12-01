import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/lib/settingsStore', () => ({
  useSettings: () => ({ ddSite: 'datadoghq.com' })
}))
vi.mock('../../src/panes/BrowserView', () => ({
  BrowserView: ({
    viewId,
    onActivate
  }: {
    viewId: string
    onActivate?: (webContentsId: number) => void
  }) => <button onClick={() => onActivate?.(101)}>Activate {viewId}</button>
}))

import { DatadogTab } from '../../src/datadog/DatadogTab'
import { browserRouter } from '../../src/lib/browserRouter'

describe('Datadog tabs', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        datadog: { listDashboards: vi.fn().mockResolvedValue([]) },
        browserView: { destroy: vi.fn().mockResolvedValue(undefined) }
      }
    })
  })
  afterEach(cleanup)

  it('opens a Datadog target-blank link in the shared tab strip', () => {
    render(<DatadogTab />)

    fireEvent.click(screen.getByRole('button', { name: 'RUM' }))
    fireEvent.click(screen.getByRole('button', { name: 'Activate datadog-rum' }))
    act(() => browserRouter.dispatch('https://app.datadoghq.com/rum/session/1', 101))

    expect(screen.getByRole('button', { name: 'Datadog' }).getAttribute('aria-pressed')).toBe(
      'true'
    )

    fireEvent.click(screen.getByRole('button', { name: 'Close Datadog' }))

    expect(screen.getByRole('button', { name: 'RUM' }).getAttribute('aria-pressed')).toBe('true')
  })
})

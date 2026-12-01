import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { NewSessionPicker } from '../../src/sidebar/NewSessionPicker'
import { browserViewBus } from '../../src/lib/browserViewBus'

vi.mock('../../src/sidebar/useRepos', () => ({ useRepos: () => ({ repos: [] }) }))
vi.mock('../../src/lib/settingsStore', () => ({ settingsStore: { get: () => null } }))
vi.mock('../../src/sidebar/repoPins', () => ({
  loadRepoPins: () => [],
  toggledRepoPins: () => []
}))
vi.mock('../../src/components/ProviderSelector', () => ({ ProviderSelector: () => null }))

afterEach(cleanup)

it('suspends native browsers while New Chat is open and restores them on close', () => {
  const listener = vi.fn()
  const unsubscribe = browserViewBus.subscribe(listener)
  try {
    const { unmount } = render(<NewSessionPicker onSubmit={vi.fn()} onClose={vi.fn()} />)
    expect(browserViewBus.isSuspended()).toBe(true)
    expect(listener).toHaveBeenLastCalledWith(true)
    unmount()
    expect(browserViewBus.isSuspended()).toBe(false)
    expect(listener).toHaveBeenLastCalledWith(false)
  } finally {
    unsubscribe()
  }
})

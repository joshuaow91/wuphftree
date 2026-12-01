import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { Icon } from '../../src/components/Icon'
import { WorkspaceTab } from '../../src/components/WorkspaceTab'

describe('WorkspaceTab', () => {
  it('uses the same chrome and interactions for every workspace kind', () => {
    const onSelect = vi.fn()
    const onClose = vi.fn()
    const { container } = render(
      <WorkspaceTab
        active
        title="Dashboard"
        closeLabel="Close Dashboard"
        icon={<Icon name="globe" size={14} />}
        onSelect={onSelect}
        onClose={onClose}
      >
        Dashboard
      </WorkspaceTab>
    )

    const tab = container.querySelector('.workspace-tab')
    expect(tab?.classList.contains('is-active')).toBe(true)
    expect(tab?.querySelector('.workspace-tab-marquee')?.textContent).toBe('Dashboard')
    fireEvent.click(screen.getByRole('button', { name: 'Dashboard', pressed: true }))
    fireEvent.click(screen.getByRole('button', { name: 'Close Dashboard' }))
    expect(onSelect).toHaveBeenCalledOnce()
    expect(onClose).toHaveBeenCalledOnce()
  })
})

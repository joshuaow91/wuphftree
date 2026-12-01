import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/panes/MyPRsDockPanel', () => ({
  MyPRsDockPanel: () => <div>Pull request content</div>
}))
vi.mock('../../src/github/IssuesTab', () => ({ IssuesTab: () => <div>Issue content</div> }))
vi.mock('../../src/github/SprintTab', () => ({ SprintTab: () => <div>Sprint content</div> }))
vi.mock('../../src/github/StatsDockPanel', () => ({
  StatsDockPanel: () => <div>Analytics content</div>
}))

import { GitHubTab } from '../../src/github/GitHubTab'

afterEach(cleanup)

describe('GitHub hub', () => {
  it('keeps each GitHub workflow in an icon-labelled tab', () => {
    render(<GitHubTab />)

    const tabs = screen.getByRole('navigation', { name: 'GitHub sections' })
    expect(tabs.querySelectorAll('button svg')).toHaveLength(4)
    expect([...tabs.querySelectorAll('button')].map((button) => button.textContent)).toEqual([
      'Pull requests',
      'Issues',
      'Sprint board',
      'Analytics'
    ])

    fireEvent.click(screen.getByRole('button', { name: 'Sprint board' }))
    expect(screen.getByText('Sprint content')).toBeTruthy()
  })
})

import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/github/IssuesBoard', () => ({
  IssuesBoard: ({ owner, assignee }: { owner: string; assignee: string }) => (
    <div>{`${owner}:${assignee}`}</div>
  )
}))

import { SprintTab } from '../../src/github/SprintTab'

describe('SprintTab', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: { github: { stats: vi.fn().mockResolvedValue({ login: 'example-user' }) } }
    })
  })
  afterEach(cleanup)

  it('shows only work assigned to the authenticated GitHub user', async () => {
    render(<SprintTab />)
    await waitFor(() => expect(screen.getByText('example-org:example-user')).toBeTruthy())
  })
})

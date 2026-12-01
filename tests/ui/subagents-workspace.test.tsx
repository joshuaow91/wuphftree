import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CodexSubagent } from '../../shared/types'
import { SubagentsWorkspace } from '../../src/panes/SubagentsWorkspace'

const agents: CodexSubagent[] = [
  {
    sessionId: 'child-active',
    parentSessionId: 'parent',
    name: 'Parity Review',
    nickname: 'Darwin',
    cwd: '/repo',
    startedAt: '2026-08-27T12:00:00Z',
    lastActivityAt: '2026-08-27T12:00:17Z',
    status: 'working',
    note: 'Checking the workspace'
  },
  {
    sessionId: 'child-done',
    parentSessionId: 'parent',
    name: 'Unified Tabs Review',
    nickname: 'Euler',
    cwd: '/repo',
    startedAt: '2026-08-27T11:00:00Z',
    lastActivityAt: '2026-08-27T11:02:10Z',
    status: 'done',
    note: 'No remaining findings.'
  }
]

describe('SubagentsWorkspace', () => {
  afterEach(cleanup)
  beforeEach(() => {
    window.api = {
      claude: {
        sessionTranscript: vi.fn().mockResolvedValue([
          {
            role: 'codex_item',
            item: { type: 'agentMessage', id: 'm1', text: 'Review complete.' }
          }
        ])
      }
    } as unknown as typeof window.api
  })

  it('groups agents and opens a child history with a back path', async () => {
    render(<SubagentsWorkspace agents={agents} />)
    expect(screen.getByText('Active · 1')).toBeTruthy()
    expect(screen.getByText('Done · 1')).toBeTruthy()

    fireEvent.click(screen.getByText('Unified Tabs Review'))
    await waitFor(() => expect(screen.getByText('Review complete.')).toBeTruthy())
    expect(window.api.claude.sessionTranscript).toHaveBeenCalledWith('child-done', 'codex')

    fireEvent.click(screen.getByRole('button', { name: 'Back to subagents' }))
    expect(screen.getByText('Active · 1')).toBeTruthy()
  })

  it('shows transcript loading failures without leaving an unhandled rejection', async () => {
    vi.mocked(window.api.claude.sessionTranscript).mockRejectedValueOnce(new Error('Thread gone'))
    render(<SubagentsWorkspace agents={agents} />)
    fireEvent.click(screen.getByText('Parity Review'))
    await waitFor(() =>
      expect(screen.getByText('Could not load history: Thread gone')).toBeTruthy()
    )
  })
})

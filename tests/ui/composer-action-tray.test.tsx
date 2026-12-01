import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ComposerActionTray } from '../../src/chat/ComposerActionTray'
import { artifactBus } from '../../src/lib/artifactBus'
import { diffBus } from '../../src/lib/diffBus'

vi.mock('../../src/panes/ReviewChip', () => ({ ReviewChip: () => null }))

describe('ComposerActionTray', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('shows tasks and opens a changed file in the side workspace', () => {
    const open = vi.spyOn(diffBus, 'openTab').mockImplementation(() => undefined)
    render(
      <ComposerActionTray
        tasks={[{ key: '1', id: 1, subject: 'Implement toolbar', status: 'completed' }]}
        artifacts={[]}
        summaries={{
          turn: {
            turnId: 'turn',
            files: [
              {
                path: '/repo/src/App.tsx',
                repo: '/repo',
                status: 'M',
                additions: 4,
                deletions: 1,
                binary: false
              }
            ]
          }
        }}
        workEntries={[]}
        sessionId="session"
        cwd="/repo"
        providerId="codex"
        onInject={vi.fn()}
      />
    )

    expect(screen.getByRole('button', { name: 'Tasks 1 of 1' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'App.tsx' }))
    expect(open).toHaveBeenCalledWith('', '/repo/src/App.tsx', {
      key: 'session',
      turnId: 'turn',
      cwd: '/repo'
    })
  })

  it('opens live file changes from their parent directory', () => {
    const open = vi.spyOn(diffBus, 'openTab').mockImplementation(() => undefined)
    render(
      <ComposerActionTray
        tasks={[]}
        artifacts={[]}
        summaries={{}}
        workEntries={[
          {
            id: 'edit',
            createdAt: '2026-08-28T00:00:00Z',
            label: 'Edit',
            changedFiles: ['/repo/src/App.tsx'],
            tone: 'tool'
          }
        ]}
        sessionId="session"
        cwd="/feature"
        providerId="codex"
        onInject={vi.fn()}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'App.tsx' }))
    expect(open).toHaveBeenCalledWith('/repo/src', '/repo/src/App.tsx', {
      key: 'session',
      turnId: '',
      cwd: '/feature'
    })
  })

  it('opens each output in the side workspace', () => {
    const open = vi.spyOn(artifactBus, 'open').mockImplementation(() => undefined)
    const artifact = {
      id: 'mock',
      title: 'Toolbar mock',
      uri: '/tmp/toolbar.html',
      kind: 'html' as const
    }
    render(
      <ComposerActionTray
        tasks={[]}
        artifacts={[artifact]}
        summaries={{}}
        workEntries={[]}
        sessionId="session"
        cwd="/repo"
        providerId="codex"
        onInject={vi.fn()}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Toolbar mock' }))
    expect(open).toHaveBeenCalledWith('session', artifact)
  })
})

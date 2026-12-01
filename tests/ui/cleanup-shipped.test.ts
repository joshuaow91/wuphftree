import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CleanupPreflight } from '../../shared/types'

vi.mock('../../src/components/Confirm', () => ({
  confirmDialog: vi.fn(async () => true),
  alertDialog: vi.fn(async () => true)
}))
vi.mock('../../src/sidebar/featureActions', () => ({ shortRepo: (repo: string) => repo }))

import { cleanupShipped } from '../../src/sidebar/cleanupShipped'

describe('shipped session cleanup', () => {
  beforeEach(() => {
    const preflight: CleanupPreflight = {
      sessionId: 'session-1',
      blocked: [],
      repos: [
        {
          repo: 'example_server',
          repoPath: '/repos/example_server',
          worktreePath: '/worktrees/feature/example_server',
          branch: 'feature/test',
          otherSession: false,
          aheadOfPr: false,
          prUnknown: false,
          ownCommits: 0,
          sourceFiles: [],
          configFiles: []
        }
      ]
    }
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        claude: {
          cleanupPreflight: vi.fn(async () => preflight),
          killSession: vi.fn(async () => undefined)
        },
        worktree: { remove: vi.fn(async () => undefined) },
        branch: { delete: vi.fn(async () => ({ deleted: [], failed: [] })) },
        sessionBinding: {
          get: vi.fn(async () => undefined),
          set: vi.fn(async () => undefined),
          remove: vi.fn(async () => undefined)
        }
      }
    })
  })

  it('waits for the server port to close before removing its worktree', async () => {
    let stopped!: () => void
    const stopServers = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          stopped = resolve
        })
    )
    const cleanup = cleanupShipped('session-1', 'Test session', {
      stopServers,
      closePane: vi.fn(),
      refresh: vi.fn()
    })

    await vi.waitFor(() => expect(stopServers).toHaveBeenCalledOnce())
    expect(window.api.worktree.remove).not.toHaveBeenCalled()

    stopped()
    await expect(cleanup).resolves.toBe(true)
    expect(window.api.worktree.remove).toHaveBeenCalledOnce()
  })
})

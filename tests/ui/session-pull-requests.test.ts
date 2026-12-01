import { beforeEach, describe, expect, it, vi } from 'vitest'
import { sessionPullRequests } from '../../src/lib/sessionPullRequests'

describe('session pull requests', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        sessionBinding: {
          get: vi.fn().mockResolvedValue({
            providerId: 'codex',
            worktrees: { example_server: '/worktree/server' }
          })
        },
        claude: { sessionLinks: vi.fn().mockResolvedValue([]) },
        worktree: {
          listRepos: vi
            .fn()
            .mockResolvedValue([{ name: 'example_server', nameWithOwner: 'example-org/example_server' }]),
          branchOf: vi.fn().mockResolvedValue('feature/test')
        },
        github: {
          myPRsAll: vi.fn().mockResolvedValue([
            {
              repo: 'example-org/example_server',
              headRefName: 'feature/test',
              number: 42,
              url: 'https://github.com/example-org/example_server/pull/42',
              state: 'OPEN',
              isDraft: false
            }
          ])
        },
        gitdock: { status: vi.fn() }
      }
    })
  })

  it('uses the shared authored PR index without a per-worktree GitHub lookup', async () => {
    await expect(sessionPullRequests('session-1', 'codex')).resolves.toMatchObject([
      { repo: 'example-org/example_server', number: 42 }
    ])
    expect(window.api.gitdock.status).not.toHaveBeenCalled()
  })
})

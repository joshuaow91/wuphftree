import { beforeEach, describe, expect, it, vi } from 'vitest'

const { binding, getSettings, removeWorktree } = vi.hoisted(() => ({
  removeWorktree: vi.fn(),
  getSettings: vi.fn(() => ({ autoCleanupWorktrees: 'off', lastWorktreeCleanupAt: 0 })),
  binding: {
    sessionId: 'session-1',
    branch: 'feature/test',
    worktrees: { example_server: '/worktrees/example_server' }
  }
}))

vi.mock('../../electron/main/session/SessionBindingStore', () => ({
  sessionBindings: {
    get: vi.fn(() => binding),
    all: vi.fn(() => [binding]),
    set: vi.fn(),
    remove: vi.fn()
  }
}))
vi.mock('../../electron/main/session/sessionCleanup', () => ({
  changedFiles: vi.fn(async () => []),
  preflightCleanup: vi.fn(async () => ({
    sessionId: 'session-1',
    blocked: [],
    repos: [
      {
        repo: 'example_server',
        repoPath: '/repos/example_server',
        worktreePath: '/worktrees/example_server',
        branch: 'feature/test',
        configFiles: [],
        sourceFiles: ['src/Changed.ts'],
        aheadOfPr: false,
        prUnknown: false,
        ownCommits: 1,
        prNumber: 1,
        otherSession: null
      }
    ]
  }))
}))
vi.mock('../../electron/main/devstack/DevStackService', () => ({
  devStack: { stop: vi.fn(), releaseBranch: vi.fn() }
}))
vi.mock('../../electron/main/settings/SettingsStore', () => ({
  getSettings,
  setSettings: vi.fn()
}))
vi.mock('../../electron/main/git/BranchService', () => ({
  deleteBranches: vi.fn(async () => ({ deleted: ['feature/test'], failed: [] }))
}))
vi.mock('../../electron/main/git/WorktreeService', () => ({ removeWorktree }))

import { cleanupSessionWorktrees } from '../../electron/main/git/WorktreeCleanup'
import { preflightCleanup } from '../../electron/main/session/sessionCleanup'
import { sessionBindings } from '../../electron/main/session/SessionBindingStore'
import { devStack } from '../../electron/main/devstack/DevStackService'

describe('safe worktree cleanup', () => {
  beforeEach(() => vi.clearAllMocks())

  it('does not read settings during module import', async () => {
    vi.resetModules()
    await import('../../electron/main/git/WorktreeCleanup')
    expect(getSettings).not.toHaveBeenCalled()
  })

  it('leaves a dirty worktree untouched', async () => {
    await expect(cleanupSessionWorktrees('session-1')).resolves.toMatchObject({
      status: 'skipped',
      detail: 'example_server: uncommitted changes'
    })
    expect(removeWorktree).not.toHaveBeenCalled()
  })

  it('discards local work only for explicitly confirmed deletion', async () => {
    const pre = await preflightCleanup('session-1')
    pre.repos[0].aheadOfPr = true
    pre.repos[0].prUnknown = true
    pre.repos[0].configFiles = ['application-development.properties']
    vi.mocked(preflightCleanup).mockResolvedValueOnce(pre)

    await expect(cleanupSessionWorktrees('session-1', true)).resolves.toMatchObject({
      status: 'cleaned'
    })
    expect(preflightCleanup).toHaveBeenLastCalledWith('session-1', false)
    expect(devStack.stop).toHaveBeenCalledWith('/worktrees/example_server')
    expect(removeWorktree).toHaveBeenCalledWith(
      '/repos/example_server',
      '/worktrees/example_server',
      true
    )
    expect(sessionBindings.remove).toHaveBeenCalledWith('session-1')
  })

  it('protects shared worktrees even for confirmed deletion', async () => {
    const pre = await preflightCleanup('session-1')
    pre.repos[0].otherSession = 'another-session'
    vi.mocked(preflightCleanup).mockResolvedValueOnce(pre)

    await expect(cleanupSessionWorktrees('session-1', true)).resolves.toMatchObject({
      status: 'skipped',
      detail: 'example_server: also belongs to another session'
    })
    expect(removeWorktree).not.toHaveBeenCalled()
    expect(devStack.stop).not.toHaveBeenCalled()
    expect(sessionBindings.remove).not.toHaveBeenCalled()
  })

  it('keeps the binding when worktree removal fails', async () => {
    removeWorktree.mockRejectedValueOnce(new Error('worktree locked'))
    await expect(cleanupSessionWorktrees('session-1', true)).resolves.toMatchObject({
      status: 'error'
    })
    expect(sessionBindings.remove).not.toHaveBeenCalled()
  })
})

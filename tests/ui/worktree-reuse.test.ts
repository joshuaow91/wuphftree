import { describe, expect, it } from 'vitest'
import { reusableWorktreeAt } from '../../electron/main/git/worktreeReuse'

describe('existing feature worktree reuse', () => {
  const existing = {
    path: '/code/.worktrees/feature-campaign-cards/example_agents',
    branch: 'feature/campaign-cards',
    head: 'bbe76a1',
    isMain: false,
    locked: false
  }

  it('reuses the destination when it already has the requested branch', () => {
    expect(
      reusableWorktreeAt(
        [existing],
        '/code/.worktrees/feature-campaign-cards/example_agents',
        'feature/campaign-cards'
      )
    ).toEqual(existing)
  })

  it('rejects a destination owned by another branch', () => {
    expect(() =>
      reusableWorktreeAt(
        [{ ...existing, branch: 'feature/other' }],
        '/code/.worktrees/feature-campaign-cards/example_agents',
        'feature/campaign-cards'
      )
    ).toThrow(/already uses feature\/other/)
  })
})

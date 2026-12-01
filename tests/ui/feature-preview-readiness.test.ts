import { describe, expect, it } from 'vitest'
import type { FeatureTarget } from '../../src/sidebar/featureActions'
import { readyWebApps } from '../../src/sidebar/previewReadiness'

const feature = (serverReady?: boolean): FeatureTarget => ({
  branch: 'feature/test',
  entries: [
    {
      key: 'dashboard',
      repo: 'example_dashboard',
      repoPath: '/repo/dashboard',
      cwd: '/repo/dashboard',
      branch: 'feature/test',
      worktree: true,
      inMain: false,
      servingPort: 5173,
      servingUrl: 'http://wt-1.localhost:7420',
      servingReady: true
    },
    {
      key: 'server',
      repo: 'example_server',
      repoPath: '/repo/server',
      cwd: '/repo/server',
      branch: 'feature/test',
      worktree: true,
      inMain: false,
      servingPort: serverReady === undefined ? undefined : 8080,
      servingReady: serverReady
    }
  ]
})

describe('readyWebApps', () => {
  it.each([
    ['stopped', undefined],
    ['starting', false]
  ])('blocks preview while the bound backend is %s', (_state, ready) => {
    expect(readyWebApps(feature(ready))).toEqual([])
  })

  it('exposes the web preview after the bound backend is ready', () => {
    expect(readyWebApps(feature(true))).toEqual([
      { repo: 'example_dashboard', url: 'http://wt-1.localhost:7420' }
    ])
  })
})

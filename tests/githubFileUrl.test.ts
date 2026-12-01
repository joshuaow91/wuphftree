import assert from 'node:assert/strict'
import test from 'node:test'
import { githubFileUrl } from '../electron/main/settings/githubFileUrl.ts'

test('builds a GitHub file URL for HTTPS and branch names', () => {
  assert.equal(
    githubFileUrl({
      remote: 'https://github.com/example-org/example-wuphftree.git',
      revision: 'feature/review parity',
      root: '/repo',
      file: '/repo/src/Diff Panel.tsx'
    }),
    'https://github.com/example-org/example-wuphftree/blob/feature%2Freview%20parity/src/Diff%20Panel.tsx'
  )
})

test('builds a GitHub file URL for SSH remotes and detached-head SHAs', () => {
  assert.equal(
    githubFileUrl({
      remote: 'git@github.com:example-org/example-wuphftree.git',
      revision: '0123456789abcdef',
      root: '/repo',
      file: '/repo/electron/main.ts'
    }),
    'https://github.com/example-org/example-wuphftree/blob/0123456789abcdef/electron/main.ts'
  )
})

test('rejects unsupported remotes, empty revisions, and files outside the repository', () => {
  assert.equal(
    githubFileUrl({
      remote: 'git@gitlab.com:a/b.git',
      revision: 'main',
      root: '/repo',
      file: '/repo/a'
    }),
    null
  )
  assert.equal(
    githubFileUrl({
      remote: 'https://github.com/a/b.git',
      revision: '',
      root: '/repo',
      file: '/repo/a'
    }),
    null
  )
  assert.equal(
    githubFileUrl({
      remote: 'https://github.com/a/b.git',
      revision: 'main',
      root: '/repo',
      file: '/other/a'
    }),
    null
  )
})

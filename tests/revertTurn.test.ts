import assert from 'node:assert/strict'
import test from 'node:test'
import { applyCheckedReversePatches } from '../electron/main/git/revertTurn.ts'

test('checks every repo before reversing any turn patch', async () => {
  const calls: string[] = []
  const result = await applyCheckedReversePatches(
    [
      { repo: '/one', path: '/tmp/one.patch' },
      { repo: '/two', path: '/tmp/two.patch' }
    ],
    async (repo, args) => {
      calls.push(`${repo}:${args.join(' ')}`)
      return repo === '/two' ? { ok: false, out: 'patch does not apply' } : { ok: true, out: '' }
    }
  )
  assert.deepEqual(calls, [
    '/one:apply --reverse --check /tmp/one.patch',
    '/two:apply --reverse --check /tmp/two.patch'
  ])
  assert.deepEqual(result, { ok: false, error: 'patch does not apply' })
})

test('reverses patches only after every preflight succeeds', async () => {
  const calls: string[] = []
  const result = await applyCheckedReversePatches(
    [{ repo: '/repo', path: '/tmp/turn.patch' }],
    async (repo, args) => {
      calls.push(`${repo}:${args.join(' ')}`)
      return { ok: true, out: '' }
    }
  )
  assert.deepEqual(calls, [
    '/repo:apply --reverse --check /tmp/turn.patch',
    '/repo:apply --reverse /tmp/turn.patch'
  ])
  assert.deepEqual(result, { ok: true })
})

test('restores earlier repos when a later reverse apply fails', async () => {
  const calls: string[] = []
  const result = await applyCheckedReversePatches(
    [
      { repo: '/one', path: '/tmp/one.patch' },
      { repo: '/two', path: '/tmp/two.patch' }
    ],
    async (repo, args) => {
      calls.push(`${repo}:${args.join(' ')}`)
      if (repo === '/two' && !args.includes('--check')) return { ok: false, out: 'apply failed' }
      return { ok: true, out: '' }
    }
  )
  assert.deepEqual(calls, [
    '/one:apply --reverse --check /tmp/one.patch',
    '/two:apply --reverse --check /tmp/two.patch',
    '/one:apply --reverse /tmp/one.patch',
    '/two:apply --reverse /tmp/two.patch',
    '/one:apply /tmp/one.patch'
  ])
  assert.deepEqual(result, { ok: false, error: 'apply failed' })
})

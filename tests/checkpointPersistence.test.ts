import assert from 'node:assert/strict'
import test from 'node:test'
import { decodePersistedSession } from '../electron/main/git/checkpointPersistence.ts'

const turn = { base: [['/repo', 'base']], head: [['/repo', 'before-undo']], files: [] } as const

test('reloads the explicit post-undo session head', () => {
  const session = decodePersistedSession({
    turns: { turn1: turn },
    currentHead: [['/repo', 'after-undo']]
  })
  assert.deepEqual(session.currentHead, [['/repo', 'after-undo']])
  assert.deepEqual(session.turns.turn1.head, [['/repo', 'before-undo']])
})

test('migrates the previous direct turn-map format', () => {
  const session = decodePersistedSession({ turn1: turn })
  assert.deepEqual(session.currentHead, [['/repo', 'before-undo']])
})

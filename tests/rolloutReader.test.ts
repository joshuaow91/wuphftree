import assert from 'node:assert/strict'
import { mkdtemp, open, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { scanJsonl, scanJsonlHeadAndTail } from '../electron/main/agents/rolloutReader.ts'

test('reads metadata from a sparse rollout larger than V8 strings without loading it', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wuphftree-rollout-'))
  const file = join(dir, 'rollout.jsonl')
  const handle = await open(file, 'w')
  try {
    await handle.write(`${JSON.stringify({ type: 'session_meta', payload: { id: 'large' } })}\n`, 0)
    const tail = `${JSON.stringify({ type: 'response_item', payload: { role: 'assistant', content: [{ text: 'done' }] } })}\n`
    await handle.write(`\n${tail}`, 1100 * 1024 * 1024 - 1)
  } finally {
    await handle.close()
  }

  const types: string[] = []
  await scanJsonlHeadAndTail(file, (row) => types.push(String(row.type)))
  assert.deepEqual(types, ['session_meta', 'response_item'])
  await rm(dir, { recursive: true, force: true })
})

test('drops an oversized row and continues with later rows', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wuphftree-rollout-'))
  const file = join(dir, 'rollout.jsonl')
  const handle = await open(file, 'w')
  try {
    await handle.write(`${JSON.stringify({ type: 'first' })}\n`)
    await handle.write(`${JSON.stringify({ value: 'x'.repeat(2048) })}\n`)
    await handle.write(`${JSON.stringify({ type: 'last' })}\n`)
  } finally {
    await handle.close()
  }

  const types: string[] = []
  await scanJsonl(file, (row) => types.push(String(row.type)), { maxLineBytes: 1024 })
  assert.deepEqual(types, ['first', 'last'])
  await rm(dir, { recursive: true, force: true })
})

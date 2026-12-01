import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { codexSource, listRollouts } from '../electron/main/agents/rolloutDiscovery.ts'

test('discovers active and archived Codex rollouts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wuphftree-codex-rollouts-'))
  try {
    const active = join(root, 'sessions', '2026', '08', '29')
    const archived = join(root, 'archived_sessions')
    await mkdir(active, { recursive: true })
    await mkdir(archived, { recursive: true })
    await writeFile(join(active, 'rollout-active.jsonl'), '{}\n')
    await writeFile(join(archived, 'rollout-archived.jsonl'), '{}\n')

    const files = await listRollouts([join(root, 'sessions'), archived])
    assert.deepEqual(files.map((file) => file.split('/').pop()).sort(), [
      'rollout-active.jsonl',
      'rollout-archived.jsonl'
    ])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('identifies Codex subagents and hides one-shot exec sessions', () => {
  assert.deepEqual(codexSource('exec'), {
    parentSessionId: null,
    agentPath: null,
    agentNickname: null,
    ephemeral: true
  })
  assert.deepEqual(
    codexSource({
      subagent: {
        thread_spawn: {
          parent_thread_id: 'parent-id',
          agent_path: '/root/review',
          agent_nickname: 'Raman'
        }
      }
    }),
    {
      parentSessionId: 'parent-id',
      agentPath: '/root/review',
      agentNickname: 'Raman',
      ephemeral: false
    }
  )
})

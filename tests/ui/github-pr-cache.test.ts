import { execFile } from 'child_process'
import { promisify } from 'util'
import { describe, expect, it, vi } from 'vitest'

vi.mock('child_process', async () => {
  const { promisify } = await import('util')
  const execFile = vi.fn()
  Object.defineProperty(execFile, promisify.custom, {
    value: vi.fn(async () => ({ stdout: '[]', stderr: '' }))
  })
  return { default: { execFile }, execFile }
})

import { listMyPRsAll } from '../../electron/main/github/GitHubService'

describe('authored PR cache', () => {
  it('shares concurrent and recent GitHub requests', async () => {
    const run = (execFile as unknown as Record<symbol, ReturnType<typeof vi.fn>>)[promisify.custom]
    await Promise.all([listMyPRsAll(), listMyPRsAll()])
    await listMyPRsAll()
    expect(run).toHaveBeenCalledOnce()
  })
})

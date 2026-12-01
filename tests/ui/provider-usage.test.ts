// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const mocks = vi.hoisted(() => ({
  capability: vi.fn(),
  claude: vi.fn(),
  confirm: vi.fn(),
  path: vi.fn()
}))
vi.mock('electron', () => ({
  app: { getPath: mocks.path },
  dialog: { showMessageBox: mocks.confirm }
}))
vi.mock('../../electron/main/chat/CodexChatSession', () => ({
  codexChat: { capability: mocks.capability }
}))
vi.mock('../../electron/main/chat/ChatSession', () => ({ claudeUsage: mocks.claude }))
import {
  normalizeUsage,
  readProviderUsage,
  consumeCodexReset
} from '../../electron/main/agent/providerUsage'
let directory: string
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'wuphftree-usage-test-'))
  mocks.path.mockReturnValue(directory)
})
afterEach(() => {
  rmSync(directory, { recursive: true, force: true })
  vi.resetAllMocks()
  vi.useRealTimers()
})

it('times out an unresponsive provider instead of leaving the menu loading forever', async () => {
  vi.useFakeTimers()
  mocks.capability.mockImplementation(() => new Promise(() => {}))
  const request = expect(readProviderUsage('codex')).rejects.toThrow('timed out')
  await vi.advanceTimersByTimeAsync(20_000)
  await request
})

it('normalizes both providers without confusing unknown, zero, or duplicate legacy windows', () => {
  const codex = normalizeUsage('codex', {
    rateLimits: { primary: { usedPercent: 90 } },
    rateLimitsByLimitId: {
      codex: {
        limitName: 'Codex',
        secondary: { usedPercent: 0, windowDurationMins: 10080, resetsAt: 2_000_000_000 }
      }
    },
    rateLimitResetCredits: {
      availableCount: 3,
      credits: [
        { status: 'available', title: 'Earned', expiresAt: 2_000_000_000 },
        { status: 'redeemed' }
      ]
    }
  })
  expect(codex.windows).toEqual([
    { label: 'Codex · Weekly', usedPercent: 0, resetsAt: 2_000_000_000_000 }
  ])
  expect(codex.resets?.availableCount).toBe(3)
  expect(codex.resets?.credits).toHaveLength(1)
  expect(normalizeUsage('codex', {}).resets).toBeNull()
  expect(
    normalizeUsage('claude', {
      rate_limits_available: false,
      rate_limits: { seven_day: { utilization: 0 } }
    }).windows
  ).toEqual([])
  expect(
    normalizeUsage('claude', {
      rate_limits_available: true,
      rate_limits: { seven_day: { utilization: null, resets_at: '2030-01-01T00:00:00Z' } }
    }).windows
  ).toEqual([{ label: 'Weekly', usedPercent: null, resetsAt: Date.parse('2030-01-01T00:00:00Z') }])
})

it('deduplicates concurrent reads but refreshes later and keeps provider errors visible', async () => {
  mocks.capability.mockResolvedValue({})
  await Promise.all([readProviderUsage('codex'), readProviderUsage('codex')])
  expect(mocks.capability).toHaveBeenCalledTimes(1)
  await readProviderUsage('codex')
  expect(mocks.capability).toHaveBeenCalledTimes(2)
  mocks.claude.mockRejectedValue(new Error('offline'))
  await expect(readProviderUsage('claude')).rejects.toThrow('offline')
  await expect(readProviderUsage('shell' as never)).rejects.toThrow('Unknown provider')
})

it('requires confirmation and persists an uncertain redemption key through a module restart', async () => {
  mocks.capability.mockImplementation(async (method) => {
    if (method === 'account/rateLimits/read')
      return { rateLimitResetCredits: { availableCount: 1 } }
    throw new Error('connection lost')
  })
  mocks.confirm.mockResolvedValue({ response: 0 })
  expect(await consumeCodexReset()).toBe('cancelled')
  expect(mocks.capability).toHaveBeenCalledTimes(1)
  mocks.confirm.mockResolvedValue({ response: 1 })
  await expect(consumeCodexReset()).rejects.toThrow('connection lost')
  const key = readFileSync(join(directory, 'codex-reset-attempt.txt'), 'utf8')
  vi.resetModules()
  const restarted = await import('../../electron/main/agent/providerUsage')
  mocks.capability.mockResolvedValue({ outcome: 'alreadyRedeemed' })
  expect(await restarted.consumeCodexReset()).toBe('alreadyRedeemed')
  expect(mocks.capability).toHaveBeenLastCalledWith('account/rateLimitResetCredit/consume', {
    idempotencyKey: key
  })
  expect(() => readFileSync(join(directory, 'codex-reset-attempt.txt'))).toThrow()
})

it('refuses unknown credits and concurrent redemptions', async () => {
  mocks.capability.mockResolvedValue({})
  await expect(consumeCodexReset()).rejects.toThrow('No available reset')
  mocks.capability.mockResolvedValue({ rateLimitResetCredits: { availableCount: 1 } })
  let resolve!: (value: { response: number }) => void
  mocks.confirm.mockImplementation(
    () =>
      new Promise((r) => {
        resolve = r
      })
  )
  const first = consumeCodexReset()
  await vi.waitFor(() => expect(mocks.confirm).toHaveBeenCalled())
  await expect(consumeCodexReset()).rejects.toThrow('already in progress')
  resolve({ response: 0 })
  expect(await first).toBe('cancelled')
})

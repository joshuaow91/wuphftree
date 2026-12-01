import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { app, dialog } from 'electron'
import type { AgentProviderId, ProviderUsage } from '@shared/types'
import { codexChat } from '../chat/CodexChatSession'
import { claudeUsage } from '../chat/ChatSession'

type ObjectValue = Record<string, unknown>
const object = (value: unknown): ObjectValue =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as ObjectValue) : {}
const number = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null
const percent = (value: unknown) => {
  const n = number(value)
  return n === null ? null : Math.max(0, Math.min(100, n))
}
const timestamp = (value: unknown): number | null => {
  const n = typeof value === 'string' ? Date.parse(value) : (number(value) ?? NaN) * 1000
  return Number.isFinite(n) && n > 0 && n <= 8.64e15 ? n : null
}

export function normalizeUsage(provider: AgentProviderId, raw: unknown): ProviderUsage {
  const data = object(raw)
  const result: ProviderUsage = {
    checkedAt: Date.now(),
    resetPending: false,
    windows: [],
    resets: null
  }
  if (provider === 'claude') {
    if (data.rate_limits_available !== true) return result
    const labels: Record<string, string> = {
      five_hour: '5-hour',
      seven_day: 'Weekly',
      seven_day_opus: 'Weekly · Opus',
      seven_day_sonnet: 'Weekly · Sonnet',
      seven_day_oauth_apps: 'Weekly · OAuth apps'
    }
    for (const [key, value] of Object.entries(object(data.rate_limits))) {
      if (!value || (!key.startsWith('seven_day') && key !== 'five_hour')) continue
      const window = object(value)
      result.windows.push({
        label: labels[key] ?? key.replaceAll('_', ' '),
        usedPercent: percent(window.utilization),
        resetsAt: timestamp(window.resets_at)
      })
    }
  } else {
    const buckets = Object.values(object(data.rateLimitsByLimitId))
    if (!buckets.length && data.rateLimits) buckets.push(data.rateLimits)
    for (const value of buckets) {
      const bucket = object(value)
      for (const key of ['primary', 'secondary']) {
        if (!bucket[key]) continue
        const window = object(bucket[key])
        const minutes = number(window.windowDurationMins)
        const duration =
          minutes === 10080
            ? 'Weekly'
            : minutes === 300
              ? '5-hour'
              : minutes
                ? `${minutes / 60}-hour`
                : 'Usage window'
        const name =
          typeof bucket.limitName === 'string'
            ? bucket.limitName
            : typeof bucket.limitId === 'string'
              ? bucket.limitId
              : 'Codex'
        result.windows.push({
          label: `${name} · ${duration}`,
          usedPercent: percent(window.usedPercent),
          resetsAt: timestamp(window.resetsAt)
        })
      }
    }
    const resets = object(data.rateLimitResetCredits)
    const count = number(resets.availableCount)
    if (count !== null && Number.isInteger(count) && count >= 0)
      result.resets = {
        availableCount: count,
        credits: (Array.isArray(resets.credits) ? resets.credits : [])
          .map(object)
          .filter((c) => c.status === 'available')
          .map((c) => ({
            title: typeof c.title === 'string' ? c.title : 'Rate-limit reset',
            expiresAt: timestamp(c.expiresAt)
          }))
      }
  }
  return result
}

const pending = new Map<AgentProviderId, Promise<ProviderUsage>>()
async function codexUsageRequest(method: string, params = {}): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      codexChat.capability(method, params),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Codex usage request timed out.')), 20_000)
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}
export async function readProviderUsage(provider: AgentProviderId): Promise<ProviderUsage> {
  if (provider !== 'codex' && provider !== 'claude') throw new Error('Unknown provider')
  if (pending.has(provider)) return pending.get(provider)!
  const request = (async () => {
    const usage = normalizeUsage(
      provider,
      provider === 'codex'
        ? await codexUsageRequest('account/rateLimits/read')
        : await claudeUsage()
    )
    usage.resetPending =
      provider === 'codex' && existsSync(join(app.getPath('userData'), 'codex-reset-attempt.txt'))
    return usage
  })()
  pending.set(provider, request)
  try {
    return await request
  } finally {
    pending.delete(provider)
  }
}

let resetBusy = false
// Retain an uncertain attempt across retries/app restarts. Never mint a new
// redemption key merely because the connection failed after the service received it.
export async function consumeCodexReset(): Promise<string> {
  if (resetBusy) throw new Error('A reset request is already in progress.')
  resetBusy = true
  try {
    const attemptPath = join(app.getPath('userData'), 'codex-reset-attempt.txt')
    let resetAttempt: string | null = null
    try {
      resetAttempt = readFileSync(attemptPath, 'utf8').trim()
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    if (resetAttempt !== null && !/^[0-9a-f-]{36}$/i.test(resetAttempt))
      throw new Error('Saved reset request is unreadable. No reset was used.')
    if (!resetAttempt) {
      const usage = await readProviderUsage('codex')
      if (!usage.resets || usage.resets.availableCount < 1)
        throw new Error('No available reset was reported by Codex.')
    }
    const confirmation = await dialog.showMessageBox({
      type: 'warning',
      title: 'Use a Codex reset?',
      message: resetAttempt
        ? 'Retry the previous Codex reset request?'
        : 'Use one earned Codex reset?',
      detail:
        'This affects eligible limits across your Codex account, not just WUPHFtree. A consumed reset cannot be undone. Retrying reuses the same request so it cannot spend a second reset.',
      buttons: ['Cancel', resetAttempt ? 'Retry reset' : 'Use one reset'],
      defaultId: 0,
      cancelId: 0,
      noLink: true
    })
    if (confirmation.response !== 1) return 'cancelled'
    if (!resetAttempt) {
      resetAttempt = randomUUID()
      writeFileSync(attemptPath, resetAttempt, { mode: 0o600, flag: 'wx' })
    }
    const response = object(
      await codexUsageRequest('account/rateLimitResetCredit/consume', {
        idempotencyKey: resetAttempt
      })
    )
    const outcome = response.outcome
    if (!['reset', 'alreadyRedeemed', 'nothingToReset', 'noCredit'].includes(String(outcome)))
      throw new Error('Unknown reset result. Retry to check the same request.')
    unlinkSync(attemptPath)
    // Drain any pre-reset read before the renderer requests a fresh snapshot.
    await pending.get('codex')?.catch(() => {
      console.warn('Pre-reset usage read failed; the renderer will request fresh usage.')
    })
    return String(outcome)
  } finally {
    resetBusy = false
  }
}

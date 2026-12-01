import { useCallback, useEffect, useRef, useState } from 'react'
import type { AgentProviderId, ProviderUsage } from '@shared/types'

export function ProviderUsageSection({ providerId }: { providerId: AgentProviderId }) {
  const [usage, setUsage] = useState<ProviderUsage | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [resetBusy, setResetBusy] = useState(false)
  const [result, setResult] = useState('')
  const [retryReset, setRetryReset] = useState(false)
  const mounted = useRef(false)
  const reading = useRef<Promise<void> | null>(null)
  const resetting = useRef(false)
  const refresh = useCallback(
    async (force = false) => {
      if (reading.current) {
        if (!force) return reading.current
        await reading.current
      }
      if (!mounted.current) return
      setLoading(true)
      const request = (async () => {
        try {
          const next = await window.api.agent.usage(providerId)
          if (mounted.current) {
            setUsage(next)
            setError('')
          }
        } catch (error) {
          if (mounted.current) setError(String(error))
        } finally {
          if (mounted.current) setLoading(false)
        }
      })()
      reading.current = request
      try {
        await request
      } finally {
        if (reading.current === request) reading.current = null
      }
    },
    [providerId]
  )

  useEffect(() => {
    mounted.current = true
    void refresh()
    const timer = window.setInterval(() => {
      if (!document.hidden) void refresh()
    }, 60_000)
    const onFocus = () => {
      void refresh()
    }
    window.addEventListener('focus', onFocus)
    return () => {
      mounted.current = false
      clearInterval(timer)
      window.removeEventListener('focus', onFocus)
    }
  }, [refresh])

  const useReset = async () => {
    if (resetting.current) return
    resetting.current = true
    setResetBusy(true)
    try {
      const outcome = await window.api.agent.consumeCodexReset()
      const messages: Record<string, string> = {
        reset: 'Reset used.',
        alreadyRedeemed: 'That reset was already applied.',
        nothingToReset: 'No eligible limit needs a reset.',
        noCredit: 'No reset credits are available.',
        cancelled: ''
      }
      if (mounted.current) {
        setResult(messages[outcome] ?? 'Unknown reset result. Refresh usage.')
        setRetryReset(false)
      }
      if (outcome !== 'cancelled') await refresh(true)
    } catch (error) {
      if (mounted.current) {
        setResult(`Reset not confirmed: ${String(error)}`)
        setRetryReset(true)
      }
    } finally {
      resetting.current = false
      if (mounted.current) setResetBusy(false)
    }
  }

  return (
    <section className="provider-update-section provider-usage" aria-label="Account usage">
      <div className="provider-usage-heading">
        <strong>Account usage</strong>
        <button type="button" onClick={() => void refresh()} disabled={loading || resetBusy}>
          {loading ? 'Refreshing…' : 'Refresh usage'}
        </button>
      </div>
      {error && (
        <p role="alert">
          Usage unavailable: {error}
          {usage ? ' — showing the last successful reading.' : ''}
        </p>
      )}
      {!usage && !error && <p role="status">Loading usage…</p>}
      {usage && !usage.windows.length && <p>Plan usage unavailable for this account.</p>}
      {usage?.windows.map((window, index) => {
        const expired = window.resetsAt !== null && window.resetsAt <= Date.now()
        const used = expired ? null : window.usedPercent
        return (
          <div className="provider-usage-window" key={`${window.label}-${index}`}>
            <div>
              <span>{window.label}</span>
              <strong>{used === null ? 'Unavailable' : `${Math.round(used)}% used`}</strong>
            </div>
            {used !== null && (
              <progress aria-label={`${window.label} usage`} value={used} max={100} />
            )}
            <small>
              {expired
                ? 'Reset time passed — refresh to check usage.'
                : window.resetsAt
                  ? `Resets ${new Date(window.resetsAt).toLocaleString()}`
                  : 'Reset time unavailable'}
            </small>
          </div>
        )
      })}
      {usage && (
        <p>
          Last updated {new Date(usage.checkedAt).toLocaleTimeString()}. Account-wide, including
          usage outside WUPHFtree.
        </p>
      )}
      {providerId === 'codex' ? (
        <>
          <p>
            {usage?.resets
              ? `${usage.resets.availableCount} reset${usage.resets.availableCount === 1 ? '' : 's'} available`
              : 'Reset availability unavailable'}
          </p>
          {usage?.resets?.credits.map((credit, i) => (
            <p key={i}>
              {credit.title} ·{' '}
              {credit.expiresAt
                ? `Expires ${new Date(credit.expiresAt).toLocaleString()}`
                : 'No expiration reported'}
            </p>
          ))}
          <button
            type="button"
            disabled={
              loading ||
              resetBusy ||
              (!(retryReset || usage?.resetPending) && (!!error || !usage?.resets?.availableCount))
            }
            onClick={() => void useReset()}
          >
            {resetBusy
              ? 'Waiting for reset…'
              : retryReset || usage?.resetPending
                ? 'Retry reset request…'
                : 'Use a reset…'}
          </button>
          {result && <p role="status">{result}</p>}
        </>
      ) : (
        <>
          <p>Claude usage is experimental. Check and redeem Claude resets on its Usage page.</p>
          <button
            type="button"
            onClick={() =>
              void window.api.system
                .openExternal('https://claude.ai/settings/usage')
                .catch((error) => setError(String(error)))
            }
          >
            Open Claude Usage
          </button>
        </>
      )}
    </section>
  )
}

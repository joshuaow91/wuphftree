import { useEffect, useState } from 'react'

const STORAGE_KEY = 'wuphftree-session-alerts-v2'
function load(): { alerts: string[]; acked: string[]; ackedAt: Record<string, number> } {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as {
      alerts?: string[]
      acked?: string[]
      ackedAt?: Record<string, number>
    }
    return {
      alerts: Array.isArray(saved.alerts) ? saved.alerts : [],
      acked: Array.isArray(saved.acked) ? saved.acked : [],
      ackedAt: saved.ackedAt && typeof saved.ackedAt === 'object' ? saved.ackedAt : {}
    }
  } catch {
    return { alerts: [], acked: [], ackedAt: {} }
  }
}
const saved = load()

// Session IDs that finished a turn and need a response. Shared so both the
// sidebar rows and the terminal panes can show the indicator.
const alerts = new Set<string>(saved.alerts)
// Sessions the user already acknowledged (clicked into / resumed) for the
// CURRENT waiting episode — don't re-blink until the session moves on.
const acked = new Set<string>(saved.acked)
// When a result was opened. Opening a completed result is user activity, so the
// Ready-to-review timeout starts here rather than immediately aging an old turn out.
const ackedAt = new Map<string, number>(
  Object.entries(saved.ackedAt).filter((entry): entry is [string, number] =>
    Number.isFinite(entry[1])
  )
)
const subs = new Set<() => void>()
const emit = (): void => {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        alerts: [...alerts],
        acked: [...acked],
        ackedAt: Object.fromEntries(ackedAt)
      })
    )
  } catch {
    // A denied/quota-limited storage write must not break live status updates.
  }
  subs.forEach((cb) => cb())
}

export const sessionAlerts = {
  has: (id: string): boolean => alerts.has(id),

  /** Raise an alert unless already alerting or acknowledged. Returns true if newly raised. */
  tryAdd: (id: string): boolean => {
    if (acked.has(id) || alerts.has(id)) return false
    alerts.add(id)
    emit()
    return true
  },

  /** User acknowledged it (clicked in / resumed): stop blinking, suppress re-alerts. */
  clear: (id: string): void => {
    alerts.delete(id)
    acked.add(id)
    ackedAt.set(id, Date.now())
    emit()
  },

  acknowledgedAt: (id: string): number => ackedAt.get(id) ?? 0,

  /** Session moved on (back to working): forget the episode so the next wait re-alerts.
   *  Clearing `acked` too shrinks the "done" set (alerts ∪ acked), so emit on either. */
  reset: (id: string): void => {
    const had = alerts.delete(id)
    const hadAck = acked.delete(id)
    const hadAckTime = ackedAt.delete(id)
    if (had || hadAck || hadAckTime) emit()
  },

  subscribe: (cb: () => void): (() => void) => {
    subs.add(cb)
    return () => {
      subs.delete(cb)
    }
  }
}

export function useSessionAlerts(): Set<string> {
  const [snap, setSnap] = useState<Set<string>>(() => new Set(alerts))
  useEffect(() => sessionAlerts.subscribe(() => setSnap(new Set(alerts))), [])
  return snap
}

// The "done, awaiting your next input" set = raised (alerts) OR seen-but-not-moved-on
// (acked). Selecting a session moves it alerts→acked (stops the blink) but it stays
// "done" (green) so you can read the result; it clears only when the session goes
// working again (reset). Kept separate from useSessionAlerts, which stays alerts-only
// for the blocked blink + OS notification.
export function useSessionDone(): Set<string> {
  const [snap, setSnap] = useState<Set<string>>(() => new Set([...alerts, ...acked]))
  useEffect(() => sessionAlerts.subscribe(() => setSnap(new Set([...alerts, ...acked]))), [])
  return snap
}

import type { DevStackEntry } from '@shared/types'

export function waitForReadyDevStack(
  load: () => Promise<DevStackEntry[]>,
  subscribe: (listener: (entries: DevStackEntry[]) => void) => (() => void) | undefined,
  match: (entry: DevStackEntry) => boolean,
  timeoutMs = 120_000
): Promise<DevStackEntry> {
  return new Promise((resolve, reject) => {
    let settled = false
    let observed = false
    let initialized = false
    let pendingStatus: DevStackEntry[] | undefined
    let off: (() => void) | undefined
    const finish = (entry?: DevStackEntry, error?: Error): void => {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      off?.()
      if (entry) resolve(entry)
      else reject(error ?? new Error('Dev server did not become ready.'))
    }
    const inspect = (entries: DevStackEntry[]): void => {
      const entry = entries.find(match)
      if (entry?.ready) finish(entry)
      else if (entry) observed = true
      else if (observed) finish(undefined, new Error('Dev server stopped before it became ready.'))
    }
    const timer = window.setTimeout(
      () => finish(undefined, new Error('Dev server did not become ready in time.')),
      timeoutMs
    )
    off = subscribe((entries) => {
      if (initialized) inspect(entries)
      else pendingStatus = entries
    })
    void load().then(
      (entries) => {
        inspect(entries)
        initialized = true
        if (pendingStatus) inspect(pendingStatus)
      },
      (error) => finish(undefined, error instanceof Error ? error : new Error(String(error)))
    )
  })
}

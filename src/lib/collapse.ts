import { useSyncExternalStore } from 'react'

// Persisted collapse state for sidebar sections (Sessions / Repositories),
// keyed by a stable string. One tiny store so a collapsed section survives reloads.
const KEY = 'harness:collapsed-sections'

// One-time sweep of keys whose feature is gone, so an existing install doesn't carry
// them forever. `harness:featExpanded` held per-feature expand state for the Active
// work section; the section was removed and nothing reads the key now.
try {
  localStorage.removeItem('harness:featExpanded')
} catch {
  /* storage unavailable — nothing to clean */
}

const subs = new Set<() => void>()
let collapsed = load()

function load(): Set<string> {
  try {
    // Filter out only the removed Active Work section. Status buckets intentionally
    // persist their collapse state.
    const saved = JSON.parse(localStorage.getItem(KEY) || '[]') as string[]
    return new Set<string>(saved.filter((k) => k !== 'active-work'))
  } catch {
    return new Set<string>()
  }
}
function persist(): void {
  try {
    localStorage.setItem(KEY, JSON.stringify([...collapsed]))
  } catch {
    /* ignore */
  }
}

export function toggleCollapsed(id: string): void {
  const next = new Set(collapsed)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  collapsed = next
  persist()
  subs.forEach((cb) => cb())
}

export function useCollapsed(id: string): boolean {
  return useSyncExternalStore(
    (cb) => {
      subs.add(cb)
      return () => void subs.delete(cb)
    },
    () => collapsed.has(id)
  )
}

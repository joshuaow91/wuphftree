import { useMemo, useReducer, useRef, type Dispatch, type SetStateAction } from 'react'
import { z } from 'zod'

export const workspaceView = z.enum([
  'session',
  'browser',
  'files',
  'plan',
  'artifact',
  'diff',
  'logs',
  'git',
  'subagents',
  'terminal'
])
export const workspaceTab = z.union([
  workspaceView.exclude(['session', 'browser']),
  z.string().regex(/^browser:\d+$/)
])
export const browserTabs = z.array(
  z.object({ id: z.number().int().nonnegative(), url: z.string(), title: z.string() })
)
export const openDocuments = z.array(z.object({ path: z.string(), line: z.number().optional() }))

interface SessionPane {
  paneId: number
  sessionId?: string
  providerId?: string
}
export function workspaceStorageKey(pane: SessionPane, field: string): string | undefined {
  return pane.sessionId
    ? `harness:workspace:v1:${pane.providerId ?? 'claude'}:${pane.sessionId}:${field}`
    : undefined
}

export function readWorkspaceValue<T>(
  key: string | undefined,
  schema: z.ZodType<T>
): T | undefined {
  if (!key) return undefined
  try {
    const raw = localStorage.getItem(key)
    if (raw === null) return undefined
    const parsed = schema.safeParse(JSON.parse(raw))
    if (parsed.success) return parsed.data
    console.warn('Ignoring invalid saved workspace field', key)
  } catch (error) {
    console.warn('Could not read saved workspace field', key, error)
  }
  return undefined
}

// Persist on each change, not during unload: sleep, renderer reloads and the
// session-window LRU can all discard React state without a reliable final save.
// Runtime pane IDs are only the UI adapter; durable keys use provider + session.
export function useSessionPaneState<T>(
  panes: SessionPane[],
  field: string,
  schema: z.ZodType<T>
): [Record<number, T>, Dispatch<SetStateAction<Record<number, T>>>] {
  const values = useRef(new Map<string, T | undefined>())
  const [revision, changed] = useReducer((n: number) => n + 1, 0)
  const identity = (pane: SessionPane) => workspaceStorageKey(pane, field) ?? `pane:${pane.paneId}`
  const snapshot = (): Record<number, T> => {
    const result: Record<number, T> = {}
    for (const pane of panes) {
      const key = identity(pane)
      if (!values.current.has(key))
        values.current.set(key, readWorkspaceValue(workspaceStorageKey(pane, field), schema))
      const value = values.current.get(key)
      if (value !== undefined) result[pane.paneId] = value
    }
    return result
  }
  const state = useMemo(snapshot, [panes, revision])
  const setState: Dispatch<SetStateAction<Record<number, T>>> = (update) => {
    const current = snapshot()
    const next = typeof update === 'function' ? update(current) : update
    let dirty = false
    for (const pane of panes) {
      const value = next[pane.paneId]
      if (Object.is(value, current[pane.paneId])) continue
      dirty = true
      values.current.set(identity(pane), value)
      const key = workspaceStorageKey(pane, field)
      if (!key) continue
      try {
        if (value === undefined) localStorage.removeItem(key)
        else localStorage.setItem(key, JSON.stringify(value))
      } catch (error) {
        console.warn('Could not save workspace field', key, error)
      }
    }
    if (dirty) changed()
  }
  return [state, setState]
}

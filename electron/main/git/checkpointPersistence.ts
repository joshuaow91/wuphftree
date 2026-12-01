import type { TurnDiffFile } from '@shared/types'

export interface PersistedTurn {
  base: [string, string][]
  head: [string, string][]
  files: TurnDiffFile[]
}

export interface PersistedSession {
  turns: Record<string, PersistedTurn>
  currentHead: [string, string][]
}

export function decodePersistedSession(value: unknown): PersistedSession {
  const record = (value ?? {}) as Record<string, unknown>
  if ('turns' in record) {
    return {
      turns: (record.turns ?? {}) as Record<string, PersistedTurn>,
      currentHead: Array.isArray(record.currentHead)
        ? (record.currentHead as [string, string][])
        : []
    }
  }
  // Version 1 stored the turn map directly and inferred the head from its last turn.
  const turns = record as Record<string, PersistedTurn>
  const latest = Object.values(turns).at(-1)
  return { turns, currentHead: latest?.head ?? [] }
}

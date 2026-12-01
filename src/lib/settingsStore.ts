import { useEffect, useSyncExternalStore } from 'react'
import type { AppSettings, FollowUpQueueMode } from '@shared/types'

let value: AppSettings | null = null
let loaded = false
let followUpWriteVersion = 0
const listeners = new Set<() => void>()

function emit(): void {
  for (const l of listeners) l()
}

export const settingsStore = {
  get: (): AppSettings | null => value,
  ensureLoaded(): void {
    if (loaded) return
    loaded = true
    void window.api.settings.get().then((s) => {
      value = s
      emit()
      const readCodexConfig = window.api.chat?.codexRequest
      if (!readCodexConfig) return
      const writeVersion = followUpWriteVersion
      void readCodexConfig('config/read')
        .then(async (result) => {
          const mode = (result as { config?: { desktop?: { followUpQueueMode?: unknown } } }).config
            ?.desktop?.followUpQueueMode
          if ((mode === 'queue' || mode === 'steer') && writeVersion === followUpWriteVersion) {
            value = await window.api.settings.set({ followUpQueueMode: mode })
            emit()
          }
        })
        .catch((error) => console.warn('Could not read Codex follow-up behavior', error))
    })
  },
  async update(patch: Partial<AppSettings>): Promise<void> {
    if (patch.followUpQueueMode) {
      followUpWriteVersion += 1
      try {
        await window.api.chat.codexRequest('config/value/write', {
          keyPath: 'desktop.followUpQueueMode',
          value: patch.followUpQueueMode,
          mergeStrategy: 'upsert'
        })
      } catch (error) {
        console.warn('Could not update Codex follow-up behavior', error)
        return
      }
    }
    value = await window.api.settings.set(patch)
    emit()
  },
  subscribe(l: () => void): () => void {
    listeners.add(l)
    return () => listeners.delete(l)
  }
}

export const followUpQueueModes: readonly FollowUpQueueMode[] = ['steer', 'queue']

export function useSettings(): AppSettings | null {
  const v = useSyncExternalStore(settingsStore.subscribe, settingsStore.get)
  useEffect(() => settingsStore.ensureLoaded(), [])
  return v
}

/** Default directory for new sessions, with a safe synchronous fallback. */
export function useDefaultSessionDir(): string {
  const s = useSettings()
  return s?.defaultSessionDir ?? window.api.system.homeDir
}

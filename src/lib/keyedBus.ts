export interface KeyedBus<T> {
  emit(key: string, value: T): void
  subscribe(key: string, listener: (value: T) => void): () => void
}

/** Small typed event bus for routing pane-local events by session id. */
export function createKeyedBus<T>(): KeyedBus<T> {
  const listeners = new Map<string, Set<(value: T) => void>>()
  return {
    emit(key, value) {
      listeners.get(key)?.forEach((listener) => listener(value))
    },
    subscribe(key, listener) {
      let group = listeners.get(key)
      if (!group) {
        group = new Set()
        listeners.set(key, group)
      }
      group.add(listener)
      return () => {
        group.delete(listener)
        if (group.size === 0) listeners.delete(key)
      }
    }
  }
}

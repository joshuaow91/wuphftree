import type { ChatArtifact } from '@shared/types'

type Listener = (sessionId: string, artifact: ChatArtifact) => void
const listeners = new Set<Listener>()
type AvailableListener = (sessionId: string, artifacts: ChatArtifact[]) => void
const availableListeners = new Set<AvailableListener>()
const availableBySession = new Map<string, ChatArtifact[]>()

function canonicalUri(uri: string): string {
  if (!uri.startsWith('file:')) return uri
  try {
    const url = new URL(uri)
    if (url.protocol === 'file:' && (!url.hostname || url.hostname === 'localhost'))
      return decodeURIComponent(url.pathname)
  } catch {
    // Keep the original URI when it is not a valid URL.
  }
  return uri
}

export const artifactBus = {
  open(sessionId: string, artifact: ChatArtifact): void {
    for (const listener of listeners) listener(sessionId, artifact)
  },
  subscribe(listener: Listener): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
  announce(sessionId: string, artifacts: ChatArtifact[]): void {
    availableBySession.set(sessionId, artifacts)
    for (const listener of availableListeners) listener(sessionId, artifacts)
  },
  findByUri(sessionId: string, uri: string): ChatArtifact | undefined {
    const target = canonicalUri(uri)
    return availableBySession
      .get(sessionId)
      ?.find((artifact) => canonicalUri(artifact.uri) === target)
  },
  subscribeAvailable(listener: AvailableListener): () => void {
    availableListeners.add(listener)
    return () => availableListeners.delete(listener)
  }
}

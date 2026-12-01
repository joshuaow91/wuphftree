import type { ChatArtifact } from '@shared/types'
import { Icon } from '../components/Icon'
import { BrowserView } from './BrowserView'

function artifactUrl(uri: string): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(uri)) return uri
  return `file://${uri
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/')}`
}

export function artifactFilePath(uri: string): string | null {
  if (uri.startsWith('file:')) {
    try {
      const url = new URL(uri)
      if (url.protocol !== 'file:' || (url.hostname && url.hostname !== 'localhost')) return null
      return decodeURIComponent(url.pathname)
    } catch {
      return null
    }
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(uri)) return null
  return uri.startsWith('/') ? uri : null
}

export function artifactViewId(paneId: number, artifact: ChatArtifact): string {
  const isPlan =
    artifact.uri.startsWith('wuphftree-plan://') || artifact.title.toLowerCase() === 'plan.md'
  return `pane-${paneId}-${isPlan ? 'plan' : `artifact-${artifact.id}`}`
}

/** Native WebContentsViews paint above React. Hide them synchronously when their
 * workspace collapses instead of waiting for the renderer transition/effect. */
export function hideArtifactPreviews(paneId: number, artifacts: ChatArtifact[]): void {
  for (const artifact of artifacts)
    void window.api.browserView.setVisible(artifactViewId(paneId, artifact), false)
}

export function destroyArtifactPreviews(paneId: number, artifacts: ChatArtifact[]): void {
  for (const artifact of artifacts)
    void window.api.browserView.destroy(artifactViewId(paneId, artifact))
}

export function updateArtifactSessionOwner(
  owners: Map<number, string | undefined>,
  paneId: number,
  sessionId: string | undefined
): boolean {
  const changed = owners.has(paneId) && owners.get(paneId) !== sessionId
  owners.set(paneId, sessionId)
  return changed
}

export function ArtifactPreview({
  artifact,
  paneId,
  active
}: {
  artifact: ChatArtifact
  paneId: number
  active: boolean
}): JSX.Element {
  const filePath = artifactFilePath(artifact.uri)
  return (
    <div className="pane-artifact-preview">
      {filePath && (
        <div className="pane-artifact-preview-header">
          <span className="pane-artifact-preview-name">{artifact.title}</span>
          <button
            type="button"
            className="pane-artifact-preview-reveal"
            title="Reveal source in Finder"
            aria-label="Reveal source in Finder"
            onClick={() => void window.api.system.revealPath(filePath)}
          >
            <Icon name="folder" size={15} />
          </button>
        </div>
      )}
      <div className="pane-artifact-preview-content">
        <BrowserView
          viewId={artifactViewId(paneId, artifact)}
          src={artifactUrl(artifact.uri)}
          active={active}
          editableAddress={false}
          hideNavigation={filePath != null}
        />
      </div>
    </div>
  )
}

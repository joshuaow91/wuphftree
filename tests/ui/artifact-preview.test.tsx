import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/panes/BrowserView', () => ({
  BrowserView: (props: Record<string, unknown>) => (
    <div
      data-testid="artifact-browser"
      data-view-id={String(props.viewId)}
      data-src={String(props.src)}
      data-hide-navigation={String(props.hideNavigation)}
    />
  )
}))

import {
  ArtifactPreview,
  destroyArtifactPreviews,
  hideArtifactPreviews,
  updateArtifactSessionOwner
} from '../../src/panes/ArtifactPreview'

describe('Artifact preview', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        system: { revealPath: vi.fn() },
        browserView: {
          setVisible: vi.fn().mockResolvedValue(undefined),
          destroy: vi.fn().mockResolvedValue(undefined)
        }
      }
    })
  })

  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('renders a local HTML file without browser chrome and reveals it in Finder', () => {
    render(
      <ArtifactPreview
        artifact={{ id: 'gallery', title: 'Gallery', kind: 'html', uri: '/tmp/gallery/index.html' }}
        paneId={4}
        active
      />
    )

    const browser = screen.getByTestId('artifact-browser')
    expect(browser.dataset.src).toBe('file:///tmp/gallery/index.html')
    expect(browser.dataset.hideNavigation).toBe('true')
    expect(
      document.querySelector('.pane-artifact-preview-header + .pane-artifact-preview-content')
    ).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Reveal source in Finder' }))
    expect(window.api.system.revealPath).toHaveBeenCalledWith('/tmp/gallery/index.html')
  })

  it('round-trips reserved characters and Unicode in local file paths', () => {
    const path = '/tmp/Gallery #1 100%/日本?.html'
    render(
      <ArtifactPreview
        artifact={{ id: 'gallery', title: 'Gallery', kind: 'html', uri: path }}
        paneId={4}
        active
      />
    )

    expect(screen.getByTestId('artifact-browser').dataset.src).toBe(
      'file:///tmp/Gallery%20%231%20100%25/%E6%97%A5%E6%9C%AC%3F.html'
    )
    fireEvent.click(screen.getByRole('button', { name: 'Reveal source in Finder' }))
    expect(window.api.system.revealPath).toHaveBeenCalledWith(path)
  })

  it('accepts localhost file URLs and reveals their decoded path', () => {
    render(
      <ArtifactPreview
        artifact={{
          id: 'gallery',
          title: 'Gallery',
          kind: 'html',
          uri: 'file://localhost/tmp/Gallery%20%231.html'
        }}
        paneId={4}
        active
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Reveal source in Finder' }))
    expect(window.api.system.revealPath).toHaveBeenCalledWith('/tmp/Gallery #1.html')
  })

  it('keeps navigation for remote URL artifacts and does not show a Finder action', () => {
    render(
      <ArtifactPreview
        artifact={{ id: 'site', title: 'Site', kind: 'url', uri: 'https://example.com' }}
        paneId={4}
        active
      />
    )

    expect(screen.getByTestId('artifact-browser').dataset.hideNavigation).toBe('false')
    expect(screen.queryByRole('button', { name: 'Reveal source in Finder' })).toBeNull()
  })

  it('hides every native artifact view before collapsing its workspace', () => {
    hideArtifactPreviews(4, [
      { id: 'gallery', title: 'Gallery', kind: 'html', uri: '/tmp/gallery.html' },
      { id: 'plan', title: 'Plan', kind: 'document', uri: 'wuphftree-plan://session' }
    ])

    expect(window.api.browserView.setVisible).toHaveBeenCalledWith('pane-4-artifact-gallery', false)
    expect(window.api.browserView.setVisible).toHaveBeenCalledWith('pane-4-plan', false)
  })

  it('destroys native artifact views when their owning session leaves the pane', () => {
    destroyArtifactPreviews(4, [
      { id: 'gallery', title: 'Gallery', kind: 'html', uri: '/tmp/gallery.html' }
    ])
    expect(window.api.browserView.destroy).toHaveBeenCalledWith('pane-4-artifact-gallery')
  })

  it('detects a reused pane even when its first owner has no session id', () => {
    const owners = new Map<number, string | undefined>()

    expect(updateArtifactSessionOwner(owners, 4, undefined)).toBe(false)
    expect(updateArtifactSessionOwner(owners, 4, 'next-session')).toBe(true)
    expect(updateArtifactSessionOwner(owners, 4, 'next-session')).toBe(false)
  })
})

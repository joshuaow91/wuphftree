import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/lib/settingsStore', () => ({
  useSettings: () => ({
    browserDownloadPath: '/tmp/downloads',
    browserAskWhereToSave: false,
    browserFullCdpAccess: true,
    browserAllowedSites: [],
    browserBlockedSites: []
  }),
  settingsStore: { update: vi.fn() }
}))

import { BrowserMenu } from '../../src/panes/BrowserMenu'

const anchor = {
  x: 700,
  y: 10,
  top: 10,
  left: 700,
  right: 730,
  bottom: 40,
  width: 30,
  height: 30,
  toJSON: () => ({})
} as DOMRect

function props() {
  return {
    anchor,
    zoom: 100,
    device: false,
    onClose: vi.fn(),
    onFind: vi.fn(),
    onPrint: vi.fn(),
    onCapture: vi.fn(),
    onZoom: vi.fn(),
    onDevice: vi.fn(),
    onDevTools: vi.fn(),
    onImport: vi.fn(),
    onOpenExternal: vi.fn(),
    onOpenChrome: vi.fn(),
    onNavigate: vi.fn()
  }
}

beforeEach(() => {
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      browser: {
        history: vi
          .fn()
          .mockResolvedValue([
            { url: 'https://example.com', title: 'Example', visits: 2, last: 1 }
          ]),
        removeHistory: vi.fn().mockResolvedValue(undefined),
        downloads: vi.fn().mockResolvedValue([]),
        clearData: vi.fn().mockResolvedValue(undefined),
        showDownloads: vi.fn().mockResolvedValue(undefined),
        showDownload: vi.fn().mockResolvedValue(undefined)
      },
      system: { pickDirectory: vi.fn().mockResolvedValue(null) }
    }
  })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('BrowserMenu', () => {
  it('runs page actions and closes when clicking outside', async () => {
    const menuProps = props()
    render(<BrowserMenu {...menuProps} />)

    fireEvent.click(screen.getByText('Print'))
    expect(menuProps.onPrint).toHaveBeenCalledOnce()
    expect(menuProps.onClose).toHaveBeenCalledOnce()

    cleanup()
    const second = props()
    render(<BrowserMenu {...second} />)
    fireEvent.mouseDown(screen.getByTestId('browser-menu-dismiss-layer'))
    expect(second.onClose).toHaveBeenCalledOnce()
  })

  it('opens history, navigates to a row, and supports removal', async () => {
    const menuProps = props()
    render(<BrowserMenu {...menuProps} />)
    fireEvent.click(screen.getByText('History'))

    await screen.findByText('Example')
    fireEvent.click(screen.getByLabelText('Remove Example'))
    await waitFor(() =>
      expect(window.api.browser.removeHistory).toHaveBeenCalledWith('https://example.com')
    )
    expect(screen.queryByText('Example')).toBeNull()
  })

  it('exposes device mode and browser settings', () => {
    const menuProps = props()
    render(<BrowserMenu {...menuProps} />)
    fireEvent.click(screen.getByText('Show device toolbar'))
    expect(menuProps.onDevice).toHaveBeenCalledOnce()
    expect(menuProps.onClose).toHaveBeenCalledOnce()

    cleanup()
    render(<BrowserMenu {...props()} />)
    fireEvent.click(screen.getByText('Browser settings'))
    expect(screen.getByText('Download location')).toBeTruthy()
    expect(screen.getByText('Enable full CDP access')).toBeTruthy()
  })

  it('opens the current page in Chrome', () => {
    const menuProps = props()
    render(<BrowserMenu {...menuProps} />)
    fireEvent.click(screen.getByText('Open in Chrome'))
    expect(menuProps.onOpenChrome).toHaveBeenCalledOnce()
    expect(menuProps.onClose).toHaveBeenCalledOnce()
  })

  it('opens cookie import choices as a submenu in the browser menu', () => {
    const menuProps = props()
    render(<BrowserMenu {...menuProps} />)

    const importRow = screen.getByRole('button', { name: 'Import browser cookies…' })
    expect(screen.queryByRole('menuitem', { name: 'Import from Chrome' })).toBeNull()
    fireEvent.mouseEnter(importRow.parentElement as HTMLElement)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Import from Chrome' }))

    expect(menuProps.onImport).toHaveBeenCalledWith('chrome')
    expect(menuProps.onClose).toHaveBeenCalledOnce()
  })
})

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BrowserView } from '../../src/panes/BrowserView'

const setVisible = vi.fn().mockResolvedValue(undefined)
let shortcutHandler: ((event: { id: string; action: string }) => void) | undefined
let stateHandler: ((event: any) => void) | undefined

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      disconnect(): void {}
    }
  )
  Object.defineProperty(HTMLElement.prototype, 'offsetParent', {
    configurable: true,
    get() {
      return document.body
    }
  })
  HTMLElement.prototype.getBoundingClientRect = vi.fn(() => ({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: 800,
    bottom: 600,
    width: 800,
    height: 600,
    toJSON: () => ({})
  }))
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      browserView: {
        create: vi.fn().mockResolvedValue(42),
        setBounds: vi.fn().mockResolvedValue(undefined),
        setVisible,
        onState: vi.fn((handler) => {
          stateHandler = handler
          return vi.fn()
        }),
        onFindResult: vi.fn(() => vi.fn()),
        onShortcut: vi.fn((handler) => {
          shortcutHandler = handler
          return vi.fn()
        }),
        loadURL: vi.fn(),
        reload: vi.fn(),
        goBack: vi.fn(),
        goForward: vi.fn(),
        stop: vi.fn(),
        stopFind: vi.fn(),
        find: vi.fn(),
        pickElement: vi.fn(),
        snapshot: vi.fn().mockResolvedValue('data:image/png;base64,cGFnZQ=='),
        deviceState: vi
          .fn()
          .mockResolvedValue({ enabled: false, width: 390, height: 844, scale: 3 }),
        device: vi.fn().mockResolvedValue(undefined),
        zoomTo: vi.fn().mockResolvedValue(75)
      },
      browser: {
        history: vi.fn().mockResolvedValue([]),
        suggest: vi.fn().mockResolvedValue([]),
        importSession: vi.fn()
      },
      system: {
        openInChrome: vi.fn().mockResolvedValue(undefined),
        openInBrave: vi.fn().mockResolvedValue(undefined)
      },
      settings: {
        get: vi.fn().mockResolvedValue({}),
        update: vi.fn().mockResolvedValue({})
      }
    }
  })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  shortcutHandler = undefined
  stateHandler = undefined
})

describe('BrowserView visibility', () => {
  it('does not reload when a page URL change is echoed through the controlled tab', async () => {
    const initialUrl = 'http://wt-6.localhost:7420/outreach-ai/create'
    const stepUrl = `${initialUrl}?step=2`
    function ControlledTab() {
      const [url, setUrl] = useState(initialUrl)
      return <BrowserView viewId="wizard" src={url} active onUrl={setUrl} />
    }
    render(<ControlledTab />)
    await waitFor(() => expect(window.api.browserView.create).toHaveBeenCalled())
    act(() =>
      stateHandler?.({
        id: 'wizard',
        url: stepUrl,
        title: 'Create campaign',
        loading: false,
        canGoBack: true,
        canGoForward: false
      })
    )
    expect(window.api.browserView.loadURL).not.toHaveBeenCalled()
    expect((screen.getByPlaceholderText('Search or enter a URL…') as HTMLInputElement).value).toBe(
      stepUrl
    )
  })

  it('keeps the native page at full width inside the side workspace', async () => {
    HTMLElement.prototype.getBoundingClientRect = vi.fn(() => {
      return {
        x: 200,
        y: 0,
        left: 200,
        top: 0,
        right: 800,
        bottom: 600,
        width: 600,
        height: 600,
        toJSON: () => ({})
      }
    })
    render(
      <div className="tab-content">
        <aside className="pane-side-workspace">
          <BrowserView viewId="pane-resize-clearance" src="https://example.com" active />
        </aside>
      </div>
    )

    await waitFor(() =>
      expect(window.api.browserView.setBounds).toHaveBeenCalledWith('pane-resize-clearance', {
        x: 200,
        y: 0,
        width: 600,
        height: 600
      })
    )
  })

  it('shows and positions a new native view when the view id changes', async () => {
    const { rerender } = render(
      <div className="tab-content">
        <BrowserView viewId="artifact-one" src="file:///tmp/one.html" active hideNavigation />
      </div>
    )
    await waitFor(() => expect(setVisible).toHaveBeenCalledWith('artifact-one', true))

    rerender(
      <div className="tab-content">
        <BrowserView viewId="artifact-two" src="file:///tmp/two.html" active hideNavigation />
      </div>
    )

    await waitFor(() => expect(setVisible).toHaveBeenCalledWith('artifact-two', true))
    expect(window.api.browserView.setBounds).toHaveBeenCalledWith(
      'artifact-two',
      expect.objectContaining({ width: 800, height: 600 })
    )
  })

  it('imports cookies for the current site from the browser menu', async () => {
    ;(window.api.browser.importSession as any).mockResolvedValueOnce({
      set: 2,
      hosts: ['.example.com'],
      authCookies: []
    })
    render(
      <div className="tab-content">
        <BrowserView viewId="pane-cookie-import" src="https://app.example.com/account" active />
      </div>
    )

    fireEvent.click(screen.getByRole('button', { name: 'Customize and control browser' }))
    const importRow = await screen.findByRole('button', { name: 'Import browser cookies…' })
    fireEvent.mouseEnter(importRow.parentElement as HTMLElement)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Import from Brave' }))

    expect(window.api.browser.importSession).toHaveBeenCalledWith(
      'brave',
      'https://app.example.com/account'
    )
    await waitFor(() =>
      expect(window.api.browserView.reload).toHaveBeenCalledWith('pane-cookie-import')
    )
  })

  it('replays a preview URL that arrives before native view creation finishes', async () => {
    let finishCreate!: (webContentsId: number) => void
    ;(window.api.browserView.create as any).mockReturnValueOnce(
      new Promise<number>((resolve) => {
        finishCreate = resolve
      })
    )
    const { rerender } = render(
      <div className="tab-content">
        <BrowserView viewId="pane-preview" src="about:blank" active />
      </div>
    )
    rerender(
      <div className="tab-content">
        <BrowserView viewId="pane-preview" src="http://wt-4.localhost:7420" active />
      </div>
    )
    finishCreate(42)
    await waitFor(() =>
      expect(window.api.browserView.loadURL).toHaveBeenCalledWith(
        'pane-preview',
        'http://wt-4.localhost:7420'
      )
    )
  })

  it('ignores a stale empty-page event after controlled preview navigation', () => {
    const onUrl = vi.fn()
    const { rerender } = render(
      <div className="tab-content">
        <BrowserView viewId="pane-controlled-preview" src="about:blank" active onUrl={onUrl} />
      </div>
    )
    rerender(
      <div className="tab-content">
        <BrowserView
          viewId="pane-controlled-preview"
          src="http://wt-4.localhost:7420"
          active
          onUrl={onUrl}
        />
      </div>
    )
    stateHandler?.({
      id: 'pane-controlled-preview',
      url: 'about:blank',
      title: 'New tab',
      loading: false,
      canGoBack: false,
      canGoForward: false
    })
    expect(onUrl).not.toHaveBeenCalled()

    stateHandler?.({
      id: 'pane-controlled-preview',
      url: 'http://wt-4.localhost:7420',
      title: 'Dashboard',
      loading: false,
      canGoBack: false,
      canGoForward: false
    })
    expect(onUrl).toHaveBeenCalledWith('http://wt-4.localhost:7420')

    stateHandler?.({
      id: 'pane-controlled-preview',
      url: 'about:blank',
      title: 'New tab',
      loading: false,
      canGoBack: false,
      canGoForward: false
    })
    stateHandler?.({
      id: 'pane-controlled-preview',
      url: '',
      title: '',
      loading: false,
      canGoBack: false,
      canGoForward: false
    })
    expect(onUrl).toHaveBeenCalledTimes(1)
  })

  it('uses the real address bar and suggestions to leave the empty tab state', async () => {
    ;(window.api.browser.suggest as any).mockResolvedValueOnce([
      { title: 'Example', url: 'https://example.com' }
    ])
    render(
      <div className="tab-content">
        <BrowserView viewId="pane-empty" src="about:blank" active />
      </div>
    )

    expect(screen.getByText('Start browsing')).toBeTruthy()
    const address = screen.getByRole<HTMLInputElement>('textbox')
    expect(address.value).toBe('')
    fireEvent.change(address, { target: { value: 'example.com' } })
    expect(await screen.findByText('Example')).toBeTruthy()
    fireEvent.keyDown(address, { key: 'Enter' })
    expect(window.api.browserView.loadURL).toHaveBeenCalledWith('pane-empty', 'https://example.com')
    stateHandler?.({
      id: 'pane-empty',
      url: 'about:blank',
      title: '',
      loading: true,
      canGoBack: false,
      canGoForward: false
    })
    expect(screen.queryByText('Start browsing')).toBeNull()
  })

  it('opens site information and normalizes external-browser addresses', async () => {
    render(
      <div className="tab-content">
        <BrowserView viewId="pane-controls" src="https://example.com/path" active />
      </div>
    )
    fireEvent.click(screen.getByRole('button', { name: 'View site information' }))
    expect(await screen.findByText('Connection is secure')).toBeTruthy()
    fireEvent.mouseDown(document.body)
    expect(screen.queryByText('example.com')).toBeNull()

    const address = screen.getByRole('textbox')
    fireEvent.change(address, { target: { value: 'example.org/new' } })
    fireEvent.click(screen.getByRole('button', { name: 'Open in external browser' }))
    expect(window.api.system.openInChrome).toHaveBeenCalledWith('https://example.org/new')
  })

  it('does not describe an HTTP page as secure', async () => {
    render(
      <div className="tab-content">
        <BrowserView viewId="pane-http" src="http://example.com" active />
      </div>
    )
    fireEvent.click(screen.getByRole('button', { name: 'View site information' }))
    expect(await screen.findByText('Connection is not secure')).toBeTruthy()
  })

  it('uses one address control to navigate both comparison views', () => {
    const { container } = render(
      <div className="tab-content">
        <BrowserView
          viewId="pane-primary"
          linkedViewId="pane-comparison"
          src="https://example.com"
          active
        />
        <BrowserView viewId="pane-comparison" src="https://example.com" active hideNavigation />
      </div>
    )
    expect(container.querySelectorAll('.browser-bar:not(.is-hidden)')).toHaveLength(1)
    const address = container.querySelector<HTMLInputElement>(
      '.browser-bar:not(.is-hidden) .address'
    )!
    fireEvent.change(address, { target: { value: 'https://shared.example/page' } })
    fireEvent.keyDown(address, { key: 'Enter' })
    expect(window.api.browserView.loadURL).toHaveBeenCalledWith(
      'pane-primary',
      'https://shared.example/page'
    )
    expect(window.api.browserView.loadURL).toHaveBeenCalledWith(
      'pane-comparison',
      'https://shared.example/page'
    )
  })

  it('forwards keyboard navigation and stops when either comparison view is loading', () => {
    render(
      <div className="tab-content">
        <BrowserView
          viewId="pane-primary"
          linkedViewId="pane-comparison"
          linkedLoading
          src="https://example.com"
          active
        />
      </div>
    )
    shortcutHandler?.({ id: 'pane-primary', action: 'reload' })
    expect(window.api.browserView.reload).toHaveBeenCalledWith('pane-primary')
    expect(window.api.browserView.reload).toHaveBeenCalledWith('pane-comparison')
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    expect(window.api.browserView.stop).toHaveBeenCalledWith('pane-primary')
    expect(window.api.browserView.stop).toHaveBeenCalledWith('pane-comparison')
  })

  it('offers comparison only inside the opt-in device toolbar', async () => {
    const onCompare = vi.fn()
    const { rerender } = render(
      <div className="tab-content">
        <BrowserView
          viewId="pane-device-compare"
          src="https://example.com"
          active
          onCompare={onCompare}
        />
      </div>
    )
    expect(screen.queryByRole('button', { name: 'Add desktop comparison view' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Customize and control browser' }))
    fireEvent.click(await screen.findByText('Show device toolbar'))
    fireEvent.click(screen.getByRole('button', { name: 'Add desktop comparison view' }))
    expect(onCompare).toHaveBeenCalledOnce()
    rerender(
      <div className="tab-content">
        <BrowserView
          viewId="pane-device-compare"
          src="https://example.com"
          active
          onCompare={onCompare}
          comparisonActive
        />
      </div>
    )
    fireEvent.click(screen.getByRole('button', { name: 'Close device toolbar' }))
    expect(onCompare).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('button', { name: 'Close comparison view' })).toBeNull()
  })

  it('keeps the native page visible while browser options are open', async () => {
    const { container } = render(
      <div className="tab-content">
        <BrowserView viewId="pane-menu" src="https://example.com" active />
      </div>
    )
    await waitFor(() => expect(setVisible).toHaveBeenLastCalledWith('pane-menu', true))
    fireEvent.click(screen.getByRole('button', { name: 'Customize and control browser' }))
    expect(await screen.findByText('Find in page')).toBeTruthy()
    expect(window.api.browserView.snapshot).toHaveBeenCalledWith('pane-menu')
    expect(container.querySelector('.browser-menu-snapshot')).toBeTruthy()
    expect(setVisible).toHaveBeenLastCalledWith('pane-menu', false)
  })

  it('keeps the primary page visible and clears the linked native layer for a comparison menu', async () => {
    render(
      <div className="tab-content">
        <BrowserView
          viewId="pane-menu-primary"
          linkedViewId="pane-menu-secondary"
          src="https://example.com"
          active
        />
      </div>
    )
    fireEvent.click(screen.getByRole('button', { name: 'Customize and control browser' }))
    await screen.findByText('Find in page')
    expect(setVisible).toHaveBeenCalledWith('pane-menu-secondary', false)
    expect(setVisible).toHaveBeenCalledWith('pane-menu-primary', false)
    fireEvent.mouseDown(screen.getByTestId('browser-menu-dismiss-layer'))
    await waitFor(() => expect(setVisible).toHaveBeenCalledWith('pane-menu-secondary', true))
  })

  it('hides other native browser panes while a browser submenu crosses their boundary', async () => {
    render(
      <div className="tab-content">
        <BrowserView viewId="pane-menu-owner" src="https://example.com" active />
        <BrowserView viewId="pane-menu-neighbor" src="https://example.org" active />
      </div>
    )
    await waitFor(() => expect(setVisible).toHaveBeenCalledWith('pane-menu-neighbor', true))

    fireEvent.click(screen.getAllByRole('button', { name: 'Customize and control browser' })[0])
    await screen.findByRole('button', { name: 'Import browser cookies…' })

    expect(setVisible).toHaveBeenCalledWith('pane-menu-neighbor', false)
  })

  it('does not open a broken menu when the native page snapshot fails', async () => {
    ;(window.api.browserView.snapshot as any).mockRejectedValueOnce(new Error('capture failed'))
    render(
      <div className="tab-content">
        <BrowserView viewId="pane-menu-failure" src="https://example.com" active />
      </div>
    )
    fireEvent.click(screen.getByRole('button', { name: 'Customize and control browser' }))
    await waitFor(() => expect(window.api.browserView.snapshot).toHaveBeenCalled())
    expect(screen.queryByText('Find in page')).toBeNull()
  })

  it('hides the linked native view while shared URL suggestions are open', async () => {
    ;(window.api.browser.suggest as any).mockResolvedValueOnce([
      { title: 'Dashboard', url: 'https://dashboard.example' }
    ])
    render(
      <div className="tab-content">
        <BrowserView
          viewId="pane-suggest-primary"
          linkedViewId="pane-suggest-secondary"
          src="https://example.com"
          active
        />
      </div>
    )
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'dash' } })
    expect(await screen.findByText('Dashboard')).toBeTruthy()
    expect(setVisible).toHaveBeenCalledWith('pane-suggest-secondary', false)
  })

  it('uses one shared device toolbar and symmetric resize rails for a comparison', async () => {
    const onCompare = vi.fn()
    const onLinkedDeviceChange = vi.fn()
    const { container } = render(
      <div className="tab-content">
        <BrowserView
          viewId="pane-shared-primary"
          linkedViewId="pane-shared-secondary"
          linkedDevice={{ width: 1280, height: 800, scale: 1 }}
          onLinkedDeviceChange={onLinkedDeviceChange}
          src="https://example.com"
          active
          initialDevice={{ width: 390, height: 844, scale: 3 }}
          onCompare={onCompare}
          comparisonActive
        />
        <BrowserView
          viewId="pane-shared-secondary"
          src="https://example.com"
          active
          hideNavigation
          hideDeviceToolbar
          initialDevice={{ width: 1280, height: 800, scale: 1 }}
        />
      </div>
    )
    await waitFor(() =>
      expect(container.querySelectorAll('.browser-device-toolbar')).toHaveLength(1)
    )
    expect(screen.getByRole('combobox', { name: 'Second device preset' })).toBeTruthy()
    expect(screen.getAllByRole('button', { name: /Resize viewport from/ })).toHaveLength(10)
    fireEvent.change(screen.getByRole('combobox', { name: 'Second device preset' }), {
      target: { value: '390x844x3' }
    })
    expect(window.api.browserView.device).toHaveBeenCalledWith('pane-shared-secondary', {
      enabled: true,
      width: 390,
      height: 844,
      scale: 3
    })
    expect(onLinkedDeviceChange).toHaveBeenCalledWith({ width: 390, height: 844, scale: 3 })
    fireEvent.change(screen.getByRole('combobox', { name: 'Second page zoom' }), {
      target: { value: '75' }
    })
    expect(window.api.browserView.zoomTo).toHaveBeenCalledWith('pane-shared-secondary', 75)
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Second viewport width' }), {
      target: { value: '-5' }
    })
    expect(
      (screen.getByRole('spinbutton', { name: 'Second viewport width' }) as HTMLInputElement).value
    ).toBe('-5')
    fireEvent.blur(screen.getByRole('spinbutton', { name: 'Second viewport width' }))
    expect(onLinkedDeviceChange).toHaveBeenLastCalledWith({ width: 240, height: 800, scale: 1 })
    fireEvent.mouseDown(screen.getAllByRole('button', { name: 'Resize viewport from right' })[0], {
      clientX: 100
    })
    fireEvent.mouseMove(document, { clientX: 110 })
    fireEvent.mouseUp(document)
    expect(window.api.browserView.device).toHaveBeenCalledWith('pane-shared-primary', {
      enabled: true,
      width: 410,
      height: 844,
      scale: 3
    })
    expect((container.querySelector('.browser-device-frame') as HTMLElement).style.height).toBe(
      '866px'
    )
    expect(document.body.classList.contains('browser-device-resizing')).toBe(false)
    fireEvent.mouseDown(screen.getAllByRole('button', { name: 'Resize viewport from bottom' })[0], {
      clientY: 100
    })
    fireEvent.mouseMove(document, { clientY: 120 })
    fireEvent.mouseUp(document)
    expect(window.api.browserView.device).toHaveBeenCalledWith('pane-shared-primary', {
      enabled: true,
      width: 410,
      height: 864,
      scale: 3
    })
    expect((container.querySelector('.browser-device-frame') as HTMLElement).style.height).toBe(
      '886px'
    )
    fireEvent.click(screen.getByRole('button', { name: 'Close comparison view' }))
    expect(onCompare).toHaveBeenCalledOnce()
  })

  it('stays hidden after a layout event when its workspace becomes inactive', async () => {
    const { rerender } = render(
      <div className="tab-content">
        <BrowserView viewId="pane-1-b-0" src="https://example.com" active />
      </div>
    )
    await waitFor(() => expect(setVisible).toHaveBeenLastCalledWith('pane-1-b-0', true))

    rerender(
      <div className="tab-content">
        <BrowserView viewId="pane-1-b-0" src="https://example.com" active={false} />
      </div>
    )
    await waitFor(() => expect(setVisible).toHaveBeenLastCalledWith('pane-1-b-0', false))

    document.dispatchEvent(new Event('transitionend', { bubbles: true }))
    await new Promise((resolve) => requestAnimationFrame(resolve))
    expect(setVisible).toHaveBeenLastCalledWith('pane-1-b-0', false)
  })

  it('does not activate a native view that finishes creating after its workspace hides', async () => {
    let finishCreate!: (webContentsId: number) => void
    ;(window.api.browserView.create as any).mockImplementation(
      () => new Promise<number>((resolve) => (finishCreate = resolve))
    )
    const onActivate = vi.fn()
    const { rerender } = render(
      <div className="tab-content">
        <BrowserView viewId="pane-1-b-0" src="https://example.com" active onActivate={onActivate} />
      </div>
    )

    rerender(
      <div className="tab-content">
        <BrowserView
          viewId="pane-1-b-0"
          src="https://example.com"
          active={false}
          onActivate={onActivate}
        />
      </div>
    )
    finishCreate(42)
    await waitFor(() => expect(window.api.browserView.setVisible).toHaveBeenCalled())
    expect(onActivate).not.toHaveBeenCalled()
  })
})

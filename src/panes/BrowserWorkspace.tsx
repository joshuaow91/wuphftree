import { useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import type { PickedElement } from '@shared/types'
import { Icon } from '../components/Icon'
import { browserRouter } from '../lib/browserRouter'
import { BrowserView } from './BrowserView'

export interface BrowserTab {
  id: number
  url: string
  title: string
  favicon?: string
  error?: string
}

interface DeviceSize {
  width: number
  height: number
  scale: number
}

export function BrowserWorkspace({
  viewId,
  tabs,
  activeTabId,
  active: workspaceActive = true,
  onActivate,
  onPick,
  onAddTab,
  onCloseTab,
  onUpdateTab
}: {
  viewId: string
  tabs: BrowserTab[]
  activeTabId: number
  active?: boolean
  onActivate?: (webContentsId: number) => void
  onPick?: (element: PickedElement) => void
  onAddTab: (url?: string) => void
  onCloseTab: (id: number) => void
  onUpdateTab: (id: number, patch: Partial<Omit<BrowserTab, 'id'>>) => void
}) {
  const [comparisonTabs, setComparisonTabs] = useState<Set<number>>(() => new Set())
  const [comparisonRatios, setComparisonRatios] = useState<Record<number, number>>({})
  const [comparisonLoading, setComparisonLoading] = useState<Record<number, boolean>>({})
  const [comparisonDevices, setComparisonDevices] = useState<Record<number, DeviceSize>>({})
  const [comparisonZoom, setComparisonZoom] = useState<Record<number, number>>({})
  const deviceWidths = useRef<Record<number, { primary: number; comparison: number }>>({})
  const comparisonHosts = useRef<Record<number, HTMLDivElement | null>>({})
  const comparisonResizeCleanup = useRef<(() => void) | null>(null)
  const webContents = useRef(new Map<number, Set<number>>())
  const onAddTabRef = useRef(onAddTab)
  onAddTabRef.current = onAddTab
  // Browser pages are native WebContentsViews, not DOM children. Hide every tab
  // from the workspace owner before React paints a collapsed workspace; relying
  // only on the selected BrowserView's passive effect leaves the native layer
  // visible when the whole side workspace goes to zero width.
  useLayoutEffect(() => {
    if (workspaceActive) return
    for (const tab of tabs) {
      void window.api.browserView.setVisible(`${viewId}-${tab.id}`, false)
      if (comparisonTabs.has(tab.id)) {
        void window.api.browserView.setVisible(`${viewId}-${tab.id}-compare`, false)
      }
    }
  }, [comparisonTabs, tabs, viewId, workspaceActive])

  useLayoutEffect(
    () => () => {
      comparisonResizeCleanup.current?.()
      void window.api.browserView.destroyPrefix(`${viewId}-`)
    },
    [viewId]
  )

  useLayoutEffect(
    () =>
      browserRouter.register({
        ownsWc: (id) => [...webContents.current.values()].some((ids) => ids.has(id)),
        addTab: (url) => onAddTabRef.current(url)
      }),
    []
  )

  const registerWebContents = (tabId: number, webContentsId: number): void => {
    const ids = webContents.current.get(tabId) ?? new Set<number>()
    ids.add(webContentsId)
    webContents.current.set(tabId, ids)
    onActivate?.(webContentsId)
  }

  const closeTab = (id: number): void => {
    comparisonResizeCleanup.current?.()
    setComparisonLoading((current) => ({ ...current, [id]: false }))
    void window.api.browserView.destroy(`${viewId}-${id}`)
    void window.api.browserView.destroy(`${viewId}-${id}-compare`)
    webContents.current.delete(id)
    setComparisonTabs((current) => {
      const next = new Set(current)
      next.delete(id)
      return next
    })
    onCloseTab(id)
  }
  const toggleComparison = (id: number): void => {
    comparisonResizeCleanup.current?.()
    setComparisonTabs((current) => {
      const next = new Set(current)
      if (next.has(id)) {
        next.delete(id)
        setComparisonLoading((loading) => ({ ...loading, [id]: false }))
        void window.api.browserView.destroy(`${viewId}-${id}-compare`)
      } else next.add(id)
      return next
    })
  }
  const updateDeviceWidth = (id: number, side: 'primary' | 'comparison', width: number): void => {
    const current = deviceWidths.current[id] ?? { primary: 1280, comparison: 1280 }
    const next = { ...current, [side]: width }
    deviceWidths.current[id] = next
    const available = Math.max(1, (comparisonHosts.current[id]?.clientWidth ?? 0) - 7)
    const ratio =
      available > 1
        ? side === 'primary'
          ? Math.min(0.85, Math.max(0.15, width / available))
          : Math.min(0.85, Math.max(0.15, 1 - width / available))
        : Math.min(0.8, Math.max(0.2, next.primary / (next.primary + next.comparison)))
    setComparisonRatios((ratios) => ({ ...ratios, [id]: ratio }))
  }
  const startComparisonResize = (id: number, event: ReactMouseEvent<HTMLDivElement>): void => {
    event.preventDefault()
    const container = event.currentTarget.parentElement
    if (!container) return
    const move = (moveEvent: MouseEvent): void => {
      const bounds = container.getBoundingClientRect()
      const ratio = Math.min(0.85, Math.max(0.15, (moveEvent.clientX - bounds.left) / bounds.width))
      setComparisonRatios((ratios) => ({ ...ratios, [id]: ratio }))
    }
    comparisonResizeCleanup.current?.()
    const stop = (): void => {
      document.removeEventListener('mousemove', move)
      document.removeEventListener('mouseup', stop)
      window.removeEventListener('blur', stop)
      document.body.classList.remove('browser-comparison-resizing')
      comparisonResizeCleanup.current = null
    }
    comparisonResizeCleanup.current = stop
    document.body.classList.add('browser-comparison-resizing')
    document.addEventListener('mousemove', move)
    document.addEventListener('mouseup', stop)
    window.addEventListener('blur', stop)
  }

  return (
    <div className="browser-workspace">
      <div className="browser-workspace-pages">
        {tabs.length === 0 ? (
          <button className="browser-workspace-empty" onClick={() => onAddTab()}>
            <Icon name="globe" size={24} />
            <span>Open a browser tab</span>
          </button>
        ) : (
          tabs.map((tab) => (
            <div
              key={tab.id}
              className={`${tab.id === activeTabId ? 'on' : ''}${comparisonTabs.has(tab.id) ? ' browser-comparing' : ''}`}
            >
              {tab.error ? (
                <div
                  className="pane-diff-stub"
                  style={{ whiteSpace: 'pre-wrap', padding: 16, textAlign: 'center' }}
                >
                  {tab.error}
                </div>
              ) : (
                <div
                  className="browser-comparison-panes"
                  ref={(element) => {
                    comparisonHosts.current[tab.id] = element
                  }}
                >
                  <div
                    className="browser-comparison-view"
                    style={
                      comparisonTabs.has(tab.id)
                        ? { flexGrow: comparisonRatios[tab.id] ?? 0.5 }
                        : undefined
                    }
                  >
                    <BrowserView
                      viewId={`${viewId}-${tab.id}`}
                      src={tab.url}
                      active={workspaceActive && tab.id === activeTabId}
                      editableAddress
                      onActivate={(id) => registerWebContents(tab.id, id)}
                      onPick={onPick}
                      onNewTab={onAddTab}
                      onCloseTab={() => closeTab(tab.id)}
                      onCompare={() => toggleComparison(tab.id)}
                      comparisonActive={comparisonTabs.has(tab.id)}
                      linkedViewId={
                        comparisonTabs.has(tab.id) ? `${viewId}-${tab.id}-compare` : undefined
                      }
                      linkedLoading={
                        comparisonTabs.has(tab.id) && (comparisonLoading[tab.id] ?? false)
                      }
                      linkedDevice={
                        comparisonTabs.has(tab.id)
                          ? (comparisonDevices[tab.id] ?? {
                              width: 1280,
                              height: 800,
                              scale: 1
                            })
                          : undefined
                      }
                      onLinkedDeviceChange={(device) => {
                        setComparisonDevices((current) => ({ ...current, [tab.id]: device }))
                        updateDeviceWidth(tab.id, 'comparison', device.width)
                      }}
                      linkedZoom={comparisonZoom[tab.id] ?? 100}
                      onLinkedZoomChange={(zoom) =>
                        setComparisonZoom((current) => ({ ...current, [tab.id]: zoom }))
                      }
                      onDeviceLayout={({ enabled, width }) =>
                        updateDeviceWidth(tab.id, 'primary', enabled ? width : 1280)
                      }
                      onTitle={(title) => onUpdateTab(tab.id, { title })}
                      onUrl={(url) => onUpdateTab(tab.id, { url, error: undefined })}
                      onFavicon={(favicon) => onUpdateTab(tab.id, { favicon })}
                    />
                  </div>
                  {comparisonTabs.has(tab.id) && (
                    <>
                      <div
                        className="browser-comparison-resizer"
                        role="separator"
                        aria-label="Resize browser comparison"
                        aria-orientation="vertical"
                        onMouseDown={(event) => startComparisonResize(tab.id, event)}
                      />
                      <div
                        className="browser-comparison-view"
                        style={{ flexGrow: 1 - (comparisonRatios[tab.id] ?? 0.5) }}
                      >
                        <BrowserView
                          viewId={`${viewId}-${tab.id}-compare`}
                          src={tab.url}
                          active={workspaceActive && tab.id === activeTabId}
                          editableAddress
                          hideNavigation
                          hideDeviceToolbar
                          initialDevice={{ width: 1280, height: 800, scale: 1 }}
                          controlledDevice={
                            comparisonDevices[tab.id] ?? { width: 1280, height: 800, scale: 1 }
                          }
                          onDeviceSizeChange={(device) =>
                            setComparisonDevices((current) => ({ ...current, [tab.id]: device }))
                          }
                          onDeviceLayout={({ enabled, width }) =>
                            updateDeviceWidth(tab.id, 'comparison', enabled ? width : 1280)
                          }
                          onLoading={(loading) =>
                            setComparisonLoading((current) => ({ ...current, [tab.id]: loading }))
                          }
                          onActivate={(id) => registerWebContents(tab.id, id)}
                          onNewTab={onAddTab}
                        />
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  )
}

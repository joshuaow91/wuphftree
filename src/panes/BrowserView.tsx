import {
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode
} from 'react'
import { Icon } from '../components/Icon'
import type { BrowserHistoryEntry, PickedElement } from '@shared/types'
import { normalizeInput } from '../lib/url'
import { browserViewBus } from '../lib/browserViewBus'
import { alertDialog } from '../components/Confirm'
import { ContextMenu } from '../components/ContextMenu'
import {
  Crosshair,
  Columns2,
  Ellipsis,
  ExternalLink,
  RotateCw,
  SlidersHorizontal,
  X
} from 'lucide-react'
import { BrowserMenu } from './BrowserMenu'

interface BrowserViewProps {
  /** Stable identity for the underlying native view. The view lives in main
   *  keyed by this id and is reused across remounts (terminal-tab switches), so
   *  it must be STABLE for a given pane/tab and NOT destroyed on unmount — the
   *  owner destroys it explicitly via window.api.browserView.destroy on close. */
  viewId: string
  /** Initial URL, and target to navigate to when this prop changes. */
  src: string
  /** Editable address bar (full browser) vs read-only current URL (embeds). */
  editableAddress?: boolean
  partition?: string
  leftSlot?: ReactNode
  /** Fired with this view's webContents id once created and on (re)activation. */
  onActivate?: (webContentsId: number) => void
  /** Show a "pick element" button; fired with the element the user clicks. */
  onPick?: (p: PickedElement) => void
  onTitle?: (title: string) => void
  onUrl?: (url: string) => void
  onFavicon?: (favicon?: string) => void
  onLoading?: (loading: boolean) => void
  onNewTab?: () => void
  onCloseTab?: () => void
  onCompare?: () => void
  comparisonActive?: boolean
  initialDevice?: { width: number; height: number; scale: number }
  onDeviceLayout?: (layout: { enabled: boolean; width: number }) => void
  hideNavigation?: boolean
  linkedViewId?: string
  linkedLoading?: boolean
  linkedDevice?: { width: number; height: number; scale: number }
  onLinkedDeviceChange?: (device: { width: number; height: number; scale: number }) => void
  hideDeviceToolbar?: boolean
  controlledDevice?: { width: number; height: number; scale: number }
  onDeviceSizeChange?: (device: { width: number; height: number; scale: number }) => void
  linkedZoom?: number
  onLinkedZoomChange?: (zoom: number) => void
  /** Retained browser tabs stay mounted. Only the selected tab may paint or
   *  become the browser target used by the agent. */
  active?: boolean
}

// Backed by a main-process WebContentsView. The toolbar is DOM; the page is a native view
// positioned over the empty `.browser-view` host below. Because the page lives
// in main keyed by viewId, switching tabs/panes (which remounts this component)
// only hides/repositions it — the page, scroll, and session survive.
export function BrowserView({
  viewId,
  src,
  editableAddress = true,
  partition = 'persist:harness',
  leftSlot,
  onActivate,
  onPick,
  onTitle,
  onUrl,
  onFavicon,
  onLoading,
  onNewTab,
  onCloseTab,
  onCompare,
  comparisonActive = false,
  initialDevice,
  onDeviceLayout,
  hideNavigation = false,
  linkedViewId,
  linkedLoading = false,
  linkedDevice,
  onLinkedDeviceChange,
  hideDeviceToolbar = false,
  controlledDevice,
  onDeviceSizeChange,
  linkedZoom = 100,
  onLinkedZoomChange,
  active = true
}: BrowserViewProps) {
  const hostRef = useRef<HTMLDivElement>(null)
  const wcId = useRef<number | null>(null)
  // webContents id as state too, so the extension toolbar (<browser-action-list>)
  // can target this tab once it's created.
  const [wcReady, setWcReady] = useState<number | null>(null)

  const [address, setAddress] = useState(src === 'about:blank' ? '' : src)
  const [committedUrl, setCommittedUrl] = useState(src)
  const showEmptyState = committedUrl === 'about:blank'
  const [loading, setLoading] = useState(false)
  const [nav, setNav] = useState({ back: false, forward: false })
  const [sugg, setSugg] = useState<BrowserHistoryEntry[]>([])
  const [showSug, setShowSug] = useState(false)
  const [sel, setSel] = useState(-1)
  const [findOpen, setFindOpen] = useState(false)
  const [findText, setFindText] = useState('')
  const [findMatch, setFindMatch] = useState({ active: 0, total: 0 })
  const [chromeMenu, setChromeMenu] = useState<DOMRect | null>(null)
  const [menuSnapshot, setMenuSnapshot] = useState<string | null>(null)
  const [siteInfoMenu, setSiteInfoMenu] = useState<DOMRect | null>(null)
  const [zoom, setZoom] = useState(100)
  const [device, setDevice] = useState(false)
  const [deviceSize, setDeviceSize] = useState({ width: 390, height: 844, scale: 3 })
  const [linkedWidthDraft, setLinkedWidthDraft] = useState('')
  const [linkedHeightDraft, setLinkedHeightDraft] = useState('')
  const addrRef = useRef<HTMLInputElement>(null)
  const findRef = useRef<HTMLInputElement>(null)
  const deviceResizeCleanup = useRef<(() => void) | null>(null)
  const linkedViewIdRef = useRef(linkedViewId)
  linkedViewIdRef.current = linkedViewId

  useEffect(() => {
    if (!controlledDevice) return
    setDevice(true)
    setDeviceSize(controlledDevice)
  }, [controlledDevice])

  useEffect(() => {
    if (!linkedDevice) return
    setLinkedWidthDraft(String(linkedDevice.width))
    setLinkedHeightDraft(String(linkedDevice.height))
  }, [linkedDevice])

  useEffect(() => {
    if ((!chromeMenu && !showSug) || !linkedViewId) return
    void window.api.browserView.setVisible(linkedViewId, false)
    return () => {
      if (activeRef.current) void window.api.browserView.setVisible(linkedViewId, true)
    }
  }, [chromeMenu, linkedViewId, showSug])

  // Latest callbacks without re-running the create effect.
  const cbs = useRef({
    onActivate,
    onTitle,
    onUrl,
    onFavicon,
    onLoading,
    onNewTab,
    onCloseTab
  })
  cbs.current = {
    onActivate,
    onTitle,
    onUrl,
    onFavicon,
    onLoading,
    onNewTab,
    onCloseTab
  }

  const suspended = useRef(false)
  const activeRef = useRef(active)
  activeRef.current = active
  const emptyStateRef = useRef(showEmptyState)
  emptyStateRef.current = showEmptyState
  const addrFocused = useRef(false)
  const showSugRef = useRef(false)
  showSugRef.current = showSug
  const chromeMenuRef = useRef(false)
  chromeMenuRef.current = chromeMenu != null
  const lastSrc = useRef(src)
  const desiredSrc = useRef(src)
  desiredSrc.current = src

  useEffect(() => {
    sync()
  }, [chromeMenu])

  const importLogin = (source: 'brave' | 'chrome'): void => {
    const label = source === 'brave' ? 'Brave' : 'Chrome'
    void window.api.browser
      .importSession(source, committedUrl)
      .then((r) => {
        if (r.set === 0)
          return void alertDialog(
            `No ${label} cookies imported`,
            `Sign in to the site in ${label} first, then try again.`
          )
        void window.api.browserView.reload(viewId)
      })
      .catch(
        (e) =>
          void alertDialog(`${label} import failed`, e instanceof Error ? e.message : String(e))
      )
  }

  // ---- bounds / visibility sync: the native view tracks the host div ----
  const lastBounds = useRef('')
  const lastVisible = useRef<boolean | null>(null)
  const contentRef = useRef<Element | null>(null)
  const sync = (): void => {
    const el = hostRef.current
    if (!el || wcId.current == null) return
    const r = el.getBoundingClientRect()
    // offsetParent is null when an ancestor is display:none (inactive tab/pane).
    const onScreen = el.offsetParent !== null && r.width > 1 && r.height > 1
    // Event listeners below are installed once for the lifetime of the native
    // view. Read current activation through a ref so a later resize/transition
    // cannot resurrect a browser after its workspace tab was deselected.
    const visible =
      activeRef.current &&
      onScreen &&
      !emptyStateRef.current &&
      !suspended.current &&
      !showSugRef.current &&
      !chromeMenuRef.current
    if (visible) {
      // The native view composites ABOVE the DOM, so clamp it to the tab-content
      // region — otherwise a mis-measured/stale rect lets it paint over the
      // titlebar and sidebar (which are DOM chrome) and swallow the whole app.
      const content = contentRef.current?.getBoundingClientRect()
      const left = content ? Math.max(r.left, content.left) : r.left
      const top = content ? Math.max(r.top, content.top) : r.top
      const right = content ? Math.min(r.right, content.right) : r.right
      const bottom = content ? Math.min(r.bottom, content.bottom) : r.bottom
      const width = Math.max(0, right - left)
      const height = Math.max(0, bottom - top)
      const key = `${Math.round(left)},${Math.round(top)},${Math.round(width)},${Math.round(height)}`
      if (key !== lastBounds.current) {
        lastBounds.current = key
        void window.api.browserView.setBounds(viewId, { x: left, y: top, width, height })
      }
    }
    if (visible !== lastVisible.current) {
      lastVisible.current = visible
      void window.api.browserView.setVisible(viewId, visible)
    }
  }

  useEffect(() => {
    let alive = true
    let raf = 0
    wcId.current = null
    setWcReady(null)
    lastBounds.current = ''
    lastVisible.current = null
    contentRef.current = document.querySelector('.tab-content')

    // Bounds used to be read on every animation frame for every retained Browser
    // pane. A handful of open previews therefore forced hundreds of synchronous
    // layouts per second even while the user was scrolling a completely different
    // surface. Browser geometry only changes on resize, scroll, or an active drag;
    // coalesce those signals into one measurement per frame instead.
    const scheduleSync = (): void => {
      if (raf) return
      raf = requestAnimationFrame(() => {
        raf = 0
        sync()
      })
    }
    const onPointerMove = (event: MouseEvent): void => {
      if (event.buttons) scheduleSync()
    }
    const onScroll = (event: Event): void => {
      const host = hostRef.current
      const target = event.target
      // A scroll only moves the native view when the scroller contains its host.
      // Ignore chat/sidebar/log scrolling for retained browser panes elsewhere.
      if (host && (target === document || (target instanceof Node && target.contains(host))))
        scheduleSync()
    }
    const observer = new ResizeObserver(scheduleSync)
    if (hostRef.current) observer.observe(hostRef.current)
    if (contentRef.current) observer.observe(contentRef.current)
    window.addEventListener('resize', scheduleSync)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('mousemove', onPointerMove, { passive: true })

    const onTransition = (): void => scheduleSync()
    document.addEventListener('transitionrun', onTransition, true)
    document.addEventListener('transitionend', onTransition, true)

    const initialSync = (): void => {
      raf = 0
      sync()
    }

    void window.api.browserView.create(viewId, normalizeInput(src), partition).then((wc) => {
      if (!alive) return
      wcId.current = wc
      setWcReady(wc)
      // A parent can replace about:blank with a preview URL while the native
      // view is still being created. The earlier loadURL then has no view to
      // target, so replay the latest controlled URL after creation completes.
      const latestUrl = normalizeInput(desiredSrc.current)
      if (latestUrl !== normalizeInput(src)) void window.api.browserView.loadURL(viewId, latestUrl)
      void window.api.browserView.deviceState(viewId).then((state) => {
        if (!alive) return
        if (!state.enabled && initialDevice) {
          setDevice(true)
          setDeviceSize(initialDevice)
          void window.api.browserView.device(viewId, { enabled: true, ...initialDevice })
          onDeviceLayout?.({ enabled: true, width: initialDevice.width })
        } else {
          setDevice(state.enabled)
          setDeviceSize({ width: state.width, height: state.height, scale: state.scale })
          onDeviceLayout?.({ enabled: state.enabled, width: state.width })
        }
      })
      if (activeRef.current) cbs.current.onActivate?.(wc)
      scheduleSync()
    })

    const offState = window.api.browserView.onState((s) => {
      if (s.id !== viewId) return
      setLoading(s.loading)
      setNav({ back: s.canGoBack, forward: s.canGoForward })
      // Electron can publish the native view's initial empty URL before OR after
      // the requested preview navigation. Never let that stale creation event
      // replace a controlled non-empty tab URL; accepting it makes the first
      // Preview click flash its target and fall back to about:blank.
      const desiredUrl = normalizeInput(desiredSrc.current)
      const reportedUrl = normalizeInput(s.url, 'about:blank')
      if (desiredUrl !== 'about:blank' && reportedUrl === 'about:blank') return
      if (!addrFocused.current) setAddress(s.url)
      setCommittedUrl(s.url)
      // The parent echoes this URL into src; the page has already navigated there.
      lastSrc.current = s.url
      cbs.current.onUrl?.(s.url)
      cbs.current.onTitle?.(s.title)
      cbs.current.onFavicon?.(s.favicon)
      cbs.current.onLoading?.(s.loading)
    })

    const offSuspend = browserViewBus.subscribe((s) => {
      suspended.current = s
      sync()
    })

    const offFind = window.api.browserView.onFindResult((r) => {
      if (r.id !== viewId) return
      setFindMatch({ active: r.activeMatchOrdinal, total: r.matches })
    })
    // Browser shortcuts forwarded from main when the native page has focus.
    const offShortcut = window.api.browserView.onShortcut((s) => {
      if (s.id !== viewId) return
      if (s.action === 'find') {
        setFindOpen(true)
        setTimeout(() => findRef.current?.focus(), 0)
      } else if (s.action === 'focusAddress') {
        addrRef.current?.focus()
        addrRef.current?.select()
      } else if (s.action === 'reload') {
        void window.api.browserView.reload(viewId)
        if (linkedViewIdRef.current) void window.api.browserView.reload(linkedViewIdRef.current)
      } else if (s.action === 'back') {
        void window.api.browserView.goBack(viewId)
        if (linkedViewIdRef.current) void window.api.browserView.goBack(linkedViewIdRef.current)
      } else if (s.action === 'forward') {
        void window.api.browserView.goForward(viewId)
        if (linkedViewIdRef.current) void window.api.browserView.goForward(linkedViewIdRef.current)
      } else if (s.action === 'newTab') cbs.current.onNewTab?.()
      else if (s.action === 'closeTab') cbs.current.onCloseTab?.()
    })

    raf = requestAnimationFrame(initialSync)

    return () => {
      alive = false
      cancelAnimationFrame(raf)
      observer.disconnect()
      window.removeEventListener('resize', scheduleSync)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('mousemove', onPointerMove)
      document.removeEventListener('transitionrun', onTransition, true)
      document.removeEventListener('transitionend', onTransition, true)
      contentRef.current = null
      deviceResizeCleanup.current?.()
      offState()
      offSuspend()
      offFind()
      offShortcut()
      // Persist the view across remounts (tab switch) — just hide it so it
      // doesn't float over whatever replaces this component. The owner destroys
      // it explicitly (browserView.destroy) only when the pane/tab is closed.
      void window.api.browserView.setVisible(viewId, false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewId])

  useEffect(() => {
    sync()
    if (active && wcReady != null) cbs.current.onActivate?.(wcReady)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, wcReady])

  useEffect(() => {
    sync()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showEmptyState])

  // Navigate when the controlled src changes from outside.
  useEffect(() => {
    if (src !== lastSrc.current) {
      lastSrc.current = src
      setAddress(src === 'about:blank' ? '' : src)
      setCommittedUrl(src)
      void window.api.browserView.loadURL(viewId, normalizeInput(src))
    }
  }, [src, viewId])

  // The suggestions dropdown is DOM over the page area; hide the native view
  // while it's open so it isn't painted over, restore when it closes.
  useEffect(() => {
    sync()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showSug])

  const activate = (): void => {
    if (wcId.current != null) cbs.current.onActivate?.(wcId.current)
  }
  const navTo = (url: string): void => {
    setAddress(url)
    setShowSug(false)
    void window.api.browserView.loadURL(viewId, normalizeInput(url))
    if (linkedViewId) void window.api.browserView.loadURL(linkedViewId, normalizeInput(url))
  }
  const go = (): void => {
    const url = normalizeInput(address, 'about:blank')
    if (url === 'about:blank') return
    setAddress(url)
    setCommittedUrl(url)
    void window.api.browserView.loadURL(viewId, url)
    if (linkedViewId) void window.api.browserView.loadURL(linkedViewId, url)
  }
  const openExternal = (browser: 'chrome' | 'brave'): void => {
    const url = normalizeInput(address)
    if (!/^https?:\/\//i.test(url)) {
      void alertDialog(
        'Cannot open this address',
        'Open a web page before using an external browser.'
      )
      return
    }
    const request =
      browser === 'chrome'
        ? window.api.system.openInChrome(url)
        : window.api.system.openInBrave(url)
    void request.catch((error) =>
      alertDialog(
        `Could not open ${browser === 'chrome' ? 'Chrome' : 'Brave'}`,
        error instanceof Error ? error.message : String(error)
      )
    )
  }
  // findNext=false starts/refines a search at the first match; true steps to the
  // next/prev match. Empty text clears the highlight.
  const runFind = (text: string, findNext: boolean, forward = true): void => {
    if (!text) {
      void window.api.browserView.stopFind(viewId)
      setFindMatch({ active: 0, total: 0 })
      return
    }
    void window.api.browserView.find(viewId, text, forward, findNext)
  }
  const closeFind = (): void => {
    setFindOpen(false)
    setFindText('')
    setFindMatch({ active: 0, total: 0 })
    void window.api.browserView.stopFind(viewId)
  }
  const applyDeviceSize = (next: { width: number; height: number; scale: number }): void => {
    setDeviceSize(next)
    void window.api.browserView.device(viewId, { enabled: true, ...next })
    onDeviceLayout?.({ enabled: true, width: next.width })
    onDeviceSizeChange?.(next)
  }
  const applyLinkedDeviceSize = (next: { width: number; height: number; scale: number }): void => {
    if (!linkedViewId) return
    void window.api.browserView.device(linkedViewId, { enabled: true, ...next })
    onLinkedDeviceChange?.(next)
  }
  const startDeviceRailResize = (
    side: 'left' | 'right' | 'bottom' | 'bottom-left' | 'bottom-right',
    event: ReactMouseEvent<HTMLButtonElement>
  ): void => {
    event.preventDefault()
    deviceResizeCleanup.current?.()
    const startX = event.clientX
    const startY = event.clientY
    const startWidth = deviceSize.width
    const startHeight = deviceSize.height
    const move = (moveEvent: MouseEvent): void => {
      const horizontal = side !== 'bottom'
      const direction = side === 'right' || side === 'bottom-right' ? 1 : -1
      const width = horizontal
        ? Math.min(
            2560,
            Math.max(240, Math.round(startWidth + (moveEvent.clientX - startX) * direction * 2))
          )
        : startWidth
      const height = side.startsWith('bottom')
        ? Math.min(2560, Math.max(240, Math.round(startHeight + moveEvent.clientY - startY)))
        : startHeight
      applyDeviceSize({ ...deviceSize, width, height })
    }
    const stop = (): void => {
      document.removeEventListener('mousemove', move)
      document.removeEventListener('mouseup', stop)
      window.removeEventListener('blur', stop)
      document.body.classList.remove('browser-device-resizing')
      deviceResizeCleanup.current = null
    }
    deviceResizeCleanup.current = stop
    document.body.classList.add('browser-device-resizing')
    document.addEventListener('mousemove', move)
    document.addEventListener('mouseup', stop)
    window.addEventListener('blur', stop)
  }
  const devicePreset = [
    { value: '390x844x3', label: 'iPhone 14' },
    { value: '393x873x3', label: 'Pixel 7' },
    { value: '768x1024x2', label: 'iPad Mini' }
  ].find(
    (preset) => preset.value === `${deviceSize.width}x${deviceSize.height}x${deviceSize.scale}`
  )

  return (
    <div
      className="webframe"
      onMouseDown={activate}
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
          e.preventDefault()
          setFindOpen(true)
          setTimeout(() => findRef.current?.focus(), 0)
        }
      }}
    >
      <div className={`browser-bar${hideNavigation ? ' is-hidden' : ''}`}>
        {leftSlot}
        <button
          className="nav-btn"
          disabled={!nav.back}
          onClick={() => {
            void window.api.browserView.goBack(viewId)
            if (linkedViewId) void window.api.browserView.goBack(linkedViewId)
          }}
          title="Back"
        >
          ‹
        </button>
        <button
          className="nav-btn"
          disabled={!nav.forward}
          onClick={() => {
            void window.api.browserView.goForward(viewId)
            if (linkedViewId) void window.api.browserView.goForward(linkedViewId)
          }}
          title="Forward"
        >
          ›
        </button>
        <button
          className="nav-btn"
          onClick={() => {
            if (loading || linkedLoading) {
              void window.api.browserView.stop(viewId)
              if (linkedViewId) void window.api.browserView.stop(linkedViewId)
            } else {
              void window.api.browserView.reload(viewId)
              if (linkedViewId) void window.api.browserView.reload(linkedViewId)
            }
          }}
          title={loading || linkedLoading ? 'Stop' : 'Reload'}
        >
          {loading || linkedLoading ? (
            <Icon name="close" size={13} />
          ) : (
            <Icon name="refresh" size={14} />
          )}
        </button>
        <div className="address-wrap">
          <button
            className="address-site-controls"
            title="View site information"
            type="button"
            onClick={(event) => setSiteInfoMenu(event.currentTarget.getBoundingClientRect())}
          >
            <SlidersHorizontal size={14} />
          </button>
          <input
            ref={addrRef}
            className="address"
            value={address}
            readOnly={!editableAddress}
            onChange={(e) => {
              const v = e.target.value
              setAddress(v)
              if (editableAddress)
                void window.api.browser.suggest(v).then((s) => {
                  setSugg(s)
                  setShowSug(s.length > 0)
                  setSel(-1)
                })
            }}
            onKeyDown={(e) => {
              if (!editableAddress) return
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                setSel((i) => Math.min(i + 1, sugg.length - 1))
              } else if (e.key === 'ArrowUp') {
                e.preventDefault()
                setSel((i) => Math.max(i - 1, -1))
              } else if (e.key === 'Enter') {
                if (showSug && sel >= 0 && sugg[sel]) navTo(sugg[sel].url)
                else go()
                setShowSug(false)
              } else if (e.key === 'Escape') {
                setShowSug(false)
              }
            }}
            onFocus={(e) => {
              addrFocused.current = true
              e.currentTarget.select()
            }}
            onBlur={() => {
              addrFocused.current = false
              setTimeout(() => setShowSug(false), 150)
            }}
            spellCheck={false}
            placeholder="Search or enter a URL…"
          />
          {showSug && editableAddress && (
            <div className="address-suggest">
              {sugg.map((s, i) => (
                <div
                  key={s.url}
                  className={`address-sug${i === sel ? ' sel' : ''}`}
                  onMouseDown={(e) => {
                    e.preventDefault()
                    navTo(s.url)
                  }}
                >
                  <span className="address-sug-title">{s.title}</span>
                  <span className="address-sug-url">{s.url}</span>
                </div>
              ))}
            </div>
          )}
        </div>
        <button
          className="nav-btn browser-open-external"
          title="Open in external browser"
          aria-label="Open in external browser"
          onClick={() => openExternal('chrome')}
        >
          <ExternalLink size={14} />
        </button>
        {wcReady != null && (
          <browser-action-list
            className="ext-actions"
            partition={partition}
            tab={wcReady}
            alignment="bottom right"
          />
        )}
        {onPick && (
          <button
            className="nav-btn"
            title="Pick an element to reference in this session's chat"
            onClick={() => {
              void window.api.browserView.pickElement(viewId).then((p) => {
                if (p) onPick(p)
              })
            }}
          >
            <Crosshair size={14} />
          </button>
        )}
        <button
          className="nav-btn"
          title="Customize and control browser"
          onClick={(event) => {
            const r = event.currentTarget.getBoundingClientRect()
            void window.api.browserView
              .snapshot(viewId)
              .then((snapshot) => {
                if (!snapshot) return
                setMenuSnapshot(snapshot)
                setChromeMenu(r)
              })
              .catch(() => undefined)
          }}
        >
          <Ellipsis size={16} />
        </button>
      </div>
      {device && !hideDeviceToolbar && (
        <div className={`browser-device-toolbar${comparisonActive ? ' is-shared' : ''}`}>
          <span className="browser-device-label">Dimensions:</span>
          <select
            aria-label="Device preset"
            value={devicePreset?.value ?? 'responsive'}
            onChange={(event) => {
              if (event.target.value === 'responsive') return
              const [width, height, scale] = event.target.value.split('x').map(Number)
              applyDeviceSize({ width, height, scale })
            }}
          >
            <option value="responsive">Responsive</option>
            <option value="390x844x3">iPhone 14</option>
            <option value="393x873x3">Pixel 7</option>
            <option value="768x1024x2">iPad Mini</option>
          </select>
          <input
            aria-label="Viewport width"
            type="number"
            min={240}
            max={2560}
            value={deviceSize.width}
            onChange={(event) =>
              setDeviceSize({ ...deviceSize, width: Number(event.target.value) })
            }
            onBlur={() =>
              applyDeviceSize({
                ...deviceSize,
                width: Math.min(2560, Math.max(240, deviceSize.width || 390))
              })
            }
          />
          <span className="browser-device-times">×</span>
          <input
            aria-label="Viewport height"
            type="number"
            min={240}
            max={2560}
            value={deviceSize.height}
            onChange={(event) =>
              setDeviceSize({ ...deviceSize, height: Number(event.target.value) })
            }
            onBlur={() =>
              applyDeviceSize({
                ...deviceSize,
                height: Math.min(2560, Math.max(240, deviceSize.height || 844))
              })
            }
          />
          <button
            className="nav-btn"
            title="Rotate device"
            onClick={() => {
              const next = { ...deviceSize, width: deviceSize.height, height: deviceSize.width }
              applyDeviceSize(next)
            }}
          >
            <RotateCw size={13} />
          </button>
          <select
            className="browser-device-zoom"
            aria-label="Page zoom"
            value={zoom}
            onChange={(event) =>
              void window.api.browserView.zoomTo(viewId, Number(event.target.value)).then(setZoom)
            }
          >
            {[50, 75, 80, 90, 100, 110, 125, 150].map((percent) => (
              <option key={percent} value={percent}>
                {percent}%
              </option>
            ))}
          </select>
          {comparisonActive && linkedDevice && (
            <>
              <span className="browser-device-divider" />
              <span className="browser-device-label">Second view:</span>
              <select
                aria-label="Second device preset"
                value={`${linkedDevice.width}x${linkedDevice.height}x${linkedDevice.scale}`}
                onChange={(event) => {
                  if (event.target.value === 'responsive') return
                  const [width, height, scale] = event.target.value.split('x').map(Number)
                  applyLinkedDeviceSize({ width, height, scale })
                }}
              >
                <option value="responsive">Responsive</option>
                <option value="390x844x3">iPhone 14</option>
                <option value="393x873x3">Pixel 7</option>
                <option value="768x1024x2">iPad Mini</option>
                <option value="1280x800x1">Desktop</option>
              </select>
              <input
                aria-label="Second viewport width"
                type="number"
                min={240}
                max={2560}
                value={linkedWidthDraft}
                onChange={(event) => setLinkedWidthDraft(event.target.value)}
                onBlur={() => {
                  const width = Math.min(2560, Math.max(240, Number(linkedWidthDraft) || 390))
                  setLinkedWidthDraft(String(width))
                  applyLinkedDeviceSize({ ...linkedDevice, width })
                }}
                onKeyDown={(event) => event.key === 'Enter' && event.currentTarget.blur()}
              />
              <span className="browser-device-times">×</span>
              <input
                aria-label="Second viewport height"
                type="number"
                min={240}
                max={2560}
                value={linkedHeightDraft}
                onChange={(event) => setLinkedHeightDraft(event.target.value)}
                onBlur={() => {
                  const height = Math.min(2560, Math.max(240, Number(linkedHeightDraft) || 844))
                  setLinkedHeightDraft(String(height))
                  applyLinkedDeviceSize({ ...linkedDevice, height })
                }}
                onKeyDown={(event) => event.key === 'Enter' && event.currentTarget.blur()}
              />
              <button
                className="nav-btn"
                title="Rotate second device"
                onClick={() =>
                  applyLinkedDeviceSize({
                    ...linkedDevice,
                    width: linkedDevice.height,
                    height: linkedDevice.width
                  })
                }
              >
                <RotateCw size={13} />
              </button>
              <select
                className="browser-device-zoom"
                aria-label="Second page zoom"
                value={linkedZoom}
                onChange={(event) => {
                  const next = Number(event.target.value)
                  if (!linkedViewId) return
                  void window.api.browserView.zoomTo(linkedViewId, next).then(onLinkedZoomChange)
                }}
              >
                {[50, 75, 80, 90, 100, 110, 125, 150].map((percent) => (
                  <option key={percent} value={percent}>
                    {percent}%
                  </option>
                ))}
              </select>
            </>
          )}
          {onCompare && (
            <button
              className={`nav-btn${comparisonActive ? ' active' : ''}`}
              title={comparisonActive ? 'Close comparison view' : 'Add desktop comparison view'}
              onClick={onCompare}
            >
              <Columns2 size={15} />
            </button>
          )}
          <button
            className="nav-btn"
            title="Close device toolbar"
            onClick={() => {
              if (comparisonActive) onCompare?.()
              setDevice(false)
              void window.api.browserView.device(viewId, { enabled: false, ...deviceSize })
              onDeviceLayout?.({ enabled: false, width: deviceSize.width })
            }}
          >
            <X size={14} />
          </button>
        </div>
      )}
      {chromeMenu && (
        <BrowserMenu
          anchor={chromeMenu}
          zoom={zoom}
          device={device}
          onClose={() => {
            setChromeMenu(null)
            setMenuSnapshot(null)
          }}
          onFind={() => {
            setFindOpen(true)
            setTimeout(() => findRef.current?.focus(), 0)
          }}
          onPrint={() => void window.api.browserView.print(viewId)}
          onCapture={() => void window.api.browserView.capture(viewId)}
          onZoom={(action) => void window.api.browserView.zoom(viewId, action).then(setZoom)}
          onDevice={() => {
            const next = !device
            setDevice(next)
            void window.api.browserView.device(viewId, { enabled: next, ...deviceSize })
            onDeviceLayout?.({ enabled: next, width: deviceSize.width })
          }}
          onDevTools={() => void window.api.browserView.openDevTools(viewId)}
          onNavigate={navTo}
          onImport={importLogin}
          onOpenExternal={() => openExternal('brave')}
          onOpenChrome={() => openExternal('chrome')}
        />
      )}
      {siteInfoMenu && (
        <ContextMenu
          x={siteInfoMenu.left}
          y={siteInfoMenu.bottom + 4}
          upY={siteInfoMenu.top}
          alignLeft
          className="browser-site-info-menu"
          items={[
            {
              label: (() => {
                try {
                  return new URL(committedUrl).host || committedUrl
                } catch {
                  return committedUrl
                }
              })(),
              disabled: true
            },
            {
              label: committedUrl.startsWith('https://')
                ? 'Connection is secure'
                : 'Connection is not secure',
              icon: 'lock',
              disabled: true
            },
            {
              label: 'Site permissions use Browser settings',
              icon: 'settings',
              disabled: true,
              separatorBefore: true
            }
          ]}
          onClose={() => setSiteInfoMenu(null)}
        />
      )}
      {findOpen && (
        <div className="find-bar">
          <input
            ref={findRef}
            className="find-input"
            value={findText}
            placeholder="Find in page"
            spellCheck={false}
            onChange={(e) => {
              setFindText(e.target.value)
              runFind(e.target.value, false)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') runFind(findText, true, !e.shiftKey)
              else if (e.key === 'Escape') closeFind()
            }}
          />
          <span className="find-count">
            {findMatch.total ? `${findMatch.active}/${findMatch.total}` : findText ? '0/0' : ''}
          </span>
          <button
            className="nav-btn"
            title="Previous (⇧⏎)"
            disabled={!findMatch.total}
            onClick={() => runFind(findText, true, false)}
          >
            ‹
          </button>
          <button
            className="nav-btn"
            title="Next (⏎)"
            disabled={!findMatch.total}
            onClick={() => runFind(findText, true, true)}
          >
            ›
          </button>
          <button className="nav-btn" title="Close (Esc)" onClick={closeFind}>
            <Icon name="close" size={13} />
          </button>
        </div>
      )}
      <div className={`browser-view-shell${device ? ' is-device' : ''}`}>
        {device ? (
          <div
            className="browser-device-frame"
            style={{
              width: `${deviceSize.width + 44}px`,
              height: `${deviceSize.height + 22}px`,
              maxWidth: '100%',
              maxHeight: '100%'
            }}
          >
            <button
              className="browser-device-rail left"
              aria-label="Resize viewport from left"
              onMouseDown={(event) => startDeviceRailResize('left', event)}
            />
            <div className="browser-view" ref={hostRef}>
              {menuSnapshot && <img className="browser-menu-snapshot" src={menuSnapshot} alt="" />}
              {showEmptyState && (
                <div className="browser-start">
                  <Icon name="globe" size={28} />
                  <strong>Start browsing</strong>
                  <span>Enter a URL to open a page</span>
                </div>
              )}
            </div>
            <button
              className="browser-device-rail right"
              aria-label="Resize viewport from right"
              onMouseDown={(event) => startDeviceRailResize('right', event)}
            />
            <>
              <button
                className="browser-device-rail bottom"
                aria-label="Resize viewport from bottom"
                onMouseDown={(event) => startDeviceRailResize('bottom', event)}
              />
              <button
                className="browser-device-corner bottom-left"
                aria-label="Resize viewport from bottom left corner"
                onMouseDown={(event) => startDeviceRailResize('bottom-left', event)}
              />
              <button
                className="browser-device-corner bottom-right"
                aria-label="Resize viewport from bottom right corner"
                onMouseDown={(event) => startDeviceRailResize('bottom-right', event)}
              />
            </>
          </div>
        ) : (
          <div className="browser-view" ref={hostRef}>
            {menuSnapshot && <img className="browser-menu-snapshot" src={menuSnapshot} alt="" />}
            {showEmptyState && (
              <div className="browser-start">
                <Icon name="globe" size={28} />
                <strong>Start browsing</strong>
                <span>Enter a URL to open a page</span>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

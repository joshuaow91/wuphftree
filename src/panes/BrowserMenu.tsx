import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  Camera,
  ChevronRight,
  Clock3,
  Download,
  ExternalLink,
  History,
  MonitorSmartphone,
  Printer,
  Search,
  Settings,
  Trash2,
  Wrench,
  ZoomIn,
  ZoomOut
} from 'lucide-react'
import type { BrowserDownloadEntry, BrowserHistoryEntry } from '@shared/types'
import { settingsStore, useSettings } from '../lib/settingsStore'
import { useSuspendBrowserViews } from '../lib/browserViewBus'
import { confirmDialog } from '../components/Confirm'

type Panel = 'history' | 'downloads' | 'settings' | 'clear' | null

export function BrowserMenu({
  anchor,
  zoom,
  device,
  onClose,
  onFind,
  onPrint,
  onCapture,
  onZoom,
  onDevice,
  onDevTools,
  onImport,
  onOpenExternal,
  onOpenChrome,
  onNavigate
}: {
  anchor: DOMRect
  zoom: number
  device: boolean
  onClose: () => void
  onFind: () => void
  onPrint: () => void
  onCapture: () => void
  onZoom: (action: 'in' | 'out' | 'reset') => void
  onDevice: () => void
  onDevTools: () => void
  onImport: (source: 'chrome' | 'brave') => void
  onOpenExternal: () => void
  onOpenChrome: () => void
  onNavigate: (url: string) => void
}) {
  useSuspendBrowserViews()
  const settings = useSettings()
  const ref = useRef<HTMLDivElement>(null)
  const [panel, setPanel] = useState<Panel>(null)
  const [historyRows, setHistoryRows] = useState<BrowserHistoryEntry[]>([])
  const [downloadRows, setDownloadRows] = useState<BrowserDownloadEntry[]>([])
  const [historyQuery, setHistoryQuery] = useState('')

  useEffect(() => ref.current?.focus(), [])

  useEffect(() => {
    const key = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') panel ? setPanel(null) : onClose()
    }
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('keydown', key)
    }
  }, [onClose, panel])

  const openHistory = (): void => {
    void window.api.browser.history().then(setHistoryRows)
    setPanel('history')
  }
  const openDownloads = (): void => {
    void window.api.browser.downloads().then(setDownloadRows)
    setPanel('downloads')
  }
  const clear = async (
    types: Array<'cookies' | 'siteData' | 'cache' | 'downloads' | 'history'>
  ): Promise<void> => {
    if (
      !(await confirmDialog({
        title: 'Clear selected browsing data?',
        confirmLabel: 'Clear',
        danger: true
      }))
    )
      return
    await window.api.browser.clearData(types)
    if (types.includes('history')) setHistoryRows([])
    if (types.includes('downloads')) setDownloadRows([])
  }

  const left = Math.max(8, Math.min(anchor.right - 250, window.innerWidth - 258))
  const top = Math.min(anchor.bottom + 5, window.innerHeight - 430)
  return createPortal(
    <>
      <div
        className="browser-menu-dismiss-layer"
        data-testid="browser-menu-dismiss-layer"
        onMouseDown={onClose}
      />
      <div ref={ref} className="browser-chrome-menu" style={{ left, top }} tabIndex={-1}>
        {panel === null && (
          <>
            <MenuRow
              icon={<Search />}
              label="Find in page"
              onClick={() => {
                onFind()
                onClose()
              }}
            />
            <MenuRow
              icon={<Printer />}
              label="Print"
              onClick={() => {
                onPrint()
                onClose()
              }}
            />
            <div className="browser-menu-sep" />
            <div className="browser-menu-zoom">
              <span>Zoom</span>
              <button aria-label="Zoom out" onClick={() => onZoom('out')}>
                <ZoomOut />
              </button>
              <button className="browser-zoom-value" onClick={() => onZoom('reset')}>
                {zoom}%
              </button>
              <button aria-label="Zoom in" onClick={() => onZoom('in')}>
                <ZoomIn />
              </button>
            </div>
            <div className="browser-menu-sep" />
            <MenuRow
              icon={<MonitorSmartphone />}
              label={`${device ? 'Hide' : 'Show'} device toolbar`}
              onClick={() => {
                onDevice()
                onClose()
              }}
            />
            <MenuRow
              icon={<Camera />}
              label="Take a screenshot"
              onClick={() => {
                onCapture()
                onClose()
              }}
            />
            <div className="browser-menu-sep" />
            <MenuRow
              icon={<Download />}
              label="Import browser cookies…"
              submenu={[
                {
                  label: 'Import from Chrome',
                  onClick: () => {
                    onImport('chrome')
                    onClose()
                  }
                },
                {
                  label: 'Import from Brave',
                  onClick: () => {
                    onImport('brave')
                    onClose()
                  }
                }
              ]}
            />
            <MenuRow
              icon={<ExternalLink />}
              label="Open in Chrome"
              onClick={() => {
                onOpenChrome()
                onClose()
              }}
            />
            <MenuRow
              icon={<ExternalLink />}
              label="Open in Brave"
              onClick={() => {
                onOpenExternal()
                onClose()
              }}
            />
            <MenuRow icon={<Clock3 />} label="Downloads" onClick={openDownloads} />
            <MenuRow icon={<History />} label="History" onClick={openHistory} />
            <MenuRow
              icon={<Trash2 />}
              label="Clear browsing data"
              onClick={() => setPanel('clear')}
            />
            <div className="browser-menu-sep" />
            <MenuRow
              icon={<Wrench />}
              label="Developer tools"
              onClick={() => {
                onDevTools()
                onClose()
              }}
            />
            <MenuRow
              icon={<Settings />}
              label="Browser settings"
              onClick={() => setPanel('settings')}
            />
          </>
        )}
        {panel === 'history' && (
          <BrowserPanel title="History" onBack={() => setPanel(null)}>
            <input
              autoFocus
              className="browser-panel-search"
              placeholder="Search history"
              value={historyQuery}
              onChange={(event) => {
                const value = event.target.value
                setHistoryQuery(value)
                void window.api.browser.history(value).then(setHistoryRows)
              }}
            />
            <div className="browser-panel-list">
              {historyRows.map((row) => (
                <div key={row.url} className="browser-history-row">
                  <button
                    title={row.url}
                    onClick={() => {
                      onNavigate(row.url)
                      onClose()
                    }}
                  >
                    <b>{row.title}</b>
                    <small>{row.url}</small>
                  </button>
                  <button
                    aria-label={`Remove ${row.title}`}
                    onClick={() => {
                      void window.api.browser
                        .removeHistory(row.url)
                        .then(() =>
                          setHistoryRows((rows) => rows.filter((item) => item.url !== row.url))
                        )
                    }}
                  >
                    <Trash2 />
                  </button>
                </div>
              ))}
              {!historyRows.length && <p className="browser-panel-empty">No history.</p>}
            </div>
          </BrowserPanel>
        )}
        {panel === 'downloads' && (
          <BrowserPanel title="Downloads" onBack={() => setPanel(null)}>
            <div className="browser-panel-list">
              {downloadRows.map((row) => (
                <button
                  key={row.id}
                  className="browser-download-row"
                  onClick={() => void window.api.browser.showDownload(row.path)}
                >
                  <Download />
                  <span>
                    <b>{row.filename}</b>
                    <small>{row.state}</small>
                  </span>
                </button>
              ))}
              {!downloadRows.length && <p className="browser-panel-empty">No downloads.</p>}
            </div>
            <button
              className="browser-panel-action"
              onClick={() => void window.api.browser.showDownloads()}
            >
              Open Downloads folder
            </button>
          </BrowserPanel>
        )}
        {panel === 'clear' && (
          <BrowserPanel title="Clear browsing data" onBack={() => setPanel(null)}>
            {(['cookies', 'siteData', 'cache', 'downloads', 'history'] as const).map((type) => (
              <button key={type} className="browser-data-row" onClick={() => void clear([type])}>
                Delete{' '}
                {type === 'siteData'
                  ? 'site data'
                  : type === 'cache'
                    ? 'cached images and files'
                    : type}
              </button>
            ))}
            <button
              className="browser-panel-action danger"
              onClick={() => void clear(['cookies', 'siteData', 'cache', 'downloads', 'history'])}
            >
              Clear all browsing data
            </button>
          </BrowserPanel>
        )}
        {panel === 'settings' && settings && (
          <BrowserPanel title="Browser settings" onBack={() => setPanel(null)}>
            <div className="browser-setting-row">
              <span>
                Download location<small>{settings.browserDownloadPath}</small>
              </span>
              <button
                onClick={() =>
                  void window.api.system
                    .pickDirectory(settings.browserDownloadPath)
                    .then(async (path) => {
                      if (path) await settingsStore.update({ browserDownloadPath: path })
                    })
                }
              >
                Change…
              </button>
            </div>
            <label className="browser-setting-row">
              <span>Ask where to save downloads</span>
              <input
                type="checkbox"
                checked={settings.browserAskWhereToSave}
                onChange={(event) =>
                  void settingsStore.update({ browserAskWhereToSave: event.target.checked })
                }
              />
            </label>
            <label className="browser-setting-row">
              <span>
                <b>Elevated risk</b> Enable full CDP access
                <small>Allows console, network, DOM, and performance inspection.</small>
              </span>
              <input
                type="checkbox"
                checked={settings.browserFullCdpAccess}
                onChange={(event) =>
                  void settingsStore.update({ browserFullCdpAccess: event.target.checked })
                }
              />
            </label>
            <SiteList
              label="Allowed sites"
              values={settings.browserAllowedSites}
              onChange={(browserAllowedSites) => void settingsStore.update({ browserAllowedSites })}
            />
            <SiteList
              label="Blocked sites"
              values={settings.browserBlockedSites}
              onChange={(browserBlockedSites) => void settingsStore.update({ browserBlockedSites })}
            />
            <button className="browser-panel-action" onClick={() => setPanel('clear')}>
              Clear browsing data
            </button>
          </BrowserPanel>
        )}
      </div>
    </>,
    document.body
  )
}

function MenuRow({
  icon,
  label,
  onClick,
  submenu
}: {
  icon: ReactNode
  label: string
  onClick?: () => void
  submenu?: Array<{ label: string; onClick: () => void }>
}) {
  const [open, setOpen] = useState(false)
  const [openLeft, setOpenLeft] = useState(false)
  const rowRef = useRef<HTMLDivElement>(null)
  const openSubmenu = (): void => {
    const bounds = rowRef.current?.getBoundingClientRect()
    setOpenLeft(!!bounds && window.innerWidth - bounds.right < 170)
    setOpen(true)
  }
  if (submenu) {
    return (
      <div
        ref={rowRef}
        className="browser-menu-sub"
        onMouseEnter={openSubmenu}
        onMouseLeave={() => setOpen(false)}
      >
        <button
          className="browser-menu-row"
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => (open ? setOpen(false) : openSubmenu())}
        >
          {icon}
          <span>{label}</span>
          <ChevronRight className="browser-menu-row-caret visible" />
        </button>
        {open && (
          <div className={`browser-menu-submenu${openLeft ? ' left' : ''}`} role="menu">
            {submenu.map((item) => (
              <button key={item.label} role="menuitem" onClick={item.onClick}>
                {item.label}
              </button>
            ))}
          </div>
        )}
      </div>
    )
  }
  return (
    <button className="browser-menu-row" onClick={onClick}>
      {icon}
      <span>{label}</span>
      <ChevronRight className="browser-menu-row-caret" />
    </button>
  )
}

function BrowserPanel({
  title,
  onBack,
  children
}: {
  title: string
  onBack: () => void
  children: ReactNode
}) {
  return (
    <div className="browser-manager-panel">
      <header>
        <button onClick={onBack}>‹</button>
        <strong>{title}</strong>
      </header>
      {children}
    </div>
  )
}

function SiteList({
  label,
  values,
  onChange
}: {
  label: string
  values: string[]
  onChange: (values: string[]) => void
}) {
  const [draft, setDraft] = useState('')
  return (
    <div className="browser-site-list">
      <strong>{label}</strong>
      {values.map((value) => (
        <div key={value}>
          <span>{value}</span>
          <button onClick={() => onChange(values.filter((item) => item !== value))}>×</button>
        </div>
      ))}
      <form
        onSubmit={(event) => {
          event.preventDefault()
          try {
            const origin = new URL(draft).origin
            if (!values.includes(origin)) onChange([...values, origin])
            setDraft('')
          } catch {
            /* keep invalid draft visible */
          }
        }}
      >
        <input
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder="https://example.com"
        />
        <button>Add</button>
      </form>
    </div>
  )
}

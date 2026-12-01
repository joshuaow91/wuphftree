import { useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '../components/Icon'
import { IconButton } from '../components/Button'
import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels'
import type { DatadogDashboard } from '@shared/types'
import { useAsync } from '../lib/useAsync'
import { useSettings } from '../lib/settingsStore'
import { BrowserView } from '../panes/BrowserView'
import { WorkspaceTab } from '../components/WorkspaceTab'
import { browserRouter } from '../lib/browserRouter'

interface DatadogPage {
  key: string
  label: string
  icon: string
  url?: string
  closeable?: boolean
  returnTo?: string
}

const SECTIONS: DatadogPage[] = [
  { key: 'dashboards', label: 'Dashboards', icon: 'board' },
  { key: 'rum', label: 'RUM', icon: 'activity', url: '/rum/explorer' },
  { key: 'logs', label: 'Logs', icon: 'logs', url: '/logs' },
  { key: 'apm', label: 'APM', icon: 'graph', url: '/apm/traces' },
  { key: 'monitors', label: 'Monitors', icon: 'gauge', url: '/monitors/manage' },
  { key: 'notebooks', label: 'Notebooks', icon: 'notebook', url: '/notebook/list' }
]

function MissingKeys() {
  return (
    <div className="placeholder">
      <div className="ph-emoji">📊</div>
      <div className="ph-title">Datadog keys needed</div>
      <div className="ph-sub">
        Add <code>DD_API_KEY</code> and <code>DD_APP_KEY</code> in Settings → Datadog (or export
        them as env vars), then reopen this tab.
      </div>
    </div>
  )
}

function DashboardsSection({ onActivate }: { onActivate: (webContentsId: number) => void }) {
  const { data, error, loading, reload } = useAsync(() => window.api.datadog.listDashboards(), [])
  const [selected, setSelected] = useState<DatadogDashboard | null>(null)
  const [q, setQ] = useState('')

  const dashboards = data ?? []
  useEffect(() => {
    if (!selected && dashboards.length > 0) {
      setSelected(dashboards.find((d) => d.custom) ?? dashboards[0])
    }
  }, [selected, dashboards])

  const { custom, builtin } = useMemo(() => {
    const f = q.trim().toLowerCase()
    const match = (d: DatadogDashboard): boolean => !f || d.title.toLowerCase().includes(f)
    return {
      custom: dashboards.filter((d) => d.custom && match(d)),
      builtin: dashboards.filter((d) => !d.custom && match(d))
    }
  }, [dashboards, q])

  if (error?.includes('NO_DD_KEYS')) return <MissingKeys />

  const item = (d: DatadogDashboard): React.ReactElement => (
    <button
      key={d.id}
      className={`dd-item${selected?.id === d.id ? ' sel' : ''}`}
      onClick={() => setSelected(d)}
      title={d.title}
    >
      {d.title}
    </button>
  )

  return (
    <div className="dd-tab">
      <PanelGroup direction="horizontal" autoSaveId="dd-h">
        <Panel defaultSize={26} minSize={16}>
          <div className="dd-listcol">
            <div className="dd-listbar">
              <div className="app-search app-search--sm app-search--grow">
                <Icon name="search" size={13} />
                <input
                  placeholder="Search dashboards…"
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                />
              </div>
              <IconButton
                icon="refresh"
                size="xs"
                variant="ghost"
                title="Refresh"
                onClick={reload}
              />
            </div>
            <div className="dd-list">
              {loading && <div className="side-term-hint">Loading dashboards…</div>}
              {error && !error.includes('NO_DD_KEYS') && (
                <div className="gh-state gh-error">{error}</div>
              )}
              {custom.length > 0 && <div className="dd-group">Custom</div>}
              {custom.map(item)}
              {builtin.length > 0 && <div className="dd-group">Built-in</div>}
              {builtin.map(item)}
            </div>
          </div>
        </Panel>
        <PanelResizeHandle className="resize-handle" />
        <Panel defaultSize={74} minSize={30}>
          <div className="dd-view">
            {selected ? (
              <BrowserView
                viewId="datadog-dashboard"
                src={selected.url}
                editableAddress={false}
                onActivate={onActivate}
              />
            ) : (
              <div className="placeholder">
                <div className="ph-sub">Select a dashboard.</div>
              </div>
            )}
          </div>
        </Panel>
      </PanelGroup>
    </div>
  )
}

export function DatadogTab() {
  const settings = useSettings()
  const appBase = `https://app.${settings?.ddSite || 'datadoghq.com'}`
  const [pages, setPages] = useState(SECTIONS)
  const [section, setSection] = useState(SECTIONS[0].key)
  const [visited, setVisited] = useState(() => new Set([SECTIONS[0].key]))
  const nextPageId = useRef(0)
  const webContents = useRef(new Map<string, number>())

  useEffect(
    () =>
      browserRouter.register({
        ownsWc: (id) => [...webContents.current.values()].includes(id),
        addTab: (url, sourceId) => {
          const key = `link-${++nextPageId.current}`
          const returnTo = [...webContents.current].find(([, id]) => id === sourceId)?.[0]
          setPages((current) => [
            ...current,
            { key, label: 'Datadog', icon: 'globe', url, closeable: true, returnTo }
          ])
          setVisited((current) => new Set(current).add(key))
          setSection(key)
        }
      }),
    []
  )

  const closePage = (key: string): void => {
    const index = pages.findIndex((page) => page.key === key)
    const returnTo = pages[index]?.returnTo
    const remaining = pages.filter((page) => page.key !== key)
    webContents.current.delete(key)
    setVisited((current) => {
      const next = new Set(current)
      next.delete(key)
      return next
    })
    void window.api.browserView.destroy(`datadog-${key}`)
    setPages(remaining)
    if (section === key) {
      setSection(
        remaining.some((page) => page.key === returnTo)
          ? returnTo!
          : (remaining[Math.max(0, index - 1)]?.key ?? SECTIONS[0].key)
      )
    }
  }

  return (
    <div className="dd-tab-wrap">
      <div className="pane-side-workspace-header dd-workspace-header">
        <div className="pane-side-workspace-tabs">
          {pages.map((page) => (
            <WorkspaceTab
              key={page.key}
              active={section === page.key}
              title={page.label}
              closeLabel={page.closeable ? `Close ${page.label}` : undefined}
              onSelect={() => {
                setVisited((current) => new Set(current).add(page.key))
                setSection(page.key)
              }}
              onClose={page.closeable ? () => closePage(page.key) : undefined}
              icon={<Icon name={page.icon} size={14} />}
            >
              {page.label}
            </WorkspaceTab>
          ))}
        </div>
      </div>
      <div className="dd-section-body">
        <div className="tab-layer" style={{ display: section === 'dashboards' ? 'block' : 'none' }}>
          <DashboardsSection
            onActivate={(webContentsId) => webContents.current.set('dashboards', webContentsId)}
          />
        </div>
        {pages
          .filter((page) => page.url && visited.has(page.key))
          .map((page) => (
            <div
              key={page.key}
              className="tab-layer"
              style={{ display: section === page.key ? 'block' : 'none' }}
            >
              <BrowserView
                viewId={`datadog-${page.key}`}
                src={page.url?.startsWith('/') ? appBase + page.url : (page.url ?? appBase)}
                editableAddress={false}
                active={section === page.key}
                onActivate={(webContentsId) => webContents.current.set(page.key, webContentsId)}
                onTitle={(title) => {
                  if (!page.closeable || !title) return
                  setPages((current) =>
                    current.map((item) =>
                      item.key === page.key ? { ...item, label: title } : item
                    )
                  )
                }}
              />
            </div>
          ))}
      </div>
    </div>
  )
}

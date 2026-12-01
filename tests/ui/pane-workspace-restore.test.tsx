import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
vi.mock('../../src/sidebar/featureActions', () => ({
  displayRepo: (name: string) => name,
  shortRepo: (name: string) => name,
  editorForRepo: () => 'VS Code',
  WORKOS_REPOS: new Set()
}))
vi.mock('../../src/chat/ChatPane', () => ({ ChatPane: () => <div>Chat</div> }))
vi.mock('../../src/panes/TermSidebar', () => ({ TermSidebar: () => null }))
vi.mock('../../src/panes/TerminalPane', () => ({ TerminalPane: () => null }))
vi.mock('../../src/panes/BrowserWorkspace', () => ({
  BrowserWorkspace: ({ tabs, activeTabId, onAddTab }: any) => (
    <div data-testid="browser">
      <span>{tabs.find((t: any) => t.id === activeTabId)?.url}</span>
      <button onClick={() => onAddTab('https://example.com/new')}>New test tab</button>
    </div>
  )
}))
vi.mock('../../src/lib/settingsStore', () => ({
  useSettings: () => null,
  settingsStore: { get: () => null }
}))
vi.mock('../../src/lib/sessionAlerts', () => ({
  useSessionAlerts: () => new Set(),
  sessionAlerts: { clear: vi.fn() }
}))
vi.mock('../../src/lib/agentStates', () => ({ useAgentStates: () => ({}) }))
vi.mock('../../src/sidebar/useRepos', () => ({ useRepos: () => ({ repos: [] }) }))
vi.mock('../../src/sidebar/useFlatSessions', () => ({ useFlatSessions: () => [] }))
import { PaneGrid, type Pane } from '../../src/panes/PaneGrid'
import { workspaceStorageKey } from '../../src/panes/useSessionPaneState'

const pane: Pane = {
  paneId: 3,
  terminalId: '',
  sessionId: 'restore-test',
  providerId: 'codex',
  opts: { cwd: '/repo', providerId: 'codex' }
}
function grid(paneId: number) {
  return (
    <PaneGrid
      panes={[{ ...pane, paneId }]}
      layout="cols"
      splitKey="test"
      focusedId={null}
      onClose={vi.fn()}
      onReorder={vi.fn()}
      onExtract={vi.fn()}
      onFocus={vi.fn()}
      onRename={vi.fn()}
      onSplitPane={vi.fn()}
    />
  )
}
beforeEach(() => {
  const data = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key)
  })
  window.api = {
    chat: { onOpenPane: vi.fn(() => vi.fn()) },
    terminal: { create: vi.fn(), kill: vi.fn() },
    browserView: {
      destroy: vi.fn().mockResolvedValue(undefined),
      setVisible: vi.fn().mockResolvedValue(undefined)
    }
  } as unknown as typeof window.api
  for (const [field, value] of Object.entries({
    view: 'browser',
    tabs: ['browser:4'],
    browsers: [{ id: 4, url: 'https://example.com/saved', title: 'Saved page' }],
    activeBrowser: 4,
    width: 700
  })) {
    localStorage.setItem(workspaceStorageKey(pane, field)!, JSON.stringify(value))
  }
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('renders the restored side panel and restores newly opened tabs after the whole grid remounts', () => {
  const first = render(grid(3))
  expect(first.container.querySelector('.pane-side-workspace')?.getAttribute('aria-hidden')).toBe(
    'false'
  )
  expect(screen.getByTestId('browser').textContent).toContain('https://example.com/saved')
  fireEvent.click(screen.getByText('New test tab'))
  expect(screen.getByTestId('browser').textContent).toContain('https://example.com/new')
  first.unmount()
  const second = render(grid(88))
  expect(second.container.querySelector('.pane-side-workspace')?.getAttribute('aria-hidden')).toBe(
    'false'
  )
  expect(screen.getByTestId('browser').textContent).toContain('https://example.com/new')
  expect(window.api.terminal.create).not.toHaveBeenCalled()
})

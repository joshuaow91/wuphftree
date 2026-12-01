import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mermaidRun = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))
vi.mock('mermaid', () => ({ default: { initialize: vi.fn(), run: mermaidRun } }))

vi.mock('@pierre/diffs/react', () => ({
  Virtualizer: ({ children, className, contentClassName }: any) => (
    <div className={className}>
      <div className={contentClassName}>{children}</div>
    </div>
  ),
  PatchDiff: ({ patch, options }: { patch: string; options: Record<string, unknown> }) =>
    options.diffStyle === 'split' ? (
      <div className="diff-split-grid" data-token-hover={Boolean(options.onTokenEnter)}>
        <div className="diff-split-row">
          <pre>{patch}</pre>
          <pre>{patch}</pre>
        </div>
      </div>
    ) : (
      <pre className="diff-code-grid" data-token-hover={Boolean(options.onTokenEnter)}>
        <span
          onMouseEnter={(event) =>
            (options.onTokenEnter as any)?.(
              {
                tokenText: 'display',
                tokenElement: event.currentTarget,
                lineNumber: 4,
                side: 'additions'
              },
              event
            )
          }
        >
          {patch}
        </span>
      </pre>
    ),
  File: ({
    file,
    selectedLines,
    className
  }: {
    file: { name: string; contents: string }
    selectedLines?: { start: number }
    className?: string
  }) => (
    <pre
      role="region"
      aria-label={file.name}
      className={className}
      data-selected-line={selectedLines?.start}
    >
      {file.contents}
    </pre>
  )
}))

vi.mock('@pierre/trees/react', async () => {
  const React = await import('react')
  return {
    useFileTree: (options: any) => ({
      model: {
        options,
        resetPaths(paths: string[]) {
          this.options.paths = paths
        },
        setGitStatus(gitStatus: unknown) {
          this.options.gitStatus = gitStatus
        },
        getSelectedPaths: () => [],
        getItem: () => null
      }
    }),
    FileTree: ({ model, className }: any) => {
      const paths = model.options.paths as string[]
      const directories = [
        ...new Set(
          paths.flatMap((path) => {
            const parts = path.split('/').filter(Boolean)
            return parts
              .slice(0, -1)
              .map(
                (_, index) =>
                  `${path.startsWith('/') ? '/' : ''}${parts.slice(0, index + 1).join('/')}`
              )
          })
        )
      ]
      const [collapsed, setCollapsed] = React.useState(
        () => new Set<string>(model.options.initialExpansion === 'closed' ? directories : [])
      )
      const hidden = (path: string) =>
        [...collapsed].some((directory) => path.startsWith(`${directory}/`))
      const status = new Map(
        (model.options.gitStatus ?? []).map((entry: any) => [entry.path, entry.status])
      )
      return (
        <div className={`${className} files-workspace-list`}>
          {directories.map((directory) =>
            hidden(directory) ? null : (
              <button
                key={directory}
                className="directory"
                onClick={() =>
                  setCollapsed((current) => {
                    const next = new Set(current)
                    next.has(directory) ? next.delete(directory) : next.add(directory)
                    return next
                  })
                }
              >
                <svg />
                <span>{directory.split('/').pop()}</span>
              </button>
            )
          )}
          {paths.map((path) =>
            hidden(path) ? null : (
              <button
                key={path}
                className="file"
                title={
                  status.has(path)
                    ? `${path} · ${status.get(path) === 'untracked' ? 'untracked' : 'M'}`
                    : path
                }
                onClick={() => model.options.onSelectionChange([path])}
              >
                <span className="file-type-icon">
                  <svg />
                </span>
                <span>{path.split('/').pop()}</span>
              </button>
            )
          )}
        </div>
      )
    }
  }
})

vi.mock('../../src/panes/BrowserView', () => ({
  BrowserView: ({
    viewId,
    src,
    onCompare,
    onActivate,
    onDeviceLayout,
    onLoading,
    linkedLoading
  }: {
    viewId: string
    src: string
    onCompare?: () => void
    onActivate?: (webContentsId: number) => void
    onDeviceLayout?: (layout: { enabled: boolean; width: number }) => void
    onLoading?: (loading: boolean) => void
    linkedLoading?: boolean
  }) => (
    <div
      data-testid="browser-view"
      data-view-id={viewId}
      data-src={src}
      data-linked-loading={String(Boolean(linkedLoading))}
      data-empty-state={String(src === 'about:blank')}
    >
      {onActivate && <button onClick={() => onActivate(101)}>Activate browser</button>}
      {onCompare && <button onClick={onCompare}>Add desktop comparison view</button>}
      {onDeviceLayout && (
        <button
          aria-label={`Set width for ${viewId}`}
          onClick={() =>
            onDeviceLayout({ enabled: true, width: viewId.endsWith('-compare') ? 390 : 1200 })
          }
        >
          Set device width
        </button>
      )}
      {onLoading && <button onClick={() => onLoading(true)}>Start loading comparison</button>}
    </div>
  )
}))
vi.mock('../../src/themes/themeStore', () => ({
  useTheme: () => ({ name: 'dark' }),
  isDarkTheme: () => true
}))
vi.mock('../../src/sidebar/featureActions', () => ({ shortRepo: (name: string) => name }))

import { CodexPinnedSummary } from '../../src/chat/CodexPinnedSummary'
import { ChatMarkdown } from '../../src/chat/ChatMarkdown'
import { artifactFromCodexMcpItem } from '../../src/chat/codexArtifact'
import { ChangedFiles } from '../../src/chat/ChatTimeline'
import { PierreFile } from '../../src/diff/PierreFile'
import { DiffView } from '../../src/diff/DiffView'
import { DiffPanel } from '../../src/diff/DiffPanel'
import { DiffRepoTabs } from '../../src/diff/DiffRepoTabs'
import { artifactBus } from '../../src/lib/artifactBus'
import { fileBus } from '../../src/lib/fileBus'
import { diffBus } from '../../src/lib/diffBus'
import { sourceBus } from '../../src/lib/sourceBus'
import { BrowserWorkspace, type BrowserTab } from '../../src/panes/BrowserWorkspace'
import { browserRouter } from '../../src/lib/browserRouter'
import { FilesWorkspace } from '../../src/panes/FilesWorkspace'

const browserView = {
  destroy: vi.fn().mockResolvedValue(undefined),
  destroyPrefix: vi.fn().mockResolvedValue(undefined),
  setVisible: vi.fn().mockResolvedValue(undefined)
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
  vi.stubGlobal('localStorage', {
    getItem: vi.fn(() => null),
    setItem: vi.fn(),
    removeItem: vi.fn(),
    clear: vi.fn()
  })
  vi.stubGlobal('api', undefined)
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      browserView,
      settings: {
        get: vi.fn().mockResolvedValue({}),
        set: vi.fn()
      },
      sessionBinding: {
        get: vi.fn().mockResolvedValue(null)
      },
      worktree: {
        listRepos: vi.fn().mockResolvedValue([]),
        branchOf: vi.fn().mockResolvedValue(null)
      },
      branch: {
        status: vi.fn()
      },
      diff: {
        changes: vi.fn().mockResolvedValue({
          base: 'origin/main',
          files: [{ path: 'src/App.tsx', status: 'M', additions: 1, deletions: 0, binary: false }]
        }),
        fileDiff: vi
          .fn()
          .mockResolvedValue(
            'diff --git a/src/App.tsx b/src/App.tsx\n--- a/src/App.tsx\n+++ b/src/App.tsx\n@@ -1 +1 @@\n-old\n+new'
          ),
        turnChanges: vi.fn(),
        turnFileDiff: vi.fn(),
        revertTurn: vi.fn().mockResolvedValue({ ok: true })
      },
      system: {
        listFiles: vi.fn().mockResolvedValue(['src/App.tsx', 'src/plain.ts']),
        readTextFile: vi.fn().mockResolvedValue('file contents'),
        readFileDataUrl: vi.fn().mockResolvedValue('data:image/png;base64,c2NyZWVuc2hvdA=='),
        readPreviewDataUrl: vi.fn().mockResolvedValue(null),
        writeClipboard: vi.fn(),
        revealPath: vi.fn(),
        openPathWith: vi.fn(),
        openPathDefault: vi.fn(),
        appIcon: vi.fn().mockResolvedValue(null),
        openFileOnGitHub: vi.fn(),
        saveFileAs: vi.fn()
      }
    }
  })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('Codex summary', () => {
  it('keeps Sources available when empty and wires its plus menu', () => {
    const onAttachSources = vi.fn()
    render(
      <CodexPinnedSummary
        presentation="rail"
        artifacts={[]}
        workEntries={[]}
        attachedFiles={[]}
        onOpenArtifact={vi.fn()}
        onCreateOutput={vi.fn()}
        onOpenSource={vi.fn()}
        onUsePlugins={vi.fn()}
        onAttachSources={onAttachSources}
      />
    )
    expect(
      screen.getByRole('complementary', { name: 'Session summary' }).classList.contains('is-rail')
    ).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Add sources' }))
    fireEvent.click(screen.getByRole('button', { name: /Attach files or folders/i }))
    expect(onAttachSources).toHaveBeenCalledOnce()
  })

  it('opens tool sources instead of rendering dead rows', () => {
    const onOpenSource = vi.fn()
    render(
      <CodexPinnedSummary
        artifacts={[]}
        workEntries={[
          {
            id: 'tool-1',
            label: 'mcp tool',
            toolTitle: 'node_repl',
            toolData: { providerName: 'node_repl' }
          } as any
        ]}
        attachedFiles={[]}
        onOpenArtifact={vi.fn()}
        onCreateOutput={vi.fn()}
        onOpenSource={onOpenSource}
        onUsePlugins={vi.fn()}
        onAttachSources={vi.fn()}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'node_repl' }))
    expect(onOpenSource).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'tool', value: 'node_repl' })
    )
  })

  it('renders and wires every screenshot-backed Summary section', () => {
    const onOpenArtifact = vi.fn()
    const plan = { id: 'plan', title: 'Plan', uri: 'wuphftree-plan://session/plan.md' } as any
    const output = { id: 'output', title: 'Report.md', uri: 'file:///repo/Report.md' } as any
    render(
      <CodexPinnedSummary
        artifacts={[plan, output]}
        workEntries={
          [
            {
              id: 'process',
              label: 'exec_command',
              detail: 'Run tests',
              toolLifecycleStatus: 'running'
            },
            {
              id: 'computer',
              label: 'computer',
              detail: 'completed',
              toolTitle: 'Picture in Picture',
              toolData: { type: 'computerUse' }
            },
            {
              id: 'agent',
              label: 'Agent',
              toolTitle: 'Agent',
              toolData: {
                type: 'collabAgentToolCall',
                tool: 'spawnAgent',
                receiverThreadIds: ['agent-1']
              },
              toolLifecycleStatus: 'completed'
            }
          ] as any
        }
        attachedFiles={['/repo/reference.png']}
        onOpenArtifact={onOpenArtifact}
        onCreateOutput={vi.fn()}
        onOpenSource={vi.fn()}
        onUsePlugins={vi.fn()}
        onAttachSources={vi.fn()}
      />
    )
    expect(screen.getByText('Plan')).toBeTruthy()
    expect(screen.getByText('Outputs')).toBeTruthy()
    expect(screen.getByText('Background processes')).toBeTruthy()
    expect(screen.getByText('Computer use')).toBeTruthy()
    expect(screen.getByText('Subagents')).toBeTruthy()
    expect(screen.getByText('Sources')).toBeTruthy()
    expect(screen.getAllByText('Picture in Picture')).toHaveLength(2)
    expect(screen.getByText('1 used')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'View plan' }))
    fireEvent.click(screen.getByRole('button', { name: 'Report.md' }))
    expect(onOpenArtifact.mock.calls).toEqual([[plan], [output]])
  })
})

describe('Changed files card', () => {
  it('undoes the exact checkpointed turn and reports completion', async () => {
    render(
      <ChangedFiles
        summary={{
          turnId: 'turn-1',
          files: [
            { path: '/repo/src/App.tsx', repo: '/repo', status: 'M', additions: 1, deletions: 0 }
          ]
        }}
        sessionKey="session-1"
        cwd="/repo"
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await screen.findByRole('button', { name: 'Undone' })
    expect(window.api.diff.revertTurn).toHaveBeenCalledWith('session-1', 'turn-1')
  })

  it('routes Review to the session workspace using the bound checkout', () => {
    const route = vi.fn(() => true)
    const dispose = diffBus.setPaneRouter(route)
    render(
      <ChangedFiles
        summary={{
          turnId: 'turn-1',
          files: [
            { path: '/repo/src/App.tsx', repo: '/repo', status: 'M', additions: 1, deletions: 0 }
          ]
        }}
        sessionKey="session-1"
        cwd="/repo"
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Review' }))
    expect(route).toHaveBeenCalledWith('', '/repo/src/App.tsx', {
      key: 'session-1',
      turnId: 'turn-1',
      cwd: '/repo'
    })
    dispose()
  })
})

describe('Chat file references', () => {
  it('renders Mermaid fences as diagrams instead of code blocks', async () => {
    render(
      <ChatMarkdown
        text={'Here is the flow. ```mermaid\nflowchart LR\nA --> B\n```\nThe explanation.'}
      />
    )

    await waitFor(() => expect(mermaidRun).toHaveBeenCalled())
    expect(document.querySelector('.chat-mermaid')?.textContent).toContain('flowchart LR')
    expect(document.querySelector('.chat-md')?.textContent).toContain('The explanation.')
    expect(screen.queryByRole('button', { name: 'Copy code' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Open diagram in large view' }))
    expect(screen.getByRole('dialog', { name: 'Diagram' }).textContent).toContain('flowchart LR')
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Diagram' })).toBeNull()
  })

  it('copies code blocks and tables through Electron clipboard', async () => {
    vi.mocked(window.api.system.writeClipboard).mockResolvedValue(undefined)
    render(
      <ChatMarkdown
        text={'```js\nconst answer = 42\n```\n\n| Name | Value |\n| --- | --- |\n| answer | 42 |'}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Copy code' }))
    fireEvent.click(screen.getByRole('button', { name: 'Copy table' }))

    await waitFor(() => {
      expect(window.api.system.writeClipboard).toHaveBeenCalledWith('const answer = 42')
      expect(window.api.system.writeClipboard).toHaveBeenCalledWith('Name\tValue\nanswer\t42')
    })
  })

  it('links plain file names with line numbers into the Files workspace', () => {
    const route = vi.fn(() => true)
    const dispose = fileBus.setRouter(route)
    render(
      <ChatMarkdown
        text="Inspect src/pages/StepServiceTypeTiles.tsx (line 125) before shipping."
        cwd="/repo"
        sessionId="session-1"
      />
    )
    const link = screen.getByRole('link', { name: /StepServiceTypeTiles\.tsx/i })
    expect(link.classList.contains('chat-file-link')).toBe(true)
    fireEvent.click(link)
    expect(route).toHaveBeenCalledWith({
      path: 'src/pages/StepServiceTypeTiles.tsx',
      line: 125,
      column: undefined,
      cwd: '/repo',
      sessionId: 'session-1'
    })
    dispose()
  })

  it('does not rewrite file-looking values inside raw HTML', () => {
    const { container } = render(
      <ChatMarkdown text={'<img src="assets/logo.png">\n<code>src/App.tsx</code>'} />
    )
    expect(container.querySelector('img')?.getAttribute('src')).toBe('assets/logo.png')
    expect(container.querySelector('code')?.textContent).toBe('src/App.tsx')
    expect(container.querySelector('.chat-file-link')).toBeNull()
  })

  it('opens a link as an artifact only when that path was presented as an artifact', () => {
    const openArtifact = vi.fn()
    const disposeArtifact = artifactBus.subscribe(openArtifact)
    const openFile = vi.fn(() => true)
    const disposeFile = fileBus.setRouter(openFile)
    artifactBus.announce('session-1', [
      {
        id: 'gallery',
        title: 'Active Example gallery',
        kind: 'html',
        uri: '/repo/output/card-gallery/index.html'
      }
    ])
    render(
      <ChatMarkdown
        text="[Open the active Example gallery](output/card-gallery/index.html)"
        cwd="/repo"
        sessionId="session-1"
      />
    )

    fireEvent.click(screen.getByRole('link', { name: 'Open the active Example gallery' }))

    expect(openArtifact).toHaveBeenCalledWith('session-1', {
      id: 'gallery',
      title: 'Active Example gallery',
      kind: 'html',
      uri: '/repo/output/card-gallery/index.html'
    })
    expect(openFile).not.toHaveBeenCalled()
    disposeFile()
    disposeArtifact()
  })

  it('keeps an unregistered HTML path in the Files workspace', () => {
    artifactBus.announce('session-files', [])
    const openArtifact = vi.fn()
    const disposeArtifact = artifactBus.subscribe(openArtifact)
    const openFile = vi.fn(() => true)
    const disposeFile = fileBus.setRouter(openFile)
    render(<ChatMarkdown text="Inspect output/debug.html" cwd="/repo" sessionId="session-files" />)

    fireEvent.click(screen.getByRole('link', { name: 'output/debug.html' }))

    expect(openFile).toHaveBeenCalledWith({
      path: 'output/debug.html',
      line: undefined,
      column: undefined,
      cwd: '/repo',
      sessionId: 'session-files'
    })
    expect(openArtifact).not.toHaveBeenCalled()
    disposeFile()
    disposeArtifact()
  })

  it('matches a registered file URL to an absolute chat link', () => {
    const openArtifact = vi.fn()
    const disposeArtifact = artifactBus.subscribe(openArtifact)
    artifactBus.announce('session-file-url', [
      {
        id: 'gallery-file-url',
        title: 'Campaign cards',
        kind: 'html',
        uri: 'file:///Users/developer/example-gallery/index.html'
      }
    ])
    render(
      <ChatMarkdown
        text="[Open the active Example gallery](/Users/developer/example-gallery/index.html)"
        sessionId="session-file-url"
      />
    )

    fireEvent.click(screen.getByRole('link', { name: 'Open the active Example gallery' }))

    expect(openArtifact).toHaveBeenCalledWith(
      'session-file-url',
      expect.objectContaining({ id: 'gallery-file-url' })
    )
    disposeArtifact()
  })
})

describe('Codex transcript artifacts', () => {
  it('restores present_artifact MCP calls as artifacts when reopening a session', () => {
    const artifact = artifactFromCodexMcpItem({
      type: 'mcpToolCall',
      id: 'artifact-call',
      server: 'agent-browser',
      tool: 'present_artifact',
      status: 'completed',
      arguments: {
        kind: 'html',
        uri: '/Users/developer/example-gallery/index.html',
        title: 'Active Example campaign card gallery',
        description: '306 locally rendered cards'
      }
    })

    expect(artifact).toEqual({
      id: 'artifact-call',
      title: 'Active Example campaign card gallery',
      uri: '/Users/developer/example-gallery/index.html',
      kind: 'html',
      description: '306 locally rendered cards',
      mimeType: undefined
    })
  })

  it('does not treat ordinary MCP calls or incomplete presentations as artifacts', () => {
    expect(
      artifactFromCodexMcpItem({
        type: 'mcpToolCall',
        id: 'browser-call',
        server: 'agent-browser',
        tool: 'browser_snapshot',
        arguments: { uri: '/tmp/output.html', title: 'Output' }
      })
    ).toBeNull()
    expect(
      artifactFromCodexMcpItem({
        type: 'mcpToolCall',
        id: 'incomplete-artifact',
        server: 'agent-browser',
        tool: 'present_artifact',
        arguments: { uri: '/tmp/output.html' }
      })
    ).toBeNull()
  })
})

describe('Kept-alive workspace routing', () => {
  it('lets the matching source router claim a preview request', () => {
    const matching = vi.fn(() => true)
    const hidden = vi.fn(() => false)
    const disposeMatching = sourceBus.setRouter(matching)
    const disposeHidden = sourceBus.setRouter(hidden)

    expect(
      sourceBus.open({ sessionId: 'session-1', cwd: '/repo', value: 'http://localhost:5173' })
    ).toBe(true)
    expect(hidden).toHaveBeenCalledOnce()
    expect(matching).toHaveBeenCalledOnce()

    disposeHidden()
    disposeMatching()
  })

  it('retains file and review routers for every mounted workspace window', () => {
    const matchingFile = vi.fn(() => true)
    const hiddenFile = vi.fn(() => false)
    const disposeMatchingFile = fileBus.setRouter(matchingFile)
    const disposeHiddenFile = fileBus.setRouter(hiddenFile)
    expect(fileBus.open({ path: '/repo/src/App.tsx', sessionId: 'session-1' })).toBe(true)
    expect(matchingFile).toHaveBeenCalledOnce()

    const matchingDiff = vi.fn(() => true)
    const hiddenDiff = vi.fn(() => false)
    const disposeMatchingDiff = diffBus.setPaneRouter(matchingDiff)
    const disposeHiddenDiff = diffBus.setPaneRouter(hiddenDiff)
    diffBus.openTab('/repo', '/repo/src/App.tsx')
    expect(matchingDiff).toHaveBeenCalledOnce()

    disposeHiddenDiff()
    disposeMatchingDiff()
    disposeHiddenFile()
    disposeMatchingFile()
  })
})

describe('Files workspace', () => {
  it('restores file tab order and manual selection without reopening a closed file', async () => {
    const data = new Map<string, string>()
    vi.mocked(localStorage.getItem).mockImplementation((key) => data.get(key) ?? null)
    vi.mocked(localStorage.setItem).mockImplementation((key, value) => {
      data.set(key, value)
    })
    const first = render(
      <FilesWorkspace cwd="/repo" selectedPath="src/plain.ts" persistenceKey="session-files" />
    )
    await waitFor(() =>
      expect(first.container.querySelectorAll('.workspace-file-tab')).toHaveLength(1)
    )
    first.rerender(
      <FilesWorkspace cwd="/repo" selectedPath="src/App.tsx" persistenceKey="session-files" />
    )
    await waitFor(() =>
      expect(first.container.querySelectorAll('.workspace-file-tab')).toHaveLength(2)
    )
    fireEvent.click(
      first.container.querySelectorAll<HTMLButtonElement>(
        '.workspace-file-tab .workspace-tab-main'
      )[0]
    )
    first.unmount()
    const second = render(
      <FilesWorkspace cwd="/repo" selectedPath="src/App.tsx" persistenceKey="session-files" />
    )
    await waitFor(() =>
      expect(second.container.querySelectorAll('.workspace-file-tab')).toHaveLength(2)
    )
    expect(second.container.querySelector('.workspace-file-tab.on')?.textContent).toContain(
      'plain.ts'
    )
    fireEvent.click(screen.getByRole('button', { name: 'Close App.tsx' }))
    second.unmount()
    const third = render(
      <FilesWorkspace cwd="/repo" selectedPath="src/App.tsx" persistenceKey="session-files" />
    )
    await waitFor(() =>
      expect(third.container.querySelectorAll('.workspace-file-tab')).toHaveLength(1)
    )
    expect(third.container.querySelector('.workspace-file-tab')?.textContent).toContain('plain.ts')
  })

  it('reorders open file tabs by dragging', async () => {
    const { rerender, container } = render(
      <FilesWorkspace cwd="/repo" selectedPath="src/plain.ts" />
    )
    rerender(<FilesWorkspace cwd="/repo" selectedPath="src/App.tsx" />)
    await waitFor(() => expect(container.querySelectorAll('.workspace-file-tab')).toHaveLength(2))
    const tabs = container.querySelectorAll<HTMLElement>('.workspace-file-tab')
    const dataTransfer = { effectAllowed: '' }
    fireEvent.dragStart(tabs[1], { dataTransfer })
    fireEvent.dragOver(tabs[0], { dataTransfer })
    expect(
      container.querySelector('.workspace-file-tab .workspace-tab-main > span:last-child')
        ?.textContent
    ).toBe('App.tsx')
    fireEvent.drop(tabs[0], { dataTransfer })
    expect(
      container.querySelector('.workspace-file-tab .workspace-tab-main > span:last-child')
        ?.textContent
    ).toBe('App.tsx')
  })

  it('loads every bound repository as its own tree root without truncating files', async () => {
    const manyDashboardFiles = Array.from({ length: 520 }, (_, index) => `src/file-${index}.ts`)
    ;(window.api.system.listFiles as any)
      .mockResolvedValueOnce(manyDashboardFiles)
      .mockResolvedValueOnce(['service/Main.java'])
    render(
      <FilesWorkspace
        cwd="/feature"
        roots={[
          { name: 'example_dashboard', path: '/worktrees/dashboard' },
          { name: 'example_server', path: '/worktrees/server' }
        ]}
      />
    )
    await screen.findByText('example_dashboard')
    expect(screen.getByText('example_server')).toBeTruthy()
    expect(screen.getByText('file-519.ts')).toBeTruthy()
    expect(window.api.system.listFiles).toHaveBeenCalledWith('/worktrees/dashboard')
    expect(window.api.system.listFiles).toHaveBeenCalledWith('/worktrees/server')
  })

  it('resolves an inline relative file reference against a bound repository', async () => {
    ;(window.api.system.listFiles as any)
      .mockResolvedValueOnce(['src/Dashboard.tsx'])
      .mockResolvedValueOnce(['service/Main.java'])
    render(
      <FilesWorkspace
        cwd="/feature"
        roots={[
          { name: 'example_dashboard', path: '/worktrees/dashboard' },
          { name: 'example_server', path: '/worktrees/server' }
        ]}
        selectedPath="src/Dashboard.tsx"
        selectedLine={12}
      />
    )
    await waitFor(() =>
      expect(window.api.system.readTextFile).toHaveBeenCalledWith(
        '/worktrees/dashboard',
        '/worktrees/dashboard/src/Dashboard.tsx'
      )
    )
    expect(screen.getByRole('region', { name: 'example_dashboard/src/Dashboard.tsx' })).toBeTruthy()
  })

  it('uses folder and React icons and ignores stale file reads', async () => {
    let resolveFirst!: (value: string) => void
    const readTextFile = vi
      .fn()
      .mockImplementationOnce(() => new Promise<string>((resolve) => (resolveFirst = resolve)))
      .mockResolvedValue('new file')
    ;(window.api.system.readTextFile as any) = readTextFile
    const { container, rerender } = render(
      <FilesWorkspace cwd="/repo" selectedPath="src/plain.ts" toggleTreeRequest={0} />
    )
    await screen.findByText('App.tsx')
    fireEvent.click(screen.getByText('App.tsx'))
    await waitFor(() =>
      expect(screen.getByRole('region', { name: 'src/App.tsx' }).textContent).toContain('new file')
    )
    resolveFirst('stale file')
    await Promise.resolve()
    expect(screen.getByRole('region', { name: 'src/App.tsx' }).textContent).toContain('new file')
    expect(document.querySelector('.files-workspace-list .directory svg')).not.toBeNull()
    expect(
      container.querySelector('.files-workspace-list .file .file-type-icon svg')
    ).not.toBeNull()
    expect(readTextFile).toHaveBeenCalledWith('/repo', '/repo/src/App.tsx')
    const viewer = container.querySelector<HTMLElement>('.pierre-file')!
    expect(viewer.closest('.pierre-file-viewport')).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Open' }))
    expect(window.api.system.openPathWith).toHaveBeenCalledWith(
      '/repo/src/App.tsx',
      'Visual Studio Code'
    )
    fireEvent.click(screen.getByRole('button', { name: 'Open options' }))
    await waitFor(() =>
      expect(window.api.system.appIcon).toHaveBeenCalledWith('Visual Studio Code')
    )
    expect(screen.getByRole('button', { name: 'VS Code' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Open options' }))
    expect(screen.queryByRole('button', { name: 'VS Code' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Open options' }))
    expect(screen.getByRole('button', { name: /Default app/i })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Open in GitHub/i })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Save as/i })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Default app/i }))
    expect(window.api.system.openPathDefault).toHaveBeenCalledWith('/repo/src/App.tsx')
    rerender(<FilesWorkspace cwd="/repo" selectedPath="src/App.tsx" toggleTreeRequest={1} />)
    expect(container.querySelector('.files-workspace-tree')).toBeNull()
    rerender(<FilesWorkspace cwd="/repo" selectedPath="screenshots/reference.png" />)
    await waitFor(() =>
      expect(container.querySelector('.files-workspace-image img')?.getAttribute('src')).toBe(
        'data:image/png;base64,c2NyZWVuc2hvdA=='
      )
    )
  })
})

describe('Browser workspace', () => {
  const browserTabs = (...urls: string[]): BrowserTab[] =>
    urls.map((url, id) => ({ id, url, title: url === 'about:blank' ? 'New tab' : url }))
  const browserProps = (tabs: BrowserTab[], activeTabId = 0) => ({
    viewId: 'pane-tabs',
    tabs,
    activeTabId,
    onAddTab: vi.fn(),
    onCloseTab: vi.fn(),
    onUpdateTab: vi.fn()
  })

  it('keeps multiple browser pages mounted and selects one by id', () => {
    render(
      <BrowserWorkspace
        {...browserProps(browserTabs('https://initial.example', 'about:blank'), 1)}
      />
    )
    const views = screen.getAllByTestId('browser-view')
    expect(views).toHaveLength(2)
    expect(views[0].getAttribute('data-src')).toBe('https://initial.example')
    expect(views[1].getAttribute('data-empty-state')).toBe('true')
  })

  it('opens target-blank links in a new side-workspace tab', () => {
    const props = browserProps(browserTabs('https://initial.example'))
    render(<BrowserWorkspace {...props} />)

    fireEvent.click(screen.getByRole('button', { name: 'Activate browser' }))
    act(() => browserRouter.dispatch('https://linked.example', 101))

    expect(props.onAddTab).toHaveBeenCalledWith('https://linked.example')
  })

  it('keeps a preview failure scoped to its browser tab', () => {
    const tabs = [
      { id: 0, url: 'https://working.example', title: 'Working' },
      { id: 1, url: 'about:blank', title: 'Preview', error: 'No dev server running.' }
    ]
    const { container, rerender } = render(<BrowserWorkspace {...browserProps(tabs, 1)} />)
    expect(container.querySelector('.browser-workspace-pages > div.on')?.textContent).toContain(
      'No dev server running.'
    )

    rerender(<BrowserWorkspace {...browserProps(tabs, 0)} />)
    expect(
      container
        .querySelector('.browser-workspace-pages > div.on [data-testid="browser-view"]')
        ?.getAttribute('data-src')
    ).toBe('https://working.example')
  })

  it('opens and closes a side-by-side desktop comparison for the active page', () => {
    const { rerender } = render(
      <BrowserWorkspace
        {...browserProps(browserTabs('https://compare.example'))}
        viewId="pane-2-b"
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Add desktop comparison view' }))
    const views = screen.getAllByTestId('browser-view')
    expect(views).toHaveLength(2)
    expect(views[0].getAttribute('data-view-id')).toBe('pane-2-b-0')
    expect(views[1].getAttribute('data-view-id')).toBe('pane-2-b-0-compare')
    fireEvent.click(screen.getByRole('button', { name: 'Start loading comparison' }))
    expect(views[0].getAttribute('data-linked-loading')).toBe('true')
    expect(screen.queryByText('Mobile')).toBeNull()
    expect(screen.queryByText('Desktop')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Set width for pane-2-b-0' }))
    fireEvent.click(screen.getByRole('button', { name: 'Set width for pane-2-b-0-compare' }))
    const comparisonPanes = document.querySelectorAll<HTMLElement>('.browser-comparison-view')
    expect(Number(comparisonPanes[0].style.flexGrow)).toBeGreaterThan(0.7)
    expect(Number(comparisonPanes[1].style.flexGrow)).toBeLessThan(0.3)
    const comparisonContainer = comparisonPanes[0].parentElement as HTMLElement
    comparisonContainer.getBoundingClientRect = () => ({ left: 0, width: 1000 }) as DOMRect
    fireEvent.mouseDown(screen.getByRole('separator', { name: 'Resize browser comparison' }))
    fireEvent.mouseMove(document, { clientX: 400 })
    fireEvent.mouseUp(document)
    expect(Number(comparisonPanes[0].style.flexGrow)).toBeCloseTo(0.4)
    rerender(
      <BrowserWorkspace
        {...browserProps(browserTabs('https://compare.example'))}
        viewId="pane-2-b"
        active={false}
      />
    )
    expect(browserView.setVisible).toHaveBeenCalledWith('pane-2-b-0-compare', false)
    rerender(
      <BrowserWorkspace
        {...browserProps(browserTabs('https://compare.example'))}
        viewId="pane-2-b"
        active
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Add desktop comparison view' }))
    expect(screen.getAllByTestId('browser-view')).toHaveLength(1)
    expect(screen.getByTestId('browser-view').getAttribute('data-linked-loading')).toBe('false')
    expect(browserView.destroy).toHaveBeenCalledWith('pane-2-b-0-compare')
  })

  it('hides controlled pages with the workspace and cleans up views', () => {
    const { rerender, unmount } = render(
      <BrowserWorkspace
        {...browserProps(browserTabs('https://source.example'))}
        viewId="pane-1-b"
      />
    )
    rerender(
      <BrowserWorkspace
        {...browserProps(browserTabs('https://source.example'))}
        viewId="pane-1-b"
        active={false}
      />
    )
    expect(browserView.setVisible).toHaveBeenCalledWith('pane-1-b-0', false)
    unmount()
    expect(browserView.destroyPrefix).toHaveBeenCalledWith('pane-1-b-')
  })
})

describe('Pierre file', () => {
  it('passes content and the selected line to the file renderer and reveals it', async () => {
    render(
      <PierreFile
        path="src/App.tsx"
        content={`${'\n'.repeat(11)}export default App`}
        selectedLine={12}
      />
    )
    const renderer = screen.getByRole('region', { name: 'src/App.tsx' })
    expect(renderer.dataset.selectedLine).toBe('12')
    expect(renderer.textContent).toContain('export default App')
  })
})

describe('Pierre diff previews', () => {
  it('shows a changed image as a rich preview', async () => {
    ;(window.api.system.readPreviewDataUrl as any).mockResolvedValueOnce(
      'data:image/png;base64,cHJldmlldw=='
    )
    render(
      <DiffView
        text={'diff --git a/card.png b/card.png\n--- a/card.png\n+++ b/card.png'}
        loading={false}
        filePath="/repo/card.png"
      />
    )
    expect(await screen.findByRole('img', { name: 'card.png' })).toBeTruthy()
  })
})

describe('Review workspace', () => {
  it('uses a repository dropdown instead of repository tabs', async () => {
    ;(window.api.sessionBinding.get as any).mockResolvedValue({
      branch: 'feature/review',
      worktrees: { example_dashboard: '/repo/dashboard', example_server: '/repo/server' }
    })
    const onChange = vi.fn()
    render(<DiffRepoTabs sessionId="session-1" value="/repo/dashboard" onChange={onChange} />)

    fireEvent.click(await screen.findByRole('button', { name: /example_dashboard/i }))
    expect(screen.getByRole('button', { name: /example_server/i })).toBeTruthy()
    fireEvent.mouseDown(document.body)
    expect(screen.queryByRole('button', { name: /example_server/i })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /example_dashboard/i }))
    fireEvent.click(screen.getByRole('button', { name: /example_server/i }))
    expect(onChange).toHaveBeenCalledWith('/repo/server')
    expect(document.querySelector('.pane-tabs')).toBeNull()
  })

  it('filters a turn checkpoint to the selected repository and expands one file', async () => {
    ;(window.api.diff.turnChanges as any).mockResolvedValue({
      turnId: 'turn-1',
      files: [
        {
          repo: '/repo/dashboard',
          path: '/repo/dashboard/src/App.tsx',
          status: 'M',
          additions: 1,
          deletions: 1,
          binary: false
        },
        {
          repo: '/repo/server',
          path: '/repo/server/src/App.java',
          status: 'M',
          additions: 2,
          deletions: 0,
          binary: false
        }
      ]
    })
    ;(window.api.diff.turnFileDiff as any).mockResolvedValue(
      'diff --git a/src/App.tsx b/src/App.tsx\n--- a/src/App.tsx\n+++ b/src/App.tsx\n@@ -1 +1 @@\n-old\n+new'
    )
    render(
      <DiffPanel
        path="/repo/dashboard"
        workspaceMode
        turnSource={{ key: 'session-1', turnId: 'turn-1' }}
      />
    )

    const header = await screen.findByRole('button', { name: /Expand dashboard\/src\/App\.tsx/i })
    expect(screen.queryByText(/App\.java/)).toBeNull()
    fireEvent.click(header)
    await waitFor(() => expect(document.querySelector('.diff-view')?.textContent).toContain('new'))
    expect(screen.getByRole('button', { name: /Collapse dashboard\/src\/App\.tsx/i })).toBeTruthy()
  })

  it('keeps an expanded patch cached while another file opens', async () => {
    ;(window.api.diff.changes as any).mockResolvedValue({
      base: 'origin/main',
      files: [
        { path: 'src/A.ts', status: 'M', additions: 1, deletions: 1, binary: false },
        { path: 'src/B.ts', status: 'M', additions: 1, deletions: 1, binary: false }
      ]
    })
    ;(window.api.diff.fileDiff as any).mockImplementation((_repo: string, file: string) =>
      Promise.resolve(`@@ -1 +1 @@\n-old ${file}\n+new ${file}`)
    )
    render(<DiffPanel path="/repo" workspaceMode />)

    fireEvent.click(await screen.findByRole('button', { name: 'Expand repo/src/A.ts' }))
    await screen.findByRole('button', { name: 'Collapse repo/src/A.ts' })
    fireEvent.click(screen.getByRole('button', { name: 'Expand repo/src/B.ts' }))
    await screen.findByRole('button', { name: 'Collapse repo/src/B.ts' })
    await waitFor(() => expect(document.querySelectorAll('.diff-view')).toHaveLength(2))

    expect(window.api.diff.fileDiff).toHaveBeenCalledWith(
      '/repo',
      'src/A.ts',
      false,
      undefined,
      false,
      true
    )
    expect(
      (window.api.diff.fileDiff as any).mock.calls.filter(
        (call: unknown[]) => call[1] === 'src/A.ts'
      )
    ).toHaveLength(1)

    ;(window.api.diff.fileDiff as any).mockImplementation((_repo: string, file: string) =>
      Promise.resolve(`@@ -1 +1 @@\n-old ${file}\n+refreshed ${file}`)
    )
    fireEvent.click(screen.getByRole('button', { name: 'Diff view options' }))
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    await waitFor(() =>
      expect(document.querySelector('.review-expanded-diffs')?.textContent).toContain(
        'refreshed src/A.ts'
      )
    )
    expect(
      (window.api.diff.fileDiff as any).mock.calls.filter(
        (call: unknown[]) => call[1] === 'src/A.ts'
      )
    ).toHaveLength(2)
  })

  it('normalizes the revision when a checkpoint disappears or a ref locks the view', async () => {
    ;(window.api.diff.turnChanges as any).mockResolvedValue({ turnId: 'turn-1', files: [] })
    const { rerender } = render(
      <DiffPanel path="/repo" turnSource={{ key: 'session-1', turnId: 'turn-1' }} />
    )
    expect(await screen.findByRole('button', { name: /Last turn/i })).toBeTruthy()

    rerender(<DiffPanel path="/repo" />)
    expect(await screen.findByRole('button', { name: /Uncommitted/i })).toBeTruthy()

    rerender(<DiffPanel path="/repo" diffRef="feature/locked" />)
    expect(await screen.findByRole('button', { name: /vs main/i })).toBeTruthy()
  })

  it('refreshes the selected patch outside the workspace view', async () => {
    ;(window.api.diff.fileDiff as any)
      .mockResolvedValueOnce('@@ -1 +1 @@\n-old\n+first')
      .mockResolvedValue('@@ -1 +1 @@\n-old\n+refreshed')
    render(<DiffPanel path="/repo" />)
    await waitFor(() =>
      expect(document.querySelector('.diff-view')?.textContent).toContain('first')
    )

    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    await waitFor(() =>
      expect(document.querySelector('.diff-view')?.textContent).toContain('refreshed')
    )
    expect(window.api.diff.fileDiff).toHaveBeenCalledTimes(2)
  })

  it('shows its Codex toolbar, changed-file tree, and selected diff contents', async () => {
    ;(window.api.diff.changes as any).mockResolvedValue({
      base: 'origin/main',
      files: [
        { path: '/repo/src/App.tsx', status: 'M', additions: 1, deletions: 0, binary: false },
        { path: '/repo/test/App.test.tsx', status: '?', additions: 2, deletions: 0, binary: false }
      ]
    })
    const { rerender } = render(<DiffPanel path="/repo" workspaceMode toggleFilesRequest={0} />)
    expect(await screen.findByPlaceholderText('Filter files…')).toBeTruthy()
    const reviewPanels = document.querySelectorAll<HTMLElement>('[data-panel-group] > [data-panel]')
    expect(reviewPanels[0].dataset.panelId).toBe('review-files')
    expect(reviewPanels[1].dataset.panelId).toBe('review-diff')
    expect(reviewPanels[0].dataset.logicalOrder).toBe('2')
    expect(reviewPanels[1].dataset.logicalOrder).toBe('1')
    expect(document.querySelectorAll('.review-expanded-file')).toHaveLength(2)
    expect(document.querySelectorAll('.review-expanded-file .diff-view')).toHaveLength(0)
    expect(document.querySelector('.review-expanded-file')?.textContent).toContain(
      'repo/src/App.tsx+1−0'
    )
    const openFile = vi.fn(() => true)
    const unsetFileRouter = fileBus.setRouter(openFile)
    fireEvent.click(screen.getAllByRole('button', { name: 'Open file in a tab' })[0])
    expect(openFile).toHaveBeenCalledWith({ path: '/repo/src/App.tsx', cwd: '/repo' })
    unsetFileRouter()
    fireEvent.click(screen.getByRole('button', { name: 'Expand all diffs' }))
    await waitFor(() => expect(document.querySelectorAll('.review-expanded-file')).toHaveLength(2))
    await waitFor(() =>
      expect(document.querySelector('.review-expanded-file')?.textContent).toContain('new')
    )
    ;(window.api.diff.fileDiff as any).mockImplementation(() => new Promise(() => undefined))
    rerender(<DiffPanel path="/repo-next" workspaceMode toggleFilesRequest={0} />)
    await waitFor(() =>
      expect(document.querySelector('.review-expanded-file')?.textContent).not.toContain('new')
    )
    ;(window.api.diff.fileDiff as any).mockResolvedValue(
      'diff --git a/src/App.tsx b/src/App.tsx\n--- a/src/App.tsx\n+++ b/src/App.tsx\n@@ -1 +1 @@\n-old\n+new'
    )
    rerender(<DiffPanel path="/repo" workspaceMode toggleFilesRequest={0} />)
    await screen.findByTitle('/repo/test/App.test.tsx · untracked')
    expect(screen.getByRole('button', { name: 'Collapse all diffs' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Collapse all diffs' }))
    fireEvent.change(screen.getByPlaceholderText('Filter files…'), { target: { value: 'test' } })
    expect(screen.queryByTitle('/repo/src/App.tsx · M')).toBeNull()
    expect(screen.getByTitle('/repo/test/App.test.tsx · untracked')).toBeTruthy()
    fireEvent.change(screen.getByPlaceholderText('Filter files…'), { target: { value: '' } })
    const repoDirectory = screen.getByRole('button', { name: 'repo' })
    fireEvent.click(repoDirectory)
    expect(screen.queryByTitle('/repo/src/App.tsx · M')).toBeNull()
    fireEvent.click(repoDirectory)
    fireEvent.click(await screen.findByTitle('/repo/src/App.tsx · M'))
    expect(document.querySelectorAll('.review-expanded-file')).toHaveLength(2)
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Collapse repo/src/App.tsx' })).toBeTruthy()
    )
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith({ block: 'start' })
    fireEvent.click(screen.getByRole('button', { name: 'Expand all diffs' }))
    await waitFor(() => expect(document.querySelector('.diff-view')?.textContent).toContain('new'))
    fireEvent.click(screen.getByRole('button', { name: 'Switch to split diff' }))
    await waitFor(() => expect(document.querySelector('.diff-split-grid')).not.toBeNull())
    expect(document.querySelector('.diff-split-row')?.children).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: 'Switch to unified diff' }))
    expect(document.querySelector('.diff-code-grid')).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Diff view options' }))
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeTruthy()
    expect(screen.getByRole('button', { name: "Don't load full files" })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Disable rich preview' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Disable word diffs' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Enable token hover' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Hide line numbers' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Hide white space' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Copy git apply command' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Enable token hover' }))
    expect(localStorage.setItem).toHaveBeenCalledWith('harness:diffTokenHover', '1')
    expect(document.querySelector('.diff-code-grid')?.getAttribute('data-token-hover')).toBe('true')
    fireEvent.mouseEnter(document.querySelector('.diff-code-grid span')!)
    expect(screen.getByRole('tooltip').textContent).toContain('display')
    expect(screen.getByRole('tooltip').textContent).toContain('MDN')
    fireEvent.click(screen.getByRole('button', { name: 'Diff view options' }))
    fireEvent.click(screen.getByRole('button', { name: 'Copy git apply command' }))
    await waitFor(() =>
      expect(window.api.system.writeClipboard).toHaveBeenCalledWith(
        expect.stringContaining("cd '/repo' && git apply <<'WUPHFtree_PATCH'")
      )
    )
    fireEvent.click(screen.getByRole('button', { name: 'Diff view options' }))
    fireEvent.click(screen.getByRole('button', { name: 'Enable word wrap' }))
    expect(localStorage.setItem).toHaveBeenCalledWith('harness:diffWrap', '1')
    fireEvent.click(screen.getByRole('button', { name: 'Diff view options' }))
    fireEvent.mouseDown(document.body)
    expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Jump to file' }))
    expect(screen.getByRole('button', { name: '/repo/test/App.test.tsx' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '/repo/src/App.tsx' }))
    rerender(<DiffPanel path="/repo" workspaceMode toggleFilesRequest={1} />)
    expect(screen.queryByPlaceholderText('Filter files…')).toBeNull()
  })
})

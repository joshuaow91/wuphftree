import { useEffect, useMemo, useRef, useState } from 'react'
import { z } from 'zod'
import { openDocuments, readWorkspaceValue } from './useSessionPaneState'
import { FileTree, useFileTree } from '@pierre/trees/react'
import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels'
import { Icon } from '../components/Icon'
import { TabMarqueeLabel } from '../components/TabMarqueeLabel'
import { FileTypeIcon } from '../components/FileTypeIcon'
import { PIERRE_TREE_ICONS } from '../components/pierreTreeIcons'
import { ContextMenu, type ContextMenuItem } from '../components/ContextMenu'
import { PierreFile } from '../diff/PierreFile'
import { useTabSlideAnimation } from '../lib/useTabSlideAnimation'

interface OpenDocument {
  path: string
  line?: number
}

export interface FilesWorkspaceRoot {
  name: string
  path: string
}

interface WorkspaceFile {
  displayPath: string
  relativePath: string
  absolutePath: string
}

function EditorLogo({ app }: { app: string }) {
  const [src, setSrc] = useState<string | null>(null)
  useEffect(() => {
    let active = true
    void window.api.system.appIcon(app).then((value) => active && setSrc(value))
    return () => {
      active = false
    }
  }, [app])
  const short =
    app === 'Visual Studio Code'
      ? '⌁'
      : app === 'Cursor'
        ? '◭'
        : app === 'Terminal'
          ? '›_'
          : app === 'Ghostty'
            ? '◡'
            : app === 'Xcode'
              ? '⌁'
              : app === 'IntelliJ IDEA'
                ? 'IJ'
                : app === 'PyCharm'
                  ? 'PC'
                  : 'A'
  return src ? (
    <img className="editor-app-logo-img" src={src} alt="" />
  ) : (
    <span className={`editor-app-logo app-${app.toLowerCase().replaceAll(' ', '-')}`} aria-hidden>
      {short}
    </span>
  )
}

function WorkspaceFileTree({
  files,
  selected,
  onSelect
}: {
  files: WorkspaceFile[]
  selected: string
  onSelect: (path: string) => void
}) {
  const filesRef = useRef(files)
  const onSelectRef = useRef(onSelect)
  filesRef.current = files
  onSelectRef.current = onSelect
  const { model } = useFileTree({
    paths: files.map((file) => file.displayPath),
    initialExpansion: 'closed',
    flattenEmptyDirectories: false,
    icons: PIERRE_TREE_ICONS,
    initialSelectedPaths: selected ? [selected] : [],
    onSelectionChange: (paths) => {
      const file = filesRef.current.find((entry) => entry.displayPath === paths.at(-1))
      if (file) onSelectRef.current(file.absolutePath)
    }
  })

  useEffect(() => model.resetPaths(files.map((file) => file.displayPath)), [files, model])
  useEffect(() => {
    const current = model.getSelectedPaths()
    if (selected && (current.length !== 1 || current[0] !== selected)) {
      current.forEach((item) => model.getItem(item)?.deselect())
      model.getItem(selected)?.select()
    }
  }, [model, selected])

  return (
    <div className="files-pierre-tree">
      <FileTree model={model} />
    </div>
  )
}

export function FilesWorkspace({
  cwd,
  roots,
  selectedPath,
  selectedLine,
  toggleTreeRequest = 0,
  persistenceKey
}: {
  cwd: string
  roots?: FilesWorkspaceRoot[]
  selectedPath?: string
  selectedLine?: number
  toggleTreeRequest?: number
  persistenceKey?: string
}) {
  const storageKey = persistenceKey ?? `harness:files:v1:${cwd}`
  const [saved] = useState(() =>
    readWorkspaceValue(
      storageKey,
      z.object({
        documents: openDocuments,
        path: z.string(),
        selectedRequest: z.string().optional()
      })
    )
  )
  const [files, setFiles] = useState<WorkspaceFile[]>([])
  const [query, setQuery] = useState('')
  const [documents, setDocuments] = useState<OpenDocument[]>(
    () => saved?.documents ?? (selectedPath ? [{ path: selectedPath, line: selectedLine }] : [])
  )
  const [draggedDocumentPath, setDraggedDocumentPath] = useState<string | null>(null)
  const [path, setPath] = useState(saved?.path ?? selectedPath ?? '')
  const lastSelectedRequest = useRef(saved?.selectedRequest ?? '')
  const [content, setContent] = useState('')
  const [imageSrc, setImageSrc] = useState<string | null>(null)
  const [treeVisible, setTreeVisible] = useState(true)
  const [openMenu, setOpenMenu] = useState<{ x: number; y: number; upY: number } | null>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const readRequest = useRef(0)
  const lastTreeToggle = useRef(toggleTreeRequest)
  const dragHoverDocumentPath = useRef<string | null>(null)
  const tabSlide = useTabSlideAnimation(documents.map((document) => document.path))
  const workspaceRoots = useMemo(
    () =>
      roots?.length ? roots : [{ name: cwd.split('/').filter(Boolean).pop() ?? cwd, path: cwd }],
    [cwd, roots]
  )
  const showRootNames = workspaceRoots.length > 1

  useEffect(() => {
    try {
      localStorage.setItem(
        storageKey,
        JSON.stringify({
          documents,
          path,
          selectedRequest: JSON.stringify([selectedPath, selectedLine])
        })
      )
    } catch (error) {
      console.warn('Could not save open workspace files', error)
    }
  }, [storageKey, documents, path, selectedPath, selectedLine])

  useEffect(() => {
    if (toggleTreeRequest === lastTreeToggle.current) return
    lastTreeToggle.current = toggleTreeRequest
    setTreeVisible((visible) => !visible)
  }, [toggleTreeRequest])

  useEffect(() => {
    let active = true
    void Promise.all(
      workspaceRoots.map(async (root) => {
        const paths = await window.api.system.listFiles(root.path).catch((error) => {
          console.warn(`Could not list files for ${root.path}`, error)
          return []
        })
        return paths.map<WorkspaceFile>((file) => ({
          displayPath: showRootNames ? `${root.name}/${file}` : file,
          relativePath: file,
          absolutePath: `${root.path.replace(/\/$/, '')}/${file}`
        }))
      })
    ).then((groups) => active && setFiles(groups.flat()))
    return () => {
      active = false
    }
  }, [showRootNames, workspaceRoots])
  useEffect(() => {
    if (!selectedPath) return
    const request = JSON.stringify([selectedPath, selectedLine])
    if (lastSelectedRequest.current === request) return
    const normalized = selectedPath.replace(/^\.\//, '')
    const resolvedPath = selectedPath.startsWith('/')
      ? selectedPath
      : (files.find(
          (file) =>
            file.displayPath === normalized ||
            file.relativePath === normalized ||
            file.displayPath.endsWith(`/${normalized}`)
        )?.absolutePath ??
        (workspaceRoots.length === 1
          ? `${workspaceRoots[0].path.replace(/\/$/, '')}/${normalized}`
          : selectedPath))
    if (resolvedPath.startsWith('/')) lastSelectedRequest.current = request
    setPath(resolvedPath)
    setDocuments((current) => {
      const next = current.filter(
        (document) => document.path !== resolvedPath && document.path !== selectedPath
      )
      return [...next, { path: resolvedPath, line: selectedLine }]
    })
  }, [files, selectedLine, selectedPath, workspaceRoots])
  useEffect(() => {
    const request = ++readRequest.current
    if (!path) {
      setContent('')
      setImageSrc(null)
      return
    }
    const root = workspaceRoots.find(
      (candidate) => path === candidate.path || path.startsWith(`${candidate.path}/`)
    )
    const absolute = path.startsWith('/') ? path : `${cwd}/${path}`
    setContent('')
    setImageSrc(null)
    if (/\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i.test(path)) {
      void window.api.system
        .readFileDataUrl(absolute)
        .then((value) => request === readRequest.current && setImageSrc(value))
      return
    }
    void window.api.system
      .readTextFile(root?.path ?? cwd, absolute)
      .then((value) => request === readRequest.current && setContent(value ?? ''))
  }, [cwd, path, workspaceRoots])
  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return needle ? files.filter((file) => file.displayPath.toLowerCase().includes(needle)) : files
  }, [files, query])
  const relative = (() => {
    const root = workspaceRoots.find(
      (candidate) => path === candidate.path || path.startsWith(`${candidate.path}/`)
    )
    if (!root) return path.startsWith(cwd + '/') ? path.slice(cwd.length + 1) : path
    const child = path === root.path ? '' : path.slice(root.path.length + 1)
    return showRootNames ? [root.name, child].filter(Boolean).join('/') : child
  })()
  const openDocument = (nextPath: string, line?: number): void => {
    setPath(nextPath)
    setDocuments((current) => {
      const existing = current.find((document) => document.path === nextPath)
      if (existing)
        return current.map((document) =>
          document.path === nextPath ? { ...document, line } : document
        )
      return [...current, { path: nextPath, line }]
    })
  }
  const closeDocument = (documentPath: string): void => {
    setDocuments((current) => {
      const index = current.findIndex((document) => document.path === documentPath)
      const next = current.filter((document) => document.path !== documentPath)
      if (path === documentPath) setPath(next[Math.max(0, index - 1)]?.path ?? '')
      return next
    })
  }
  const moveDocument = (targetPath: string): void => {
    if (!draggedDocumentPath || draggedDocumentPath === targetPath) {
      dragHoverDocumentPath.current = null
      return
    }
    if (dragHoverDocumentPath.current === targetPath) return
    dragHoverDocumentPath.current = targetPath
    tabSlide.capture()
    setDocuments((current) => {
      const from = current.findIndex((document) => document.path === draggedDocumentPath)
      const to = current.findIndex((document) => document.path === targetPath)
      if (from < 0 || to < 0) return current
      const next = [...current]
      const [moved] = next.splice(from, 1)
      next.splice(to, 0, moved)
      return next
    })
  }
  const breadcrumbs = relative.split('/').filter(Boolean)
  const activeLine = documents.find((document) => document.path === path)?.line

  return (
    <>
      <PanelGroup direction="horizontal" className="files-workspace" autoSaveId="files-workspace-h">
        <Panel id="files-editor" order={1} defaultSize={72} minSize={30}>
          <section className="files-workspace-editor">
            <div className="files-workspace-tabs">
              {documents.map((document) => (
                <div
                  key={document.path}
                  ref={(node) => tabSlide.register(document.path, node)}
                  className={`workspace-file-tab${path === document.path ? ' on' : ''}`}
                  title={document.path}
                  draggable
                  onDragStart={(event) => {
                    dragHoverDocumentPath.current = null
                    setDraggedDocumentPath(document.path)
                    event.dataTransfer.effectAllowed = 'move'
                  }}
                  onDragOver={(event) => {
                    event.preventDefault()
                    moveDocument(document.path)
                  }}
                  onDragEnd={() => {
                    dragHoverDocumentPath.current = null
                    setDraggedDocumentPath(null)
                  }}
                  onDrop={(event) => {
                    event.preventDefault()
                    dragHoverDocumentPath.current = null
                    setDraggedDocumentPath(null)
                  }}
                >
                  <button className="workspace-tab-main" onClick={() => setPath(document.path)}>
                    <FileTypeIcon path={document.path} size={14} />
                    <TabMarqueeLabel>
                      {document.path.split('/').pop() ?? document.path}
                    </TabMarqueeLabel>
                  </button>
                  <button
                    className="workspace-tab-close"
                    aria-label={`Close ${document.path.split('/').pop()}`}
                    onClick={(event) => {
                      event.stopPropagation()
                      closeDocument(document.path)
                    }}
                  >
                    <Icon name="close" size={12} />
                  </button>
                </div>
              ))}
              <button
                className="add"
                title="Find a file"
                onClick={() => {
                  setTreeVisible(true)
                  requestAnimationFrame(() => searchRef.current?.focus())
                }}
              >
                <Icon name="plus" size={14} />
              </button>
            </div>
            <header>
              <nav className="files-workspace-breadcrumbs">
                {breadcrumbs.length ? (
                  breadcrumbs.map((part, index) => (
                    <span key={`${part}:${index}`}>
                      {index > 0 && <Icon name="chevronRight" size={11} />}
                      {part}
                    </span>
                  ))
                ) : (
                  <span>Select a file</span>
                )}
              </nav>
              {path && (
                <div>
                  <button
                    title="Reveal in Finder"
                    onClick={() =>
                      void window.api.system.revealPath(
                        path.startsWith('/') ? path : `${cwd}/${path}`
                      )
                    }
                  >
                    <Icon name="folder" size={14} />
                  </button>
                  <span className="files-open-split">
                    <button
                      className="files-open-primary"
                      title="Open in VS Code"
                      onClick={() => {
                        setOpenMenu(null)
                        const absolute = path.startsWith('/') ? path : `${cwd}/${path}`
                        void window.api.system.openPathWith(absolute, 'Visual Studio Code')
                      }}
                    >
                      <EditorLogo app="Visual Studio Code" />
                      <span>Open</span>
                    </button>
                    <button
                      className="files-open-options"
                      title="Open options"
                      aria-label="Open options"
                      onMouseDown={(event) => event.stopPropagation()}
                      onClick={(event) => {
                        const rect = event.currentTarget.parentElement!.getBoundingClientRect()
                        setOpenMenu((current) =>
                          current ? null : { x: rect.right, y: rect.bottom + 5, upY: rect.top - 5 }
                        )
                      }}
                    >
                      <Icon name="chevronDown" size={12} />
                    </button>
                  </span>
                </div>
              )}
            </header>
            {path && imageSrc ? (
              <div className="files-workspace-image">
                <img src={imageSrc} alt={relative || path} />
              </div>
            ) : path ? (
              <PierreFile path={relative || path} content={content} selectedLine={activeLine} />
            ) : (
              <button className="files-workspace-empty" onClick={() => setTreeVisible(true)}>
                <Icon name="folder" size={24} />
                <span>Choose a file to open</span>
              </button>
            )}
          </section>
        </Panel>
        {treeVisible && <PanelResizeHandle className="resize-handle" />}
        {treeVisible && (
          <Panel id="files-tree" order={2} defaultSize={28} minSize={16}>
            <aside className="files-workspace-tree">
              <div className="files-workspace-search">
                <Icon name="search" size={14} />
                <input
                  ref={searchRef}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Filter files…"
                />
              </div>
              <WorkspaceFileTree
                key="java-icons"
                files={visible}
                selected={relative}
                onSelect={openDocument}
              />
            </aside>
          </Panel>
        )}
      </PanelGroup>
      {openMenu && path && (
        <ContextMenu
          className="files-open-menu"
          x={openMenu.x}
          y={openMenu.y}
          upY={openMenu.upY}
          items={
            [
              ...[
                ['VS Code', 'Visual Studio Code'],
                ['Cursor', 'Cursor'],
                ['Default app', 'Default app'],
                ['Terminal', 'Terminal'],
                ['Ghostty', 'Ghostty'],
                ['Xcode', 'Xcode'],
                ['IntelliJ IDEA', 'IntelliJ IDEA'],
                ['PyCharm', 'PyCharm']
              ].map(([label, app]) => ({
                label,
                icon: <EditorLogo app={app} />,
                onClick: () => {
                  const absolute = path.startsWith('/') ? path : `${cwd}/${path}`
                  if (app === 'Default app') {
                    void window.api.system.openPathDefault(absolute)
                  } else void window.api.system.openPathWith(absolute, app)
                }
              })),
              {
                label: 'Open in folder',
                icon: 'folder',
                separatorBefore: true,
                onClick: () =>
                  void window.api.system.revealPath(path.startsWith('/') ? path : `${cwd}/${path}`)
              },
              {
                label: 'Open in GitHub',
                icon: 'external',
                onClick: () =>
                  void window.api.system.openFileOnGitHub(
                    path.startsWith('/') ? path : `${cwd}/${path}`
                  )
              },
              {
                label: 'Save as…',
                icon: 'copy',
                onClick: () =>
                  void window.api.system.saveFileAs(path.startsWith('/') ? path : `${cwd}/${path}`)
              }
            ] satisfies ContextMenuItem[]
          }
          onClose={() => setOpenMenu(null)}
        />
      )}
    </>
  )
}

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { IconButton } from '../components/Button'
import { Icon } from '../components/Icon'
import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels'
import { useAsync } from '../lib/useAsync'
import { DiffView } from './DiffView'
import { ContextMenu } from '../components/ContextMenu'
import type { DiffTurnSource } from '../lib/diffBus'
import { FileTypeIcon } from '../components/FileTypeIcon'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { fileBus } from '../lib/fileBus'
import { DiffFileTree } from './DiffFileTree'

function DiffLayoutIcon({ split }: { split: boolean }) {
  return (
    <span className={`diff-layout-icon${split ? ' is-split' : ' is-unified'}`} aria-hidden>
      <span className="diff-layout-old" />
      <span className="diff-layout-new" />
    </span>
  )
}

function ExpandedFileDiff({
  file,
  previewPath,
  label,
  additions,
  deletions,
  text,
  loading,
  split,
  wrap,
  wordDiff,
  lineNumbers,
  richPreview,
  tokenHover,
  expanded,
  onToggle,
  onOpen
}: {
  file: string
  previewPath: string
  label: string
  additions: number
  deletions: number
  text?: string
  loading: boolean
  split: boolean
  wrap: boolean
  wordDiff: boolean
  lineNumbers: boolean
  richPreview: boolean
  tokenHover: boolean
  expanded: boolean
  onToggle: () => void
  onOpen: () => void
}) {
  const nameIndex = label.lastIndexOf('/') + 1
  return (
    <section
      className={`review-expanded-file${expanded ? ' is-expanded' : ''}`}
      data-review-file={file}
    >
      <header>
        <button
          type="button"
          className="review-file-toggle"
          aria-expanded={expanded}
          aria-label={`${expanded ? 'Collapse' : 'Expand'} ${label}`}
          onClick={onToggle}
        >
          <FileTypeIcon path={file} size={14} />
          <span className="review-file-path">
            <span className="review-file-prefix">{label.slice(0, nameIndex)}</span>
            <span className="review-file-name">{label.slice(nameIndex)}</span>
          </span>
          <span className="review-file-add">+{additions}</span>
          <span className="review-file-del">−{deletions}</span>
          {expanded ? (
            <ChevronDown className="review-file-chevron" size={13} aria-hidden />
          ) : (
            <ChevronRight className="review-file-chevron" size={13} aria-hidden />
          )}
        </button>
        <button
          type="button"
          className="review-file-open"
          title="Open file in a tab"
          onClick={onOpen}
        >
          <Icon name="external" size={13} />
        </button>
      </header>
      {expanded && (
        <DiffView
          text={text ?? ''}
          loading={loading}
          split={split}
          wrap={wrap}
          wordDiff={wordDiff}
          lineNumbers={lineNumbers}
          richPreview={richPreview}
          tokenHover={tokenHover}
          filePath={previewPath}
        />
      )}
    </section>
  )
}

// Changes (file list + colored diff) for one repo/worktree path. Reused by the
// Changes tab and the per-session diff modal. When `turnSource` is set it renders
// a chat turn's frozen git-checkpoint diff instead of live working-tree git.
export function DiffPanel({
  path,
  headerLeft,
  initialBranchMode = false,
  initialFile,
  turnSource,
  diffRef,
  workspaceMode = false,
  toggleFilesRequest = 0
}: {
  path: string
  headerLeft?: ReactNode
  initialBranchMode?: boolean
  /** Pre-select a file when the panel opens (absolute path; suffix-matched). */
  initialFile?: string
  /** Render a per-turn checkpoint diff (session key + turnId) instead of live git. */
  turnSource?: DiffTurnSource
  /** Diff a branch that isn't checked out (base...<diffRef>). When set, the
   *  Uncommitted view is unavailable — there's no working tree for that ref. */
  diffRef?: string
  workspaceMode?: boolean
  toggleFilesRequest?: number
}) {
  // A turnSource with no turnId carries only the session identity (used to route a
  // chat "View diff" into this pane); it has no checkpoint to fetch, so render the
  // live working-tree diff for `path` rather than a frozen turn checkpoint.
  const latestCheckpoint = turnSource?.turnId ? turnSource : undefined
  // A non-checked-out branch has no working copy, so only the committed (vs base)
  // view makes sense — force it and lock the toggle.
  const refLocked = diffRef != null
  const [branchMode, setBranchMode] = useState(initialBranchMode || refLocked)
  const [sourceMode, setSourceMode] = useState<'turn' | 'working' | 'branch'>(() =>
    latestCheckpoint ? 'turn' : initialBranchMode || refLocked ? 'branch' : 'working'
  )
  const cp = sourceMode === 'turn' ? latestCheckpoint : undefined
  const [file, setFile] = useState<string | null>(null)
  // Diff view options (persisted): split vs unified, soft-wrap, hide-whitespace.
  const [split, setSplit] = useState(() => localStorage.getItem('harness:diffSplit') === '1')
  const [wrap, setWrap] = useState(() => localStorage.getItem('harness:diffWrap') === '1')
  const [wordDiff, setWordDiff] = useState(() => localStorage.getItem('harness:diffWord') !== '0')
  const [lineNumbers, setLineNumbers] = useState(
    () => localStorage.getItem('harness:diffLineNumbers') !== '0'
  )
  const [loadFullFiles, setLoadFullFiles] = useState(
    () => localStorage.getItem('harness:diffFullFiles') !== '0'
  )
  const [richPreview, setRichPreview] = useState(
    () => localStorage.getItem('harness:diffRichPreview') !== '0'
  )
  const [tokenHover, setTokenHover] = useState(
    () => localStorage.getItem('harness:diffTokenHover') === '1'
  )
  const [ignoreWs, setIgnoreWs] = useState(() => localStorage.getItem('harness:diffWs') === '1')
  const [optsOpen, setOptsOpen] = useState(false)
  const [sourceOpen, setSourceOpen] = useState(false)
  const [filesVisible, setFilesVisible] = useState(true)
  const [fileQuery, setFileQuery] = useState('')
  const [allDiffsExpanded, setAllDiffsExpanded] = useState(false)
  const [expandedFiles, setExpandedFiles] = useState<Set<string>>(() => new Set())
  const [expandedDiffs, setExpandedDiffs] = useState<
    Record<string, { source: string; text: string }>
  >({})
  const [jumpOpen, setJumpOpen] = useState(false)
  const [refreshGeneration, setRefreshGeneration] = useState(0)
  const optsRef = useRef<HTMLSpanElement>(null)
  const sourceRef = useRef<HTMLSpanElement>(null)
  const jumpRef = useRef<HTMLSpanElement>(null)
  const pendingScrollFile = useRef<string | null>(null)
  const lastFilesToggle = useRef(toggleFilesRequest)

  useEffect(() => {
    if (toggleFilesRequest === lastFilesToggle.current) return
    lastFilesToggle.current = toggleFilesRequest
    setFilesVisible((visible) => !visible)
  }, [toggleFilesRequest])
  const setOpt = (key: string, v: boolean, set: (b: boolean) => void): void => {
    set(v)
    localStorage.setItem(key, v ? '1' : '0')
  }
  useEffect(() => {
    if (refLocked) {
      setBranchMode(true)
      setSourceMode('branch')
    } else if (!latestCheckpoint && sourceMode === 'turn') {
      const next = initialBranchMode ? 'branch' : 'working'
      setBranchMode(next === 'branch')
      setSourceMode(next)
    }
  }, [initialBranchMode, latestCheckpoint, refLocked, sourceMode])
  useEffect(() => {
    if (latestCheckpoint) setSourceMode('turn')
  }, [latestCheckpoint?.key, latestCheckpoint?.turnId])

  const chooseSource = (source: 'turn' | 'working' | 'branch'): void => {
    setSourceMode(source)
    if (source !== 'turn') setBranchMode(source === 'branch')
    setSourceOpen(false)
  }

  const changes = useAsync(
    () =>
      cp
        ? window.api.diff
            .turnChanges(cp.key, cp.turnId)
            .then((s) => ({ base: null, files: s.files, missing: s.missing }))
        : window.api.diff.changes(path, branchMode, diffRef),
    [cp?.key, cp?.turnId, path, branchMode, diffRef]
  )
  const files = useMemo(
    () =>
      (changes.data?.files ?? []).filter(
        (item) => !cp || !('repo' in item) || (item as { repo: string }).repo === path
      ),
    [changes.data?.files, cp, path]
  )
  const visibleFiles = useMemo(() => {
    const needle = fileQuery.trim().toLowerCase()
    const selected = needle
      ? files.filter((item) => item.path.toLowerCase().includes(needle))
      : files
    return selected
  }, [fileQuery, files])
  const patchSource = `${cp?.key ?? 'live'}:${cp?.turnId ?? ''}:${path}:${branchMode}:${diffRef ?? ''}:${ignoreWs}:${loadFullFiles}:${refreshGeneration}`
  const refreshDiffs = (): void => {
    changes.reload()
    setRefreshGeneration((generation) => generation + 1)
  }
  useEffect(() => {
    const filesToLoad = visibleFiles.filter(
      (item) => expandedFiles.has(item.path) && expandedDiffs[item.path]?.source !== patchSource
    )
    setAllDiffsExpanded(
      visibleFiles.length > 0 && visibleFiles.every((item) => expandedFiles.has(item.path))
    )
    let cancelled = false
    let cursor = 0
    const loadNext = async (): Promise<void> => {
      while (!cancelled && cursor < filesToLoad.length) {
        const item = filesToLoad[cursor++]
        const text = cp
          ? await window.api.diff.turnFileDiff(cp.key, cp.turnId, item.path, loadFullFiles)
          : await window.api.diff.fileDiff(
              path,
              item.path,
              branchMode,
              diffRef,
              ignoreWs,
              loadFullFiles
            )
        if (!cancelled)
          setExpandedDiffs((current) => ({
            ...current,
            [item.path]: { source: patchSource, text }
          }))
      }
    }
    // Keep git and renderer work bounded on large reviews while still filling every
    // section. Closing/collapsing the view cancels delivery of outstanding results.
    void Promise.all(Array.from({ length: Math.min(4, filesToLoad.length) }, () => loadNext()))
    return () => {
      cancelled = true
    }
  }, [expandedFiles, patchSource, visibleFiles])

  const toggleAllDiffs = (): void => {
    if (allDiffsExpanded) setExpandedFiles(new Set())
    else setExpandedFiles(new Set(visibleFiles.map((item) => item.path)))
  }

  const toggleFileDiff = (filePath: string): void => {
    setExpandedFiles((current) => {
      const next = new Set(current)
      if (next.has(filePath)) next.delete(filePath)
      else next.add(filePath)
      return next
    })
  }
  const selectFile = (filePath: string): void => {
    setFile(filePath)
    if (!workspaceMode) return
    pendingScrollFile.current = filePath
    setExpandedFiles((current) =>
      current.has(filePath) ? current : new Set(current).add(filePath)
    )
  }
  useEffect(() => {
    const target = pendingScrollFile.current
    if (!target || !expandedFiles.has(target)) return
    const section = Array.from(document.querySelectorAll<HTMLElement>('[data-review-file]')).find(
      (item) => item.dataset.reviewFile === target
    )
    if (!section) return
    pendingScrollFile.current = null
    section.scrollIntoView({ block: 'start' })
  }, [expandedFiles])
  const totals = useMemo(
    () =>
      files.reduce(
        (sum, item) => ({
          additions: sum.additions + item.additions,
          deletions: sum.deletions + item.deletions
        }),
        { additions: 0, deletions: 0 }
      ),
    [files]
  )
  const checkpointGone = cp != null && (changes.data as { missing?: boolean } | null)?.missing
  const repoName = path.split('/').filter(Boolean).pop() ?? path
  const fileLabel = (filePath: string): string => {
    if (filePath === path) return repoName
    if (filePath.startsWith(`${path}/`)) return `${repoName}/${filePath.slice(path.length + 1)}`
    return filePath.startsWith('/') ? filePath : `${repoName}/${filePath}`
  }
  const openFile = (filePath: string): void => {
    fileBus.open({
      path: filePath.startsWith('/') ? filePath : `${path}/${filePath}`,
      cwd: path
    })
  }

  useEffect(() => {
    setFile((prev) => {
      if (files.some((f) => f.path === prev)) return prev
      // A requested file (absolute) matches the entry it equals or ends with.
      const wanted = initialFile
        ? files.find((f) => initialFile === f.path || initialFile.endsWith(`/${f.path}`))
        : undefined
      return wanted?.path ?? files[0]?.path ?? null
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [changes.data, initialFile])

  const diff = useAsync(
    () =>
      workspaceMode || !file
        ? Promise.resolve('')
        : cp
          ? window.api.diff.turnFileDiff(cp.key, cp.turnId, file, loadFullFiles)
          : window.api.diff.fileDiff(path, file, branchMode, diffRef, ignoreWs, loadFullFiles),
    [
      workspaceMode,
      cp?.key,
      cp?.turnId,
      path,
      file,
      branchMode,
      diffRef,
      ignoreWs,
      loadFullFiles,
      refreshGeneration
    ]
  )
  return (
    <>
      <div className="gh-header">
        {headerLeft}
        <span ref={sourceRef} className="diff-source-picker">
          <button onClick={() => setSourceOpen((open) => !open)}>
            {sourceMode === 'turn'
              ? 'Last turn'
              : sourceMode === 'working'
                ? 'Uncommitted'
                : `vs ${changes.data?.base?.replace('origin/', '') ?? 'main'}`}
            <ChevronDown className="diff-source-chevron" size={14} aria-hidden />
          </button>
        </span>
        {!workspaceMode && (
          <span className="gh-count">
            {files.length} {files.length === 1 ? 'file' : 'files'}
          </span>
        )}
        <span className="diff-total-add">+{totals.additions}</span>
        <span className="diff-total-del">−{totals.deletions}</span>
        <span ref={optsRef} className="diff-toolbar-spacer">
          <IconButton
            icon="more"
            size="sm"
            variant="ghost"
            title="Diff view options"
            onClick={() => setOptsOpen((v) => !v)}
          />
        </span>
        {workspaceMode && (
          <IconButton
            icon={allDiffsExpanded ? 'collapseAll' : 'expandAll'}
            size="sm"
            variant="ghost"
            active={allDiffsExpanded}
            title={allDiffsExpanded ? 'Collapse all diffs' : 'Expand all diffs'}
            onClick={toggleAllDiffs}
          />
        )}
        {workspaceMode && (
          <span ref={jumpRef}>
            <IconButton
              icon="fileSearch"
              size="sm"
              variant="ghost"
              title="Jump to file"
              onClick={() => setJumpOpen((open) => !open)}
            />
          </span>
        )}
        <button
          type="button"
          className="diff-layout-button"
          title={split ? 'Switch to unified diff' : 'Switch to split diff'}
          aria-label={split ? 'Switch to unified diff' : 'Switch to split diff'}
          onClick={() => setOpt('harness:diffSplit', !split, setSplit)}
        >
          <DiffLayoutIcon split={split} />
        </button>
        {workspaceMode && (
          <IconButton
            icon="folderTree"
            size="sm"
            variant="ghost"
            active={filesVisible}
            title={filesVisible ? 'Hide files' : 'Show files'}
            onClick={() => setFilesVisible((visible) => !visible)}
          />
        )}
        {!workspaceMode && (
          <IconButton
            icon="refresh"
            size="sm"
            variant="ghost"
            title="Refresh"
            onClick={refreshDiffs}
          />
        )}
      </div>

      <PanelGroup
        direction="horizontal"
        className={`gh-split${workspaceMode ? ' workspace-review-split' : ''}`}
        autoSaveId={workspaceMode ? 'diff-h-workspace' : 'diff-h'}
      >
        {filesVisible && (
          <Panel
            id={workspaceMode ? 'review-files' : 'diff-files'}
            order={workspaceMode ? 2 : 1}
            data-logical-order={workspaceMode ? 2 : 1}
            defaultSize={30}
            minSize={16}
          >
            <div className="diff-files">
              <label className="diff-files-search">
                <span className="diff-files-search-icon">
                  <Icon name="search" size={14} />
                </span>
                <input
                  value={fileQuery}
                  onChange={(event) => setFileQuery(event.target.value)}
                  placeholder="Filter files…"
                />
              </label>
              {changes.loading ? (
                <div className="gh-state">Loading…</div>
              ) : checkpointGone ? (
                <div className="gh-state">
                  This turn&rsquo;s checkpoint is no longer available. Newer turns are saved and
                  will show here.
                </div>
              ) : files.length === 0 ? (
                <div className="gh-state">No changes.</div>
              ) : (
                <DiffFileTree
                  key="compact-paths-java-icons"
                  files={visibleFiles}
                  selected={file}
                  onSelect={selectFile}
                />
              )}
            </div>
          </Panel>
        )}
        {filesVisible && <PanelResizeHandle className="resize-handle" />}
        <Panel
          id={workspaceMode ? 'review-diff' : 'diff-content'}
          order={workspaceMode ? 1 : 2}
          data-logical-order={workspaceMode ? 1 : 2}
          defaultSize={70}
          minSize={30}
        >
          {workspaceMode ? (
            <div className="review-expanded-diffs">
              {visibleFiles.map((item) => (
                <ExpandedFileDiff
                  key={item.path}
                  file={item.path}
                  previewPath={item.path.startsWith('/') ? item.path : `${path}/${item.path}`}
                  label={fileLabel(item.path)}
                  additions={item.additions}
                  deletions={item.deletions}
                  text={
                    expandedDiffs[item.path]?.source === patchSource
                      ? expandedDiffs[item.path].text
                      : undefined
                  }
                  loading={
                    expandedFiles.has(item.path) && expandedDiffs[item.path]?.source !== patchSource
                  }
                  split={split}
                  wrap={wrap}
                  wordDiff={wordDiff}
                  lineNumbers={lineNumbers}
                  richPreview={richPreview}
                  tokenHover={tokenHover}
                  expanded={expandedFiles.has(item.path)}
                  onToggle={() => toggleFileDiff(item.path)}
                  onOpen={() => openFile(item.path)}
                />
              ))}
            </div>
          ) : (
            <DiffView
              text={diff.data ?? ''}
              loading={diff.loading}
              split={split}
              wrap={wrap}
              wordDiff={wordDiff}
              lineNumbers={lineNumbers}
              richPreview={richPreview}
              tokenHover={tokenHover}
              filePath={file ? (file.startsWith('/') ? file : `${path}/${file}`) : undefined}
            />
          )}
        </Panel>
      </PanelGroup>

      {optsOpen && optsRef.current && (
        <ContextMenu
          x={optsRef.current.getBoundingClientRect().right}
          y={optsRef.current.getBoundingClientRect().bottom}
          onClose={() => setOptsOpen(false)}
          items={[
            {
              label: 'Refresh',
              icon: 'refresh',
              onClick: refreshDiffs
            },
            {
              label: wrap ? 'Disable word wrap' : 'Enable word wrap',
              icon: 'rows',
              selected: wrap,
              onClick: () => setOpt('harness:diffWrap', !wrap, setWrap)
            },
            {
              label: loadFullFiles ? "Don't load full files" : 'Load full files',
              icon: 'fileCode',
              separatorBefore: true,
              selected: loadFullFiles,
              onClick: () => setOpt('harness:diffFullFiles', !loadFullFiles, setLoadFullFiles)
            },
            {
              label: richPreview ? 'Disable rich preview' : 'Enable rich preview',
              icon: 'code',
              selected: richPreview,
              onClick: () => setOpt('harness:diffRichPreview', !richPreview, setRichPreview)
            },
            {
              label: wordDiff ? 'Disable word diffs' : 'Enable word diffs',
              icon: 'summary',
              selected: wordDiff,
              onClick: () => setOpt('harness:diffWord', !wordDiff, setWordDiff)
            },
            {
              label: tokenHover ? 'Disable token hover' : 'Enable token hover',
              icon: 'code',
              selected: tokenHover,
              onClick: () => setOpt('harness:diffTokenHover', !tokenHover, setTokenHover)
            },
            {
              label: lineNumbers ? 'Hide line numbers' : 'Show line numbers',
              icon: 'rows',
              selected: lineNumbers,
              onClick: () => setOpt('harness:diffLineNumbers', !lineNumbers, setLineNumbers)
            },
            {
              label: ignoreWs ? 'Show white space' : 'Hide white space',
              icon: 'contrast',
              selected: ignoreWs,
              onClick: () => setOpt('harness:diffWs', !ignoreWs, setIgnoreWs)
            },
            {
              label: 'Copy git apply command',
              icon: 'copy',
              separatorBefore: true,
              disabled: files.length === 0,
              onClick: async () => {
                const patches = await Promise.all(
                  files.map((item) =>
                    cp
                      ? window.api.diff.turnFileDiff(cp.key, cp.turnId, item.path, loadFullFiles)
                      : window.api.diff.fileDiff(
                          path,
                          item.path,
                          branchMode,
                          diffRef,
                          ignoreWs,
                          loadFullFiles
                        )
                  )
                )
                const patch = patches.filter(Boolean).join('\n')
                if (!patch) return
                let marker = 'WUPHFtree_PATCH'
                while (patch.split('\n').includes(marker)) marker += '_END'
                const cwd = `'${path.replace(/'/g, `'"'"'`)}'`
                await window.api.system.writeClipboard(
                  `cd ${cwd} && git apply <<'${marker}'\n${patch.replace(/\n*$/, '\n')}${marker}`
                )
              }
            }
          ]}
        />
      )}
      {jumpOpen && jumpRef.current && (
        <ContextMenu
          x={jumpRef.current.getBoundingClientRect().right}
          y={jumpRef.current.getBoundingClientRect().bottom}
          onClose={() => setJumpOpen(false)}
          items={visibleFiles.map((item) => ({
            label: item.path,
            selected: item.path === file,
            onClick: () => {
              setAllDiffsExpanded(false)
              setFile(item.path)
            }
          }))}
        />
      )}
      {sourceOpen && sourceRef.current && (
        <ContextMenu
          x={sourceRef.current.getBoundingClientRect().left}
          y={sourceRef.current.getBoundingClientRect().bottom}
          onClose={() => setSourceOpen(false)}
          items={[
            ...(latestCheckpoint
              ? [
                  {
                    label: 'Last turn',
                    selected: sourceMode === 'turn',
                    onClick: () => chooseSource('turn')
                  }
                ]
              : []),
            ...(!refLocked
              ? [
                  {
                    label: 'Uncommitted changes',
                    selected: sourceMode === 'working',
                    onClick: () => chooseSource('working')
                  }
                ]
              : []),
            {
              label: cp
                ? 'Changes against base branch'
                : `Changes against ${changes.data?.base?.replace('origin/', '') ?? 'main'}`,
              selected: sourceMode === 'branch',
              onClick: () => chooseSource('branch')
            }
          ]}
        />
      )}
    </>
  )
}

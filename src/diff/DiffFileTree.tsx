import { useEffect, useRef } from 'react'
import { FileTree, useFileTree } from '@pierre/trees/react'
import type { GitStatus, GitStatusEntry } from '@pierre/trees'
import type { FileChange } from '@shared/types'
import { PIERRE_TREE_ICONS } from '../components/pierreTreeIcons'

const status = (value: string): GitStatus =>
  value === 'A'
    ? 'added'
    : value === 'D'
      ? 'deleted'
      : value === 'R'
        ? 'renamed'
        : value === '?'
          ? 'untracked'
          : 'modified'

const gitStatuses = (files: FileChange[]): GitStatusEntry[] =>
  files.map((file) => ({ path: file.path, status: status(file.status) }))

export function DiffFileTree({
  files,
  selected,
  onSelect
}: {
  files: FileChange[]
  selected: string | null
  onSelect: (path: string) => void
}) {
  const filesRef = useRef(files)
  const onSelectRef = useRef(onSelect)
  filesRef.current = files
  onSelectRef.current = onSelect

  const { model } = useFileTree({
    paths: files.map((file) => file.path),
    initialExpansion: 'open',
    flattenEmptyDirectories: true,
    icons: PIERRE_TREE_ICONS,
    gitStatus: gitStatuses(files),
    initialSelectedPaths: selected ? [selected] : [],
    onSelectionChange: (paths) => {
      const path = paths.at(-1)
      if (path && filesRef.current.some((file) => file.path === path)) onSelectRef.current(path)
    },
    renderRowDecoration: ({ item }) => {
      const file = filesRef.current.find((entry) => entry.path === item.path)
      if (!file || file.binary) return null
      return {
        text: `+${file.additions} −${file.deletions}`,
        title: `${file.additions} additions, ${file.deletions} deletions`
      }
    }
  })

  useEffect(() => {
    model.resetPaths(files.map((file) => file.path))
    model.setGitStatus(gitStatuses(files))
  }, [files, model])

  useEffect(() => {
    const current = model.getSelectedPaths()
    if (selected && (current.length !== 1 || current[0] !== selected)) {
      current.forEach((path) => model.getItem(path)?.deselect())
      model.getItem(selected)?.select()
    }
  }, [model, selected])

  return (
    <div className="diff-pierre-tree">
      <FileTree model={model} />
    </div>
  )
}

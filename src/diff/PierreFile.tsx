import { File, Virtualizer } from '@pierre/diffs/react'

export function PierreFile({
  path,
  content,
  selectedLine
}: {
  path: string
  content: string
  selectedLine?: number
}) {
  return (
    <Virtualizer className="pierre-file-viewport" contentClassName="pierre-file-content">
      <File
        className="pierre-file"
        file={{ name: path, contents: content }}
        selectedLines={selectedLine ? { start: selectedLine, end: selectedLine } : null}
        disableWorkerPool
        options={{
          theme: 'github-dark-default',
          themeType: 'dark',
          disableFileHeader: true,
          overflow: 'scroll'
        }}
      />
    </Virtualizer>
  )
}

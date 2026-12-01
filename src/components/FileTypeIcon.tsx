import type { CSSProperties } from 'react'

interface FileTypeStyle {
  label: string
  tone: string
}

const EXTENSIONS: Record<string, FileTypeStyle> = {
  ts: { label: 'TS', tone: 'blue' },
  tsx: { label: 'TS', tone: 'blue' },
  js: { label: 'JS', tone: 'yellow' },
  jsx: { label: 'JS', tone: 'yellow' },
  mjs: { label: 'JS', tone: 'yellow' },
  cjs: { label: 'JS', tone: 'yellow' },
  css: { label: '#', tone: 'purple' },
  scss: { label: 'S', tone: 'pink' },
  sass: { label: 'S', tone: 'pink' },
  less: { label: '#', tone: 'blue' },
  html: { label: '<>', tone: 'orange' },
  htm: { label: '<>', tone: 'orange' },
  json: { label: '{}', tone: 'yellow' },
  jsonc: { label: '{}', tone: 'yellow' },
  yaml: { label: 'Y', tone: 'pink' },
  yml: { label: 'Y', tone: 'pink' },
  md: { label: 'M', tone: 'blue' },
  mdx: { label: 'M', tone: 'blue' },
  java: { label: 'J', tone: 'red' },
  kt: { label: 'K', tone: 'purple' },
  kts: { label: 'K', tone: 'purple' },
  py: { label: 'PY', tone: 'blue-yellow' },
  rb: { label: 'RB', tone: 'red' },
  rs: { label: 'RS', tone: 'orange' },
  go: { label: 'GO', tone: 'cyan' },
  php: { label: 'P', tone: 'purple' },
  cs: { label: 'C#', tone: 'green' },
  c: { label: 'C', tone: 'blue' },
  cc: { label: 'C+', tone: 'blue' },
  cpp: { label: 'C+', tone: 'blue' },
  h: { label: 'H', tone: 'purple' },
  hpp: { label: 'H+', tone: 'purple' },
  sh: { label: '$_', tone: 'green' },
  bash: { label: '$_', tone: 'green' },
  zsh: { label: '$_', tone: 'green' },
  sql: { label: 'DB', tone: 'cyan' },
  graphql: { label: 'G', tone: 'pink' },
  gql: { label: 'G', tone: 'pink' },
  xml: { label: '<>', tone: 'orange' },
  svg: { label: '◇', tone: 'orange' },
  png: { label: '▧', tone: 'purple' },
  jpg: { label: '▧', tone: 'purple' },
  jpeg: { label: '▧', tone: 'purple' },
  gif: { label: '▧', tone: 'purple' },
  webp: { label: '▧', tone: 'purple' },
  pdf: { label: 'P', tone: 'red' },
  txt: { label: 'T', tone: 'muted' },
  lock: { label: '⌁', tone: 'muted' }
}

const FILENAMES: Record<string, FileTypeStyle> = {
  dockerfile: { label: 'D', tone: 'blue' },
  makefile: { label: 'M', tone: 'orange' },
  'package.json': EXTENSIONS.json,
  'package-lock.json': { label: '{}', tone: 'red' },
  'tsconfig.json': EXTENSIONS.ts,
  'vite.config.ts': { label: 'V', tone: 'purple' },
  'vite.config.js': { label: 'V', tone: 'purple' }
}

export function fileTypeStyle(path: string): FileTypeStyle {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase()
  const exact = FILENAMES[name]
  if (exact) return exact
  if (name.startsWith('.env')) return { label: '⚙', tone: 'yellow' }
  if (name === '.gitignore' || name === '.gitattributes') return { label: 'G', tone: 'orange' }
  const extension = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : ''
  return EXTENSIONS[extension] ?? { label: '·', tone: 'muted' }
}

export function FileTypeIcon({ path, size = 15 }: { path: string; size?: number }) {
  const style = fileTypeStyle(path)
  const extension = path.slice(path.lastIndexOf('.') + 1).toLowerCase()
  const react = extension === 'tsx' || extension === 'jsx'
  return (
    <span
      className={`file-type-icon tone-${style.tone}`}
      style={{ '--file-type-size': `${size}px` } as CSSProperties}
      aria-hidden
    >
      {react ? (
        <svg viewBox="0 0 24 24" width={size} height={size} fill="none" aria-hidden>
          <circle cx="12" cy="12" r="1.7" fill="currentColor" />
          {[0, 60, 120].map((rotation) => (
            <ellipse
              key={rotation}
              cx="12"
              cy="12"
              rx="9.3"
              ry="3.7"
              stroke="currentColor"
              strokeWidth="1.35"
              transform={`rotate(${rotation} 12 12)`}
            />
          ))}
        </svg>
      ) : (
        style.label
      )}
    </span>
  )
}

import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Marked } from 'marked'
import { IconButton } from '../components/Button'
import { artifactBus } from '../lib/artifactBus'
import { useSuspendBrowserViews } from '../lib/browserViewBus'
import { fileBus } from '../lib/fileBus'
import { renderMermaid } from '../lib/renderMermaid'

// Our replacement for t3's ChatMarkdown (which is atom-coupled). Renders assistant
// markdown; the `.obs-md` class carries WUPHFtree's existing markdown styling and the
// Tailwind `prose`-ish spacing lives in the timeline's scoped CSS.
//
// Fenced code and tables render through this one pipeline in the AIcss `code-block`,
// `data-table` and `comparison-table` treatments (by @kvnkld, aicss.dev): a private
// `Marked` instance overrides the code renderer (language label, copy button, line
// numbers) and the emitted table is wrapped so it can scroll and wear the rounded
// shell. The instance is private so the other panes' plain `marked` import is
// untouched.

const esc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const COPY_ICON =
  '<svg class="cht-cb-i-copy" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2.5"/><path d="M5 15a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2"/></svg>'
const OK_ICON =
  '<svg class="cht-cb-i-ok" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4.5 12.75 6 6 9-13.5"/></svg>'
const LANG_ICON =
  '<svg class="cht-cb-ico" viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="m8 6-6 6 6 6M16 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>'

const md = new Marked({ gfm: true, async: false })
md.use({
  renderer: {
    code({ text, lang }) {
      const label = (lang || 'code').split(/\s+/)[0]
      if (label.toLowerCase() === 'mermaid')
        return `<div class="chat-mermaid mermaid" role="button" tabindex="0" aria-label="Open diagram in large view">${esc(text)}</div>`
      const rows = text
        .split('\n')
        .map(
          (line, i) =>
            `<div class="cht-cb-row"><span class="cht-cb-ln">${i + 1}</span>` +
            `<code class="cht-cb-code">${esc(line) || '&nbsp;'}</code></div>`
        )
        .join('')
      // The raw source rides along in a data attribute: the rendered rows carry no
      // newlines of their own, so textContent could not reconstruct the block.
      return (
        `<div class="cht-cb" data-code="${esc(text)}">` +
        `<div class="cht-cb-head"><span class="cht-cb-file">${LANG_ICON}` +
        `<span class="cht-cb-lang">${esc(label)}</span></span>` +
        `<button type="button" class="cht-cb-copy" data-copy aria-label="Copy code">` +
        `${COPY_ICON}${OK_ICON}<span class="cht-cb-copy-l"></span></button></div>` +
        `<div class="cht-cb-body">${rows}</div></div>`
      )
    }
  }
})

// Models occasionally place a fence directly after prose. CommonMark does not
// recognize that as a fence, so the closing marker opens a second code block.
const normalizeFenceBoundaries = (source: string): string =>
  source.replace(/([^\n])[ \t]*(```[A-Za-z][A-Za-z0-9_-]*)(?=\n|$)/g, '$1\n$2')

function DiagramLightbox({ html, onClose }: { html: string; onClose: () => void }): JSX.Element {
  useSuspendBrowserViews()
  useEffect(() => {
    const close = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [onClose])
  return createPortal(
    <div className="modal-backdrop diagram-lightbox" onMouseDown={onClose}>
      <div role="dialog" aria-label="Diagram" onMouseDown={(event) => event.stopPropagation()}>
        <header>
          <span>Diagram</span>
          <IconButton icon="close" size="xs" variant="ghost" onClick={onClose} />
        </header>
        <div className="diagram-lightbox-canvas" dangerouslySetInnerHTML={{ __html: html }} />
      </div>
    </div>,
    document.body
  )
}

// Codex turns file references in ordinary prose into workspace links even when the
// model did not emit Markdown. Keep fenced/inline code and existing links intact.
// The visible label includes the optional line suffix while the href carries a
// normalized location for the click router below.
const FILE_REFERENCE =
  /(^|[\s([{"'])((?:(?:\.\.\/|\.\/|\/)[\w@.+() -]+(?:\/[\w@.+() -]+)*|[\w@.+()-]+(?:\/[\w@.+() -]+)+|[A-Za-z_$][\w$.-]*)\.(?:tsx?|jsx?|mjs|cjs|css|scss|less|html?|json|ya?ml|md|mdx|java|kt|kts|gradle|groovy|py|rb|go|rs|swift|sql|sh|zsh|fish|xml|ftl|vue|svelte|png|jpe?g|gif|webp|svg|pdf))(?:(?:\s*\((?:line\s+)?(\d+)(?::(\d+))?\))|(?::(\d+))(?::(\d+))?)?/gi

function linkFileReferences(source: string): string {
  let fenced = false
  return source
    .split('\n')
    .map((line) => {
      if (/^\s*```/.test(line)) {
        fenced = !fenced
        return line
      }
      if (fenced || /^\s{4}/.test(line) || /<\/?[A-Za-z][^>]*>/.test(line)) return line
      return line
        .split(/(`[^`]*`|\[[^\]]*\]\([^)]*\)|<a\b[^>]*>.*?<\/a>)/gi)
        .map((part, index) => {
          if (index % 2) return part
          return part.replace(
            FILE_REFERENCE,
            (
              _all,
              prefix: string,
              path: string,
              parenLine?: string,
              parenColumn?: string,
              colonLine?: string,
              colonColumn?: string
            ) => {
              const lineNumber = parenLine || colonLine
              const column = parenColumn || colonColumn
              const suffix = lineNumber
                ? parenLine
                  ? ` (line ${lineNumber}${column ? `:${column}` : ''})`
                  : `:${lineNumber}${column ? `:${column}` : ''}`
                : ''
              const href = `wuphftree-file:${encodeURIComponent(path)}${lineNumber ? `:${lineNumber}` : ''}${column ? `:${column}` : ''}`
              const extension = path.split('.').pop()?.toLowerCase() ?? 'file'
              return `${prefix}<a class="chat-file-link" data-file-ext="${extension}" href="${href}" title="${esc(path)}">${path}${suffix}</a>`
            }
          )
        })
        .join('')
    })
    .join('\n')
}

// Wrap tables so the rounded shell can clip and wide tables scroll instead of
// widening the pane, and tag the ✓ / ✗ / — cells the comparison-table treatment
// colours (markdown gives us no other signal that a cell is a verdict).
function decorate(html: string): string {
  return html
    .replace(
      /<table>/g,
      `<div class="cht-tbl"><button type="button" class="cht-tbl-copy" data-copy-table aria-label="Copy table">${COPY_ICON}</button><table>`
    )
    .replace(/<\/table>/g, '</table></div>')
    .replace(/<td([^>]*)>([✓✔])<\/td>/g, '<td$1><span class="cht-yes">$2</span></td>')
    .replace(/<td([^>]*)>([✗✕×])<\/td>/g, '<td$1><span class="cht-no">$2</span></td>')
    .replace(/<td([^>]*)>([—–-])<\/td>/g, '<td$1><span class="cht-dash">$2</span></td>')
}

export function ChatMarkdown({
  text,
  cwd,
  sessionId
}: {
  text: string
  cwd?: string
  sessionId?: string
}) {
  const root = useRef<HTMLDivElement>(null)
  const [expandedDiagram, setExpandedDiagram] = useState<string | null>(null)
  const html = useMemo(
    () => decorate(md.parse(linkFileReferences(normalizeFenceBoundaries(text || ''))) as string),
    [text]
  )
  useEffect(() => {
    if (root.current)
      void renderMermaid([...root.current.querySelectorAll<HTMLElement>('.chat-mermaid')])
  }, [html])
  // Links in agent output are external — open them in the system browser rather
  // than navigating the renderer (which would replace the whole harness). Copy
  // buttons in rendered code blocks are handled here too, since the markup is
  // injected rather than mounted.
  const onClick = (e: React.MouseEvent): void => {
    const target = e.target as HTMLElement
    const diagram = target.closest<HTMLElement>('.chat-mermaid')
    if (diagram && !diagram.classList.contains('mermaid-error')) {
      setExpandedDiagram(diagram.innerHTML)
      return
    }
    const copy = target.closest<HTMLButtonElement>('button[data-copy]')
    if (copy) {
      e.preventDefault()
      const source = copy.closest<HTMLElement>('.cht-cb')?.dataset.code ?? ''
      void window.api.system.writeClipboard(source).then(() => {
        copy.dataset.copied = 'true'
        setTimeout(() => delete copy.dataset.copied, 1200)
      })
      return
    }
    const copyTable = target.closest<HTMLButtonElement>('button[data-copy-table]')
    if (copyTable) {
      e.preventDefault()
      const rows = Array.from(copyTable.parentElement?.querySelectorAll('tr') ?? []).map((row) =>
        Array.from(row.querySelectorAll('th,td'))
          .map((cell) => (cell.textContent ?? '').trim())
          .join('\t')
      )
      void window.api.system.writeClipboard(rows.join('\n')).then(() => {
        copyTable.dataset.copied = 'true'
        setTimeout(() => delete copyTable.dataset.copied, 1200)
      })
      return
    }
    const a = target.closest('a')
    const href = a?.getAttribute('href')
    if (href) {
      e.preventDefault()
      if (/^https?:\/\//.test(href)) void window.api.system.openExternal(href)
      else {
        const decoded = href.startsWith('wuphftree-file:')
          ? decodeURIComponent(href.slice('wuphftree-file:'.length))
          : decodeURI(href.replace(/^file:\/\//, ''))
        const match = decoded.match(/^(.+?)(?::(\d+))?(?::(\d+))?$/)
        const absolutePath = match?.[1].startsWith('/')
          ? match[1]
          : match && cwd
            ? `${cwd}/${match[1]}`
            : undefined
        const artifact =
          sessionId && absolutePath ? artifactBus.findByUri(sessionId, absolutePath) : undefined
        if (artifact && sessionId) artifactBus.open(sessionId, artifact)
        else if (match)
          fileBus.open({
            path: match[1],
            line: Number(match[2]) || undefined,
            column: Number(match[3]) || undefined,
            cwd,
            sessionId
          })
      }
      return
    }
    const inline = target.closest<HTMLElement>('code:not(.cht-cb-code)')
    const source = inline?.textContent?.trim()
    const match = source?.match(
      /^((?:\.?\.?\/|\/)?[\w@.-]+(?:\/[\w@.() -]+)+\.[a-zA-Z0-9]+)(?::(\d+))?(?::(\d+))?$/
    )
    if (match) {
      e.preventDefault()
      fileBus.open({
        path: match[1],
        line: Number(match[2]) || undefined,
        column: Number(match[3]) || undefined,
        cwd,
        sessionId
      })
    }
  }
  const onKeyDown = (event: React.KeyboardEvent): void => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    const diagram = (event.target as HTMLElement).closest<HTMLElement>('.chat-mermaid')
    if (!diagram || diagram.classList.contains('mermaid-error')) return
    event.preventDefault()
    setExpandedDiagram(diagram.innerHTML)
  }
  return (
    <>
      <div
        ref={root}
        className="obs-md chat-md"
        onClick={onClick}
        onKeyDown={onKeyDown}
        dangerouslySetInnerHTML={{ __html: html }}
      />
      {expandedDiagram && (
        <DiagramLightbox html={expandedDiagram} onClose={() => setExpandedDiagram(null)} />
      )}
    </>
  )
}

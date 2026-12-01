import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { PatchDiff } from '@pierre/diffs/react'
import { lookupCSSPropertyValue, lookupCSSToken, type CSSHoverInfo } from './cssHoverInfo'

const PREVIEW_RE = /\.(?:avif|bmp|gif|jpe?g|pdf|png|svg|webp)$/i
const CATEGORY_LABELS: Record<CSSHoverInfo['category'], string> = {
  property: 'property',
  'custom-property': 'custom property',
  value: 'value',
  'at-rule': 'at-rule',
  selector: 'selector',
  function: 'function'
}

function resolveCssToken(tokenText: string, tokenElement: HTMLElement) {
  const prev = tokenElement.previousElementSibling
  const prevText = prev?.textContent ?? ''
  const nextText = tokenElement.nextElementSibling?.textContent ?? ''
  if (prevText === '@') return { text: `@${tokenText}` }
  if (prevText === '.' || prevText === '#') return { text: `${prevText}${tokenText}` }
  if ((tokenText === '.' || tokenText === '#') && nextText)
    return { text: `${tokenText}${nextText}` }
  if (prevText === ':' && tokenText && /\s/.test(tokenText[0])) {
    return { text: tokenText, property: prev?.previousElementSibling?.textContent?.trim() }
  }
  return { text: tokenText }
}

function baselineLabel(baseline: NonNullable<CSSHoverInfo['baseline']>) {
  const date = baseline.status === 'high' ? baseline.highDate : baseline.lowDate
  const label =
    baseline.status === 'high'
      ? 'Widely available'
      : baseline.status === 'low'
        ? 'Newly available'
        : 'Limited availability'
  if (!date) return label
  const [year, month] = date.split('-')
  return `${label} since ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(month) - 1] ?? month} ${year}`
}

function RichPreview({ path, fallback }: { path: string; fallback: React.ReactNode }) {
  const [src, setSrc] = useState<string | null | undefined>()
  useEffect(() => {
    let active = true
    void window.api.system.readPreviewDataUrl(path).then((value) => active && setSrc(value))
    return () => {
      active = false
    }
  }, [path])
  if (src === undefined) return <div className="gh-state">Loading preview…</div>
  if (!src) return fallback
  return src.startsWith('data:application/pdf') ? (
    <iframe className="diff-rich-preview" src={src} title={path} />
  ) : (
    <div className="diff-rich-preview">
      <img src={src} alt={path.split('/').pop() ?? path} />
    </div>
  )
}

export function DiffView({
  text,
  loading,
  split = false,
  wrap = false,
  wordDiff = true,
  lineNumbers = true,
  richPreview = true,
  tokenHover = false,
  filePath
}: {
  text: string
  loading: boolean
  split?: boolean
  wrap?: boolean
  wordDiff?: boolean
  lineNumbers?: boolean
  richPreview?: boolean
  tokenHover?: boolean
  filePath?: string
}) {
  const [hoveredToken, setHoveredToken] = useState<{
    info: CSSHoverInfo
    x: number
    y: number
  } | null>(null)
  const dismissTimer = useRef<ReturnType<typeof setTimeout>>()
  const cancelDismiss = () => clearTimeout(dismissTimer.current)
  const dismissLater = () => {
    cancelDismiss()
    dismissTimer.current = setTimeout(() => setHoveredToken(null), 200)
  }
  useEffect(() => () => clearTimeout(dismissTimer.current), [])
  if (loading) return <div className="gh-state">Loading diff…</div>
  if (!text.trim()) return <div className="gh-state">No changes, or select a file.</div>
  const diff = (
    <div className="diff-view">
      <PatchDiff
        patch={text}
        disableWorkerPool
        options={{
          theme: 'github-dark-default',
          themeType: 'dark',
          diffStyle: split ? 'split' : 'unified',
          diffIndicators: 'bars',
          disableLineNumbers: !lineNumbers,
          disableFileHeader: true,
          hunkSeparators: 'line-info',
          lineDiffType: wordDiff ? 'word-alt' : 'none',
          overflow: wrap ? 'wrap' : 'scroll',
          onTokenEnter: tokenHover
            ? (token) => {
                cancelDismiss()
                const resolved = resolveCssToken(token.tokenText, token.tokenElement)
                const info = resolved.property
                  ? lookupCSSPropertyValue(resolved.property, resolved.text)
                  : lookupCSSToken(resolved.text)
                if (!info) return setHoveredToken(null)
                const rect = token.tokenElement.getBoundingClientRect()
                setHoveredToken({
                  info,
                  x: Math.max(208, Math.min(rect.left + rect.width / 2, window.innerWidth - 208)),
                  y: rect.top
                })
              }
            : undefined,
          onTokenLeave: tokenHover ? dismissLater : undefined
        }}
      />
      {hoveredToken &&
        createPortal(
          <div
            className="diff-token-tooltip"
            role="tooltip"
            style={{ left: hoveredToken.x, top: hoveredToken.y }}
            onMouseEnter={cancelDismiss}
            onMouseLeave={dismissLater}
          >
            <div className="diff-token-heading">
              <strong>{hoveredToken.info.name}</strong>
              <span>{CATEGORY_LABELS[hoveredToken.info.category]}</span>
            </div>
            <p>{hoveredToken.info.description}</p>
            {hoveredToken.info.syntax && <code>{hoveredToken.info.syntax}</code>}
            {hoveredToken.info.specificity && (
              <small>
                Specificity: <code>{hoveredToken.info.specificity}</code>
              </small>
            )}
            {hoveredToken.info.origin && (
              <small>
                Defined in <code>{hoveredToken.info.origin}</code>
              </small>
            )}
            {hoveredToken.info.baseline && (
              <small className="baseline">✓ {baselineLabel(hoveredToken.info.baseline)}</small>
            )}
            {hoveredToken.info.statusBadge && (
              <small className="status">{hoveredToken.info.statusBadge}</small>
            )}
            {hoveredToken.info.mdnURL && (
              <button
                onClick={() => void window.api.system.openExternal(hoveredToken.info.mdnURL!)}
              >
                Learn more on MDN
              </button>
            )}
          </div>,
          document.body
        )}
    </div>
  )
  return richPreview && filePath && PREVIEW_RE.test(filePath) ? (
    <RichPreview path={filePath} fallback={diff} />
  ) : (
    diff
  )
}

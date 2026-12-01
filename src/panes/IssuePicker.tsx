import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { marked } from 'marked'
import type { GhIssue, GhIssueDetail } from '@shared/types'
import { Icon } from '../components/Icon'
import { IconButton } from '../components/Button'
import { useModalClose } from '../components/useModalClose'
import { useRepos } from '../sidebar/useRepos'
import { focusTerminal } from '../lib/terminalFocus'
import { relativeTime } from '../lib/time'

// Investigating an issue used to mean leaving the session: Issues tab, find it,
// click investigate, land somewhere else. This opens over the pane, defaults to
// the repo the session is working in, and drops a brief straight into *this*
// session's composer. Clicking a row unfolds the issue body to the right.

export function IssuePicker({
  terminalId,
  onInject,
  defaultRepo,
  onClose,
  embedded
}: {
  terminalId?: string
  /** Chat mode: stage the brief in the composer instead of a terminal. */
  onInject?: (text: string) => void
  defaultRepo?: string
  onClose: () => void
  /** Render inline (fills its container) instead of a centered modal portal —
   *  used inside the chat Git-adjacent drawer. */
  embedded?: boolean
}) {
  const { repos } = useRepos()
  // Issues are filed on example_server regardless of which repo the code is in, so
  // that's the scope unless the session is demonstrably working somewhere else.
  const repo = useMemo(() => {
    const server = repos.find((r) => r.name === 'example_server')?.nameWithOwner
    return defaultRepo ?? server ?? repos[0]?.nameWithOwner ?? ''
  }, [repos, defaultRepo])
  const [q, setQ] = useState('')
  const [scope, setScope] = useState<'all' | 'mine'>('all')
  const [issues, setIssues] = useState<GhIssue[]>([])
  const [loading, setLoading] = useState(false)
  const [sel, setSel] = useState<number | null>(null)
  const [detail, setDetail] = useState<GhIssueDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [lightbox, setLightbox] = useState<string | null>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const { closing, close } = useModalClose(onClose)

  useEffect(() => {
    if (!repo) return
    setLoading(true)
    let active = true
    const t = setTimeout(() => {
      void window.api.github
        .issues(repo, 'open', q || undefined, 40, scope === 'mine' ? '@me' : undefined)
        .then((r) => active && setIssues(r))
        .catch(() => active && setIssues([]))
        .finally(() => active && setLoading(false))
    }, 220) // debounce: search re-queries gh
    return () => {
      active = false
      clearTimeout(t)
    }
  }, [repo, q, scope])

  // Nothing is open by default. Landing on the first result made sense when the detail
  // was a separate column — an empty one looked broken — but in an accordion it expands
  // an issue you did not ask for and pushes the rest of the list down. The only job left
  // is dropping a selection that has fallen out of the filtered results.
  useEffect(() => {
    setSel((cur) => (cur != null && issues.some((i) => i.number === cur) ? cur : null))
  }, [issues])

  // Fetch the body only for the row you actually opened — the list query stays
  // cheap, and most rows are never opened.
  useEffect(() => {
    if (sel == null) {
      setDetail(null)
      return
    }
    setDetail(null)
    setDetailLoading(true)
    let active = true
    void window.api.github
      .issueDetail(repo, sel)
      .then((d) => active && setDetail(d))
      .catch(() => active && setDetail(null))
      .finally(() => active && setDetailLoading(false))
    return () => {
      active = false
    }
  }, [repo, sel])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      // The lightbox is a layer on top of the picker — Esc peels it off first.
      if (lightbox) setLightbox(null)
      else close()
    }
    const onDown = (e: MouseEvent): void => {
      if (lightbox) return // its own click handles dismissal
      if (!boxRef.current?.contains(e.target as Node)) close()
    }
    document.addEventListener('keydown', onKey)
    // Outside-click-to-close is a modal behavior; in the drawer the Issues/Git
    // pills own open/close, and this handler would otherwise close the drawer when
    // you click the Git pill (swallowing the switch).
    const t = embedded ? null : setTimeout(() => document.addEventListener('mousedown', onDown), 0)
    return () => {
      document.removeEventListener('keydown', onKey)
      if (t) clearTimeout(t)
      document.removeEventListener('mousedown', onDown)
    }
  }, [close, lightbox, embedded])

  const chosen = issues.find((i) => i.number === sel)
  const bodyHtml = useMemo(() => {
    if (!detail?.body?.trim()) return ''
    return marked.parse(detail.body, { gfm: true, async: false }) as string
  }, [detail])

  // Attachment images on private repos won't load from the raw URL — they need
  // GitHub's auth. Proxy each through the gh token (same as the Issues tab) so it
  // renders inline as a thumbnail; clicking one opens it enlarged in a lightbox.
  // Links, meanwhile, must open in the browser, not navigate the app window.
  useEffect(() => {
    const el = bodyRef.current
    if (!el) return
    el.querySelectorAll('img').forEach((img) => {
      const s = img.getAttribute('src') || ''
      img.style.cursor = 'zoom-in'
      img.addEventListener('click', () => setLightbox(img.src))
      if (!s || s.startsWith('data:')) return
      img.style.opacity = '0.4'
      void window.api.github
        .fetchAsset(s)
        .then((d) => {
          img.src = d
          img.style.opacity = '1'
        })
        .catch(() => {
          img.style.opacity = '1'
        })
    })
    el.querySelectorAll('a').forEach((a) => {
      a.addEventListener('click', (e) => {
        e.preventDefault()
        const href = a.getAttribute('href')
        if (href) void window.api.system.openExternal(href)
      })
    })
  }, [bodyHtml])

  // Compact on purpose: number, title, labels and URL. The session can fetch the
  // body itself if it needs it — pasting the whole issue burns tokens on context
  // that may not be read.
  const inject = (issue: GhIssue): void => {
    const labels = issue.labels.map((l) => l.name).join(', ')
    const brief = [
      `Investigate ${repo}#${issue.number}: ${issue.title}`,
      labels && `Labels: ${labels}`,
      issue.url,
      '',
      'Read the issue, then tell me what you find before changing anything.'
    ]
      .filter(Boolean)
      .join('\n')
    if (onInject) {
      onInject(brief)
    } else if (terminalId) {
      // Bracketed paste so the newlines land in the composer without submitting.
      window.api.terminal.write(terminalId, `\x1b[200~${brief}\x1b[201~`)
      focusTerminal(terminalId)
    }
    close()
  }

  const inner = (
    <>
      <div className="ip" ref={boxRef}>
        <div className="ip-main">
          {/* The close button is a SIBLING of the search field, not a child of it:
              inside the input's border it read as "clear the query" rather than "close
              the dock". The drawer has no scrim and outside-click is deliberately
              disabled here (it would swallow a click on the composer's Issues pill), so
              this is the only visible way out. */}
          <div className="ip-searchrow">
            <div className="app-search ip-search">
              <Icon name="issue" size={13} />
              <input
                autoFocus
                value={q}
                placeholder="Search issues…"
                onChange={(e) => setQ(e.target.value)}
              />
              <span className="ip-repo">{repo.split('/')[1] ?? repo}</span>
            </div>
            {embedded && (
              <IconButton
                icon="close"
                size="sm"
                variant="ghost"
                title="Close (Esc)"
                className="ip-close"
                onClick={onClose}
              />
            )}
          </div>

          <div className="ip-scope">
            <button
              className={`ip-chip${scope === 'all' ? ' on' : ''}`}
              onClick={() => setScope('all')}
            >
              All
            </button>
            <button
              className={`ip-chip${scope === 'mine' ? ' on' : ''}`}
              onClick={() => setScope('mine')}
            >
              <Icon name="user" size={11} />
              Mine
            </button>
          </div>

          <div className="ip-list">
            {loading &&
              issues.length === 0 &&
              Array.from({ length: 6 }).map((_, i) => (
                <div className="ip-skel" key={i}>
                  <div className="ip-skel-line" style={{ width: `${70 - i * 6}%` }} />
                  <div className="ip-skel-line sub" style={{ width: `${40 - i * 3}%` }} />
                </div>
              ))}
            {!loading && issues.length === 0 && (
              <div className="ip-empty">
                {scope === 'mine' ? 'No issues assigned to you.' : 'No open issues found.'}
              </div>
            )}
            {issues.map((i) => (
              <div key={i.number} className="ip-item">
                <div
                  className={`ip-row${sel === i.number ? ' sel' : ''}`}
                  onClick={() => setSel(sel === i.number ? null : i.number)}
                  onDoubleClick={() => inject(i)}
                >
                  <div className="ip-top">
                    <span className={`ip-caret${sel === i.number ? ' on' : ''}`}>
                      <Icon name="caret" size={9} />
                    </span>
                    <span className="ip-num">#{i.number}</span>
                    <span className="ip-title">{i.title}</span>
                  </div>
                  {i.labels.length > 0 && (
                    <div className="ip-labels">
                      {i.labels.slice(0, 4).map((l) => (
                        <span
                          key={l.name}
                          className="ip-lab"
                          style={{ color: `#${l.color || '888'}` }}
                        >
                          {l.name}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
                {/* The body belongs to the row that opened it: expanded in place, at the
                    dock's full width. A second column could not fit — .ip-main and
                    .ip-detail were fixed at 440 + 380, 100px wider than the drawer. */}
                {sel === i.number && (
                  <div className="ip-panel">
                    {detailLoading && !detail && <div className="ip-empty">Loading…</div>}
                    {detail && (
                      <>
                        {/* Author, age and assignees — what the removed detail header
                            carried, kept on one line instead of three. */}
                        <div className="ip-detail-meta">
                          <span className="ip-detail-by">
                            {detail.author} · opened {relativeTime(detail.createdAt)}
                          </span>
                          {detail.assignees.map((a) => (
                            <span key={a} className="ip-detail-asg">
                              {a}
                            </span>
                          ))}
                        </div>
                        {bodyHtml ? (
                          <div
                            className="obs-md ip-detail-body"
                            ref={bodyRef}
                            dangerouslySetInnerHTML={{ __html: bodyHtml }}
                          />
                        ) : (
                          <div className="ip-empty">No description.</div>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>

          <div className="ip-actions">
            <button
              className="ip-btn"
              disabled={!chosen}
              onClick={() => chosen && void window.api.system.openExternal(chosen.url)}
            >
              <Icon name="external" size={13} />
              Open on GitHub
            </button>
            <button
              className="ip-btn primary"
              disabled={!chosen}
              onClick={() => chosen && inject(chosen)}
            >
              <Icon name="brain" size={13} />
              Investigate here
            </button>
          </div>
        </div>
      </div>

      {lightbox && (
        <div
          className="ip-lightbox"
          onClick={(e) => {
            e.stopPropagation()
            setLightbox(null)
          }}
        >
          <img src={lightbox} alt="" />
          <button className="ip-lightbox-close" aria-label="Close">
            <Icon name="close" size={18} />
          </button>
        </div>
      )}
    </>
  )
  if (embedded) return <div className="ip-embedded">{inner}</div>
  return createPortal(
    <div className={`ip-scrim${closing ? ' modal-exit' : ''}`}>{inner}</div>,
    document.body
  )
}

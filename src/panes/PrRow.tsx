import { useEffect, useState } from 'react'
import { Icon } from '../components/Icon'
import { ContextMenu, type ContextMenuItem } from '../components/ContextMenu'
import type { GreptileThread, PrProjectStatus, SessionRef } from '@shared/types'
import { GreptileModal } from './GreptileModal'
import { PrDiffModal } from './PrDiffModal'
import { alertDialog } from '../components/Confirm'

// Greptile comment bodies embed a "Fix in Claude Code" badge (<picture>/<img>) and
// long greptile.com custom-context URLs. Strip that markup so injecting a review
// into the session doesn't burn tokens on image/link junk — keep only the prose.
function cleanComment(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, ' ') // HTML tags: fix-in-claude badges, imgs, anchors
    .replace(/https?:\/\/[^\s)]*greptile[^\s)]*/gi, '') // greptile fix/context URLs
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim()
}

// A linked issue/PR in the session sidebar: open-link, a project Status dropdown
// (whichever is on the board — usually the issue), and for PRs the Greptile
// review comments with a "Review in session" action.
export function PrRow({
  link,
  terminalId,
  onInject,
  onPostUpdate
}: {
  link: SessionRef
  terminalId?: string
  /** Chat mode: stage text in the composer instead of writing to a terminal. */
  onInject?: (text: string) => void
  onPostUpdate?: (repo: string, number: number) => void
}) {
  const isPr = link.kind === 'pr'
  const [status, setStatus] = useState<PrProjectStatus | null>(null)
  const [greptile, setGreptile] = useState<GreptileThread[]>([])
  const [confidence, setConfidence] = useState<number | null>(null)
  const [summary, setSummary] = useState('')
  const [showGreptile, setShowGreptile] = useState(false)
  const [showDiff, setShowDiff] = useState(false)
  const [sent, setSent] = useState(false)
  const [copied, setCopied] = useState(false)
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)

  const copyUrl = (): void => {
    void window.api.system.writeClipboard(link.url).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1400)
    })
  }

  useEffect(() => {
    let active = true
    const load = (): void => {
      void window.api.github
        .prStatus(link.repo, link.number, link.kind)
        .then((s) => active && setStatus(s[0] ?? null))
      if (isPr)
        void window.api.github.prGreptile(link.repo, link.number).then((r) => {
          if (!active) return
          setGreptile(r.threads)
          setConfidence(r.confidence)
          setSummary(r.summary)
        })
    }
    load()
    // Poll so newly-posted Greptile comments / status changes surface (both are
    // cached ~5 min in main, so this is cheap on the API).
    const iv = setInterval(load, 60000)
    return () => {
      active = false
      clearInterval(iv)
    }
  }, [link.repo, link.number, link.kind, isPr])

  const changeStatus = async (optionId: string): Promise<void> => {
    if (!status) return
    const prev = status
    setStatus({
      ...status,
      currentOptionId: optionId || null,
      current: status.options.find((o) => o.id === optionId)?.name ?? null
    })
    try {
      await window.api.github.setProjectField(
        status.projectId,
        status.itemId,
        status.fieldId,
        optionId
      )
    } catch (e) {
      setStatus(prev)
      void alertDialog(`Couldn’t update status:\n${(e as Error).message}`)
    }
  }

  const reviewInSession = (): void => {
    // Only the still-unresolved comments — resolved ones are already handled.
    const comments = greptile.filter((t) => !t.isResolved).flatMap((t) => t.comments)
    if ((!terminalId && !onInject) || !comments.length) return
    const lines = comments
      .map((c) => ({ c, text: cleanComment(c.body) }))
      .filter(({ text }) => text) // drop comments that were only a badge/link
      .map(({ c, text }, i) => `${i + 1}. ${c.path ? `${c.path}:${c.line ?? '?'} — ` : ''}${text}`)
    if (!lines.length) return
    const prompt =
      `Address these Greptile review comments and determine validity on ${link.repo} PR #${link.number} (${link.url}): ` +
      `${lines.join('   ')}   For each, fix it if it's valid, then reply on the PR comment thread ` +
      `with the disposition (fixed / stale / doesn't apply) and a brief reason.`
    // Stage the prompt in the running session (no auto-submit — you press Enter).
    if (onInject) onInject(prompt)
    else if (terminalId) window.api.terminal.write(terminalId, prompt)
    setSent(true)
    setTimeout(() => setSent(false), 2500)
  }

  const unresolved = greptile.filter((t) => !t.isResolved).length

  return (
    <div className="pr-row">
      <div className="pr-main">
        <button
          className="pr-open"
          onClick={() => void window.api.system.openExternal(link.url)}
          title={`${link.repo}#${link.number} — open on GitHub`}
        >
          <span className="pr-num">
            {isPr ? 'PR' : ''} #{link.number}
          </span>
          <span className="pr-repo">{link.repo.split('/')[1] ?? link.repo}</span>
        </button>

        {/* Score stays visible — it's information. Actions reveal on hover. */}
        {isPr && confidence != null && (
          <button
            className={`pr-score s${confidence}`}
            onClick={() => setShowGreptile(true)}
            title="Open the Greptile review"
          >
            {confidence}/5
          </button>
        )}
        {unresolved > 0 && (
          <span className="pr-unres" title={`${unresolved} unresolved`}>
            {unresolved}
          </span>
        )}

        {(sent || copied) && (
          <span className="pr-ok" title={sent ? 'Staged in this session' : 'URL copied'}>
            <Icon name="check" size={11} />
          </span>
        )}
        <button
          className="pr-more"
          title="Actions"
          onClick={(e) => {
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
            setMenu({ x: r.right, y: r.bottom + 6 })
          }}
        >
          <Icon name="more" size={13} />
        </button>
      </div>

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            ...(isPr && greptile.length > 0
              ? ([
                  {
                    label: 'Open Greptile review',
                    icon: 'check',
                    onClick: () => setShowGreptile(true)
                  },
                  ...(unresolved > 0 && (terminalId || onInject)
                    ? [
                        {
                          label: `Add ${unresolved} comment${unresolved === 1 ? '' : 's'} to this session`,
                          icon: 'code',
                          onClick: reviewInSession
                        }
                      ]
                    : [])
                ] as ContextMenuItem[])
              : []),
            ...(isPr
              ? [{ label: 'View diff', icon: 'diff', onClick: () => setShowDiff(true) }]
              : []),
            ...(status
              ? ([
                  {
                    label: status.current ? `Status · ${status.current}` : 'Set status',
                    icon: 'board',
                    submenu: [
                      {
                        label: 'No status',
                        icon: 'circle',
                        selected: !status.currentOptionId,
                        onClick: () => void changeStatus('')
                      },
                      ...status.options.map((o) => ({
                        label: o.name,
                        icon: 'circle',
                        selected: o.id === status.currentOptionId,
                        onClick: () => void changeStatus(o.id)
                      }))
                    ]
                  }
                ] as ContextMenuItem[])
              : []),
            ...(onPostUpdate
              ? [
                  {
                    label: `Post update to #${link.number}`,
                    icon: 'edit',
                    onClick: () => onPostUpdate(link.repo, link.number)
                  }
                ]
              : []),
            {
              label: 'Open on GitHub',
              icon: 'external',
              onClick: () => void window.api.system.openExternal(link.url)
            },
            { label: 'Copy URL', icon: 'copy', onClick: copyUrl }
          ]}
        />
      )}

      {showGreptile && (
        <GreptileModal
          repo={link.repo}
          number={link.number}
          confidence={confidence}
          summary={summary}
          threads={greptile}
          onClose={() => setShowGreptile(false)}
        />
      )}
      {showDiff && (
        <PrDiffModal repo={link.repo} number={link.number} onClose={() => setShowDiff(false)} />
      )}
    </div>
  )
}

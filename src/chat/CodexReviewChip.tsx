import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { GitCompare, SearchCode } from 'lucide-react'
import type { AgentProviderId, CodexReviewTarget, SessionRef } from '@shared/types'
import { sessionPullRequests } from '../lib/sessionPullRequests'
import { useModalClose } from '../components/useModalClose'
import { useSuspendBrowserViews } from '../lib/browserViewBus'
import { IconButton } from '../components/Button'

export function CodexReviewChip({
  chatId,
  threadId,
  providerId,
  open,
  onClose,
  onStarted
}: {
  chatId: string
  threadId: string
  providerId: AgentProviderId
  open: boolean
  onClose: () => void
  onStarted: (active: boolean) => void
}) {
  const [kind, setKind] = useState<CodexReviewTarget['type'] | 'pullRequest'>('uncommittedChanges')
  const [value, setValue] = useState('')
  const [linkedPullRequests, setLinkedPullRequests] = useState<SessionRef[]>([])
  const { closing, close } = useModalClose(onClose)
  useSuspendBrowserViews(open)

  useEffect(() => {
    if (!open) return
    let alive = true
    void sessionPullRequests(threadId, providerId).then((items) => {
      if (alive) setLinkedPullRequests(items)
    })
    return () => {
      alive = false
    }
  }, [open, providerId, threadId])

  const start = (): void => {
    let target: CodexReviewTarget
    if (kind === 'pullRequest')
      target = { type: 'custom', instructions: `Review pull request ${value.trim()}` }
    else if (kind === 'baseBranch') target = { type: kind, branch: value.trim() || 'main' }
    else if (kind === 'commit') target = { type: kind, sha: value.trim(), title: null }
    else if (kind === 'custom') target = { type: kind, instructions: value.trim() }
    else target = { type: kind }
    if ((kind === 'commit' || kind === 'custom' || kind === 'pullRequest') && !value.trim()) return
    close()
    onStarted(true)
    void window.api.chat.reviewStart(chatId, threadId, target).catch(() => onStarted(false))
  }
  if (!open) return null
  return createPortal(
    <div className={`modal-backdrop${closing ? ' modal-exit' : ''}`} onMouseDown={close}>
      <div
        className="modal codex-review-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Start Codex review"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="modal-head">
          <div className="codex-review-head">
            <GitCompare size={14} />
            <strong>Review scope</strong>
            <IconButton
              autoFocus
              icon="close"
              size="sm"
              variant="ghost"
              onClick={close}
              aria-label="Close review scope"
            />
          </div>
        </div>
        <div className="modal-body codex-review-menu">
          {(['uncommittedChanges', 'baseBranch', 'commit', 'pullRequest', 'custom'] as const).map(
            (type) => (
              <button
                key={type}
                className={kind === type ? 'on' : ''}
                onClick={() => setKind(type)}
              >
                {type === 'uncommittedChanges'
                  ? 'Uncommitted changes'
                  : type === 'baseBranch'
                    ? 'Changes against branch'
                    : type === 'commit'
                      ? 'A commit'
                      : type === 'pullRequest'
                        ? 'A pull request'
                        : 'Custom review'}
              </button>
            )
          )}
          {kind === 'pullRequest' && linkedPullRequests.length > 0 && (
            <div className="codex-review-linked">
              <span>Linked to this session</span>
              {linkedPullRequests.map((pr) => {
                const ref = `${pr.repo}#${pr.number}`
                return (
                  <button
                    type="button"
                    key={ref}
                    className={value === pr.url || value === ref ? 'on' : ''}
                    onClick={() => setValue(pr.url || ref)}
                  >
                    <SearchCode size={13} />
                    <span>{ref}</span>
                  </button>
                )
              })}
            </div>
          )}
          {kind !== 'uncommittedChanges' && (
            <input
              autoFocus
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder={
                kind === 'baseBranch'
                  ? 'main'
                  : kind === 'commit'
                    ? 'Commit SHA'
                    : kind === 'pullRequest'
                      ? 'PR number or URL'
                      : 'Review instructions'
              }
              onKeyDown={(e) => {
                if (e.key === 'Enter') start()
              }}
            />
          )}
          <button className="primary" onClick={start}>
            Start review
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}

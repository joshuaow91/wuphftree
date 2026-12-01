import { useEffect, useMemo, useRef, useState } from 'react'
import { marked } from 'marked'
import {
  CheckCircle2,
  ChevronDown,
  CircleUserRound,
  Ellipsis,
  GitBranch,
  GitPullRequest,
  MessagesSquare,
  Pencil
} from 'lucide-react'
import type {
  GhIssueComment,
  GhPullRequest,
  GreptileReview,
  GreptileThread,
  SessionRef
} from '@shared/types'
import { checkStateLabel, checkTone } from '@shared/checks'
import { DiffView } from '../diff/DiffView'
import { renderMermaid } from '../lib/renderMermaid'
import { useAsync } from '../lib/useAsync'

function safeMarkdown(source: string): string {
  const document = new DOMParser().parseFromString(
    marked.parse(source, { gfm: true, async: false }) as string,
    'text/html'
  )
  document
    .querySelectorAll('script,style,iframe,object,embed')
    .forEach((element) => element.remove())
  document.querySelectorAll('*').forEach((element) => {
    for (const attribute of [...element.attributes]) {
      if (attribute.name.startsWith('on')) element.removeAttribute(attribute.name)
      if (
        (attribute.name === 'href' || attribute.name === 'src') &&
        !/^(?:https?:|data:image\/|#|\/)/i.test(attribute.value)
      )
        element.removeAttribute(attribute.name)
    }
  })
  return document.body.innerHTML
}

function Markdown({ source, className }: { source: string; className: string }): JSX.Element {
  const root = useRef<HTMLDivElement>(null)
  const html = useMemo(() => safeMarkdown(source), [source])

  useEffect(() => {
    const element = root.current
    if (!element) return
    const diagrams = [...element.querySelectorAll('pre > code.language-mermaid')].map((code) => {
      const diagram = document.createElement('div')
      diagram.className = 'mermaid'
      diagram.textContent = code.textContent
      code.parentElement?.replaceWith(diagram)
      return diagram
    })
    if (!diagrams.length) return
    void renderMermaid(diagrams)
  }, [html])

  return <div ref={root} className={className} dangerouslySetInnerHTML={{ __html: html }} />
}

function GitHubAvatar({ login }: { login: string }): JSX.Element {
  return (
    <img
      className="prx-avatar"
      src={`https://github.com/${encodeURIComponent(login)}.png?size=48`}
      alt=""
      title={login}
    />
  )
}

function PullRequestCode({ pr }: { pr: GhPullRequest }): JSX.Element {
  const diff = useAsync(() => window.api.github.prDiff(pr.repo, pr.number), [pr.repo, pr.number])
  if (diff.error) return <div className="prx-code-state">{diff.error}</div>
  const patches = (diff.data ?? '').split(/(?=^diff --git )/m).filter((patch) => patch.trim())
  return (
    <div className="prx-code">
      {diff.loading || !patches.length ? (
        <DiffView text="" loading={diff.loading} />
      ) : (
        patches.map((patch, index) => <DiffView key={index} text={patch} loading={false} />)
      )}
    </div>
  )
}

function CommentCard({ comment }: { comment: GhIssueComment }): JSX.Element {
  const body = useMemo(() => safeMarkdown(comment.body), [comment.body])
  return (
    <article className="prx-activity-card">
      <header>
        <GitHubAvatar login={comment.author || 'github'} />
        <b>{comment.author || 'Unknown'}</b>
        <time>
          {comment.createdAt
            ? new Date(comment.createdAt).toLocaleString(undefined, {
                dateStyle: 'medium',
                timeStyle: 'short'
              })
            : ''}
        </time>
      </header>
      <div className="prx-activity-body" dangerouslySetInnerHTML={{ __html: body }} />
    </article>
  )
}

function GreptileCard({
  thread,
  onInject
}: {
  thread: GreptileThread
  onInject?: () => void
}): JSX.Element {
  const comment = thread.comments[0]
  const body = useMemo(() => safeMarkdown(comment?.body ?? ''), [comment?.body])
  return (
    <article className={`prx-activity-card${thread.isResolved ? ' resolved' : ''}`}>
      <header>
        <GitHubAvatar login="greptile-apps" />
        <b>greptile-apps</b>
        <span>{thread.isResolved ? 'Resolved' : 'Open'}</span>
        {comment?.path && (
          <small>
            {comment.path}
            {comment.line ? `:${comment.line}` : ''}
          </small>
        )}
      </header>
      <div className="prx-activity-body clipped" dangerouslySetInnerHTML={{ __html: body }} />
      <footer>
        {comment?.url && (
          <button onClick={() => void window.api.system.openExternal(comment.url)}>
            Open comment ↗
          </button>
        )}
        {onInject && !thread.isResolved && <button onClick={onInject}>Add to composer</button>}
      </footer>
    </article>
  )
}

export function PullRequestDetail({
  pr,
  review,
  issue,
  local,
  onBack,
  onMerge,
  onChat,
  onChanged,
  onInjectIssue,
  onInjectReview,
  onInjectThread
}: {
  pr: GhPullRequest
  review?: GreptileReview
  issue?: SessionRef
  local?: { files: number; ahead: number; behind: number }
  onBack?: () => void
  onMerge?: () => void
  onChat?: () => void
  onChanged?: () => void | Promise<void>
  onInjectIssue?: () => void
  onInjectReview?: () => void
  onInjectThread?: (thread: GreptileThread) => void
}): JSX.Element {
  const [tab, setTab] = useState<'summary' | 'code'>('summary')
  const [draft, setDraft] = useState('')
  const [posting, setPosting] = useState(false)
  const [postError, setPostError] = useState('')
  const [comments, setComments] = useState(pr.comments ?? [])
  const [title, setTitle] = useState(pr.title)
  const [description, setDescription] = useState(pr.body ?? '')
  const [edit, setEdit] = useState<'title' | 'description' | null>(null)
  const [menu, setMenu] = useState<'reviewers' | 'status' | null>(null)
  const [reviewers, setReviewers] = useState(pr.reviewers ?? [])
  const [reviewerQuery, setReviewerQuery] = useState('')
  const [reviewerChoices, setReviewerChoices] = useState<string[]>([])
  const [status, setStatus] = useState(
    pr.isDraft ? 'draft' : pr.state === 'CLOSED' ? 'closed' : 'ready'
  )
  const [saving, setSaving] = useState(false)
  const [actionError, setActionError] = useState('')
  const threads = review?.threads ?? []
  const unresolved = threads.filter((thread) => !thread.isResolved)
  const checks = pr.checks ?? []
  const failed = checks.some((check) => checkTone(check.state) === 'fail')

  useEffect(() => {
    setTab('summary')
    setComments(pr.comments ?? [])
    setDraft('')
    setPostError('')
    setTitle(pr.title)
    setDescription(pr.body ?? '')
    setReviewers(pr.reviewers ?? [])
    setStatus(pr.isDraft ? 'draft' : pr.state === 'CLOSED' ? 'closed' : 'ready')
    setEdit(null)
    setMenu(null)
    setActionError('')
    setReviewerChoices([])
    setReviewerQuery('')
  }, [pr.repo, pr.number, pr.comments, pr.title, pr.body, pr.reviewers, pr.state, pr.isDraft])

  useEffect(() => {
    if (!menu) return
    const close = (event: PointerEvent | KeyboardEvent): void => {
      if (
        event instanceof KeyboardEvent
          ? event.key === 'Escape'
          : !(event.target as Element).closest('.prx-menu-wrap')
      )
        setMenu(null)
    }
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', close)
    return () => {
      document.removeEventListener('pointerdown', close)
      document.removeEventListener('keydown', close)
    }
  }, [menu])

  useEffect(() => {
    if (menu !== 'reviewers' || reviewerChoices.length) return
    void window.api.github
      .repoAssignees(pr.repo)
      .then(setReviewerChoices)
      .catch(() => setReviewerChoices([]))
  }, [menu, pr.repo, reviewerChoices.length])

  const saveEdit = async (): Promise<void> => {
    setSaving(true)
    setActionError('')
    try {
      await window.api.github.editPr(
        pr.repo,
        pr.number,
        edit === 'title' ? { title: title.trim() } : { body: description }
      )
      setEdit(null)
      await onChanged?.()
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Pull request update failed.')
    } finally {
      setSaving(false)
    }
  }

  const assignReviewer = async (reviewer: string): Promise<void> => {
    setSaving(true)
    setActionError('')
    try {
      const removing = reviewers.includes(reviewer)
      await window.api.github.editPr(
        pr.repo,
        pr.number,
        removing ? { removeReviewer: reviewer } : { addReviewer: reviewer }
      )
      setReviewers((current) =>
        removing
          ? current.filter((currentReviewer) => currentReviewer !== reviewer)
          : [...current, reviewer]
      )
      setMenu(null)
      await onChanged?.()
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Reviewer assignment failed.')
    } finally {
      setSaving(false)
    }
  }

  const changeStatus = async (next: 'draft' | 'ready' | 'closed'): Promise<void> => {
    setSaving(true)
    setActionError('')
    try {
      await window.api.github.setPrState(pr.repo, pr.number, next)
      setStatus(next)
      setMenu(null)
      await onChanged?.()
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Status update failed.')
    } finally {
      setSaving(false)
    }
  }

  const post = async (): Promise<void> => {
    const text = draft.trim()
    if (!text) return
    setPosting(true)
    setPostError('')
    try {
      await window.api.github.addComment(pr.repo, pr.number, text)
      setComments((current) => [
        ...current,
        { author: 'You', body: text, createdAt: new Date().toISOString() }
      ])
      setDraft('')
      await onChanged?.()
    } catch (error) {
      setPostError(error instanceof Error ? error.message : 'Comment failed to post.')
    } finally {
      setPosting(false)
    }
  }

  return (
    <article className="prx-detail">
      <nav className="prx-detail-nav" aria-label="Pull request view">
        {onBack && (
          <button className="prx-back" aria-label="Back to pull requests" onClick={onBack}>
            ‹
          </button>
        )}
        <button
          className={tab === 'summary' ? 'active' : ''}
          aria-selected={tab === 'summary'}
          onClick={() => setTab('summary')}
        >
          Summary
        </button>
        <button
          className={tab === 'code' ? 'active' : ''}
          aria-selected={tab === 'code'}
          onClick={() => setTab('code')}
        >
          Code
        </button>
        <span />
        {onChat && (
          <button className="prx-chat" onClick={onChat}>
            Chat
          </button>
        )}
        {onMerge && (
          <button className="prx-merge" onClick={onMerge}>
            Merge
          </button>
        )}
        <button
          aria-label="Open on GitHub"
          title="Open on GitHub"
          onClick={() => void window.api.system.openExternal(pr.url)}
        >
          ↗
        </button>
      </nav>

      {tab === 'code' ? (
        <PullRequestCode pr={pr} />
      ) : (
        <>
          <header className="prx-title">
            <div>
              {edit === 'title' ? (
                <div className="prx-edit-title">
                  <input
                    aria-label="Pull request title"
                    value={title}
                    onChange={(event) => setTitle(event.target.value)}
                  />
                  <button disabled={saving || !title.trim()} onClick={() => void saveEdit()}>
                    Save
                  </button>
                  <button
                    onClick={() => {
                      setTitle(pr.title)
                      setEdit(null)
                    }}
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <h2>{title}</h2>
              )}
              <p>
                <GitHubAvatar login={pr.author || 'github'} />
                {pr.author || 'You'} ·{' '}
                {new Date(pr.updatedAt).toLocaleString(undefined, {
                  dateStyle: 'medium',
                  timeStyle: 'short'
                })}
              </p>
            </div>
            {edit !== 'title' && (
              <button aria-label="Edit title" title="Edit title" onClick={() => setEdit('title')}>
                <Pencil size={15} />
              </button>
            )}
          </header>
          <dl className="prx-facts">
            <dt>
              <GitBranch size={16} />
              Branch
            </dt>
            <dd>
              {pr.headRefName} <span>›</span> {pr.baseRefName || 'main'}{' '}
              <b className="good">+{pr.additions ?? 0}</b>{' '}
              <b className="bad">−{pr.deletions ?? 0}</b>
            </dd>
            <dt>
              <CircleUserRound size={16} />
              Reviewers
            </dt>
            <dd className="prx-menu-wrap">
              <button
                className="prx-fact-action"
                aria-label={
                  reviewers.length ? `Reviewers: ${reviewers.join(', ')}` : 'Assign reviewer'
                }
                aria-expanded={menu === 'reviewers'}
                onClick={() => setMenu(menu === 'reviewers' ? null : 'reviewers')}
              >
                <span
                  className={`prx-reviewer-avatars${reviewers.includes('greptile-apps') ? ' has-greptile' : ''}`}
                >
                  {reviewers.length ? (
                    reviewers.map((reviewer) => (
                      <img
                        key={reviewer}
                        src={`https://github.com/${encodeURIComponent(reviewer)}.png?size=48`}
                        alt=""
                        title={reviewer}
                      />
                    ))
                  ) : (
                    <span>Assign reviewer</span>
                  )}
                </span>
                <Ellipsis size={16} />
              </button>
              {menu === 'reviewers' && (
                <div className="prx-popover">
                  <input
                    autoFocus
                    aria-label="Search reviewers"
                    value={reviewerQuery}
                    onChange={(event) => setReviewerQuery(event.target.value)}
                    placeholder="Search reviewers"
                  />
                  {reviewerChoices
                    .filter((choice) => choice.toLowerCase().includes(reviewerQuery.toLowerCase()))
                    .slice(0, 8)
                    .map((choice) => (
                      <button
                        key={choice}
                        disabled={saving}
                        onClick={() => void assignReviewer(choice)}
                      >
                        <img
                          className="prx-reviewer-avatar"
                          src={`https://github.com/${encodeURIComponent(choice)}.png?size=48`}
                          alt=""
                        />
                        {choice}
                        {reviewers.includes(choice) && <b>✓</b>}
                      </button>
                    ))}
                </div>
              )}
            </dd>
            <dt>
              <MessagesSquare size={16} />
              Comments
            </dt>
            <dd>{comments.length || pr.commentsCount || threads.length} comments</dd>
            <dt>
              <CheckCircle2 size={16} className="good" />
              Checks
            </dt>
            <dd className={failed ? 'bad' : 'good'}>
              {failed ? 'Failing' : checks.length ? 'Successful' : 'No checks'}
            </dd>
            <dt>
              <GitPullRequest size={16} />
              Status
            </dt>
            <dd className="prx-menu-wrap">
              <button
                className="prx-fact-action"
                aria-expanded={menu === 'status'}
                onClick={() => setMenu(menu === 'status' ? null : 'status')}
              >
                <span>
                  {status === 'draft'
                    ? 'Draft'
                    : status === 'closed'
                      ? 'Closed'
                      : 'Ready for review'}
                </span>
                <ChevronDown size={15} />
              </button>
              {menu === 'status' && (
                <div className="prx-popover status">
                  {(['draft', 'ready', 'closed'] as const).map((choice) => (
                    <button
                      key={choice}
                      disabled={saving || choice === status}
                      onClick={() => void changeStatus(choice)}
                    >
                      {choice === 'draft'
                        ? 'Draft'
                        : choice === 'closed'
                          ? 'Closed'
                          : 'Ready for review'}
                      {choice === status && <b>✓</b>}
                    </button>
                  ))}
                </div>
              )}
            </dd>
          </dl>
          {actionError && (
            <p className="prx-action-error" role="alert">
              {actionError}
            </p>
          )}
          {local && (
            <section className="prx-local">
              <span>
                <b>Working tree</b>
                {local.files ? `${local.files} changed` : 'Clean'}
              </span>
              <span>
                <b>Remote</b>
                {local.ahead} ahead · {local.behind} behind
              </span>
            </section>
          )}
          {issue && (
            <section className="prx-section">
              <h3>Linked issue</h3>
              <div className="prx-issue">
                <button onClick={() => void window.api.system.openExternal(issue.url)}>
                  {issue.repo.split('/').pop()} #{issue.number}
                </button>
                {onInjectIssue && <button onClick={onInjectIssue}>Add to composer</button>}
              </div>
            </section>
          )}
          <details className="prx-section" open>
            <summary>
              <span>Description</span>
              <ChevronDown className="prx-section-chevron" size={15} />
              <button
                aria-label="Edit description"
                title="Edit description"
                onClick={(event) => {
                  event.preventDefault()
                  setEdit('description')
                }}
              >
                <Pencil size={15} />
              </button>
            </summary>
            {edit === 'description' ? (
              <div className="prx-edit-description">
                <textarea
                  aria-label="Pull request description"
                  value={description}
                  onChange={(event) => setDescription(event.target.value)}
                />
                <div>
                  <button disabled={saving} onClick={() => void saveEdit()}>
                    Save
                  </button>
                  <button
                    onClick={() => {
                      setDescription(pr.body ?? '')
                      setEdit(null)
                    }}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <Markdown
                className="prx-markdown"
                source={description || '_No description provided._'}
              />
            )}
          </details>
          <details className="prx-section" open>
            <summary>
              <span>Checks</span>
              <ChevronDown className="prx-section-chevron" size={15} />
            </summary>
            <div className="prx-checks">
              {checks.map((check) =>
                check.link ? (
                  <button
                    key={check.name}
                    onClick={() => void window.api.system.openExternal(check.link!)}
                  >
                    <i className={checkTone(check.state)} />
                    {check.name}
                    <span>{checkStateLabel(check.state)}</span>
                  </button>
                ) : (
                  <div key={check.name}>
                    <i className={checkTone(check.state)} />
                    {check.name}
                    <span>{checkStateLabel(check.state)}</span>
                  </div>
                )
              )}
              {!checks.length && <p>No checks reported.</p>}
            </div>
          </details>
          <details className="prx-section" open>
            <summary>
              <span>
                Activity <small>{threads.length + comments.length + 1}</small>
              </span>
              <ChevronDown className="prx-section-chevron" size={15} />
              {onInjectReview && unresolved.length > 0 && (
                <button
                  onClick={(event) => {
                    event.preventDefault()
                    onInjectReview()
                  }}
                >
                  Add unresolved to composer
                </button>
              )}
            </summary>
            {review && (
              <div className="prx-review-summary">
                <b>Greptile score {review.confidence ?? '—'}/5</b>
              </div>
            )}
            <div className="prx-activity">
              <div className="prx-event">
                <GitHubAvatar login={pr.author || 'github'} />
                <b>{pr.author || 'You'}</b> opened this pull request
              </div>
              {threads.map((thread) => (
                <GreptileCard
                  key={thread.id}
                  thread={thread}
                  onInject={onInjectThread ? () => onInjectThread(thread) : undefined}
                />
              ))}
              {comments.map((comment, index) => (
                <CommentCard key={`${comment.createdAt}-${index}`} comment={comment} />
              ))}
            </div>
            <div className="prx-comment">
              <textarea
                aria-label="Pull request comment"
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                placeholder="Leave a comment"
              />
              <button
                aria-label="Post comment"
                disabled={posting || !draft.trim()}
                onClick={() => void post()}
              >
                ↑
              </button>
              {postError && <p role="alert">{postError}</p>}
            </div>
          </details>
        </>
      )}
    </article>
  )
}

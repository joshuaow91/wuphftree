import { useEffect, useState } from 'react'
import { Icon } from '../components/Icon'
import { IconButton } from '../components/Button'
import { Tooltip } from '../components/Tooltip'
import type { SessionAgent, SessionRef, SessionTask } from '@shared/types'
import { useFlatSessions } from '../sidebar/useFlatSessions'
import { useRepos } from '../sidebar/useRepos'
import { diffBus } from '../lib/diffBus'
import { PlanModal } from './PlanModal'
import { PostIssueModal } from './PostIssueModal'
import { IssuePicker } from './IssuePicker'
import { PromptTemplatesModal } from './PromptTemplatesModal'
import { PrRow } from './PrRow'

// Per-session-pane detail: Claude's live task plan, its subagents, and the
// PRs/issues the session touched. It owns its own collapse — a pane in a split
// should be able to give the width back without a control in the tab toolbar
// deciding for every pane at once. Collapsed it stays a rail of counts, because
// "is anything happening in there?" is the question you close it with.

const SECTIONS = ['plan', 'agents', 'github'] as const
type Section = (typeof SECTIONS)[number]

function useShutSections(): [Set<Section>, (s: Section) => void] {
  const [shut, setShut] = useState<Set<Section>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem('harness:paneSections') ?? '[]'))
    } catch {
      return new Set()
    }
  })
  const toggle = (s: Section): void =>
    setShut((prev) => {
      const next = new Set(prev)
      if (next.has(s)) next.delete(s)
      else next.add(s)
      localStorage.setItem('harness:paneSections', JSON.stringify([...next]))
      return next
    })
  return [shut, toggle]
}

export function TermSidebar({
  sessionId,
  terminalId,
  collapsed,
  onToggle
}: {
  sessionId?: string
  terminalId?: string
  collapsed: boolean
  onToggle: () => void
}) {
  const [tasks, setTasks] = useState<SessionTask[]>([])
  const [refs, setRefs] = useState<SessionRef[]>([])
  const [agents, setAgents] = useState<SessionAgent[]>([])
  const [openAgent, setOpenAgent] = useState<string | null>(null)
  const [hasPlan, setHasPlan] = useState(false)
  const [modal, setModal] = useState(false)
  const [postRef, setPostRef] = useState<{ repo: string; number: number } | null>(null)
  const [issuesOpen, setIssuesOpen] = useState(false)
  const [tplOpen, setTplOpen] = useState(false)
  const [showMoreIssues, setShowMoreIssues] = useState(false)
  const [shut, toggleSection] = useShutSections()

  const sessions = useFlatSessions()
  const { repos } = useRepos()

  // The pane's sessionId is frozen at launch, but `/clear` starts a NEW session id
  // inside the same pty. Resolve the session actually running in this terminal (by
  // walking the pty's process tree in main) so we always show the current
  // conversation, not the pre-clear one. Falls back to the launch id.
  const [resolvedSid, setResolvedSid] = useState<string | null>(null)
  useEffect(() => {
    if (!terminalId) {
      setResolvedSid(null)
      return
    }
    let active = true
    const resolve = (): void => {
      void window.api.terminal.sessionFor(terminalId).then((s) => active && setResolvedSid(s))
    }
    resolve()
    const iv = setInterval(resolve, 4000) // catch /clear promptly
    return () => {
      active = false
      clearInterval(iv)
    }
  }, [terminalId])
  const sid = resolvedSid ?? sessionId

  const session = sessions.find((s) => s.sessionId === sid)

  useEffect(() => {
    if (!sid) {
      setTasks([])
      setRefs([])
      setHasPlan(false)
      return
    }
    // A fresh (post-clear) session: drop the old session's data immediately so
    // nothing stale lingers between the id change and the first reload.
    setTasks([])
    setRefs([])
    setHasPlan(false)
    let active = true
    const loadTasks = (): void => {
      void window.api.claude.sessionTasks(sid).then((t) => active && setTasks(t))
    }
    const loadPlan = (): void => {
      void window.api.claude.sessionPlan(sid).then((p) => active && setHasPlan(!!p.trim()))
    }
    const loadAgents = (): void => {
      void window.api.claude.sessionAgents?.(sid).then((a) => active && setAgents(a))
    }
    const loadLinks = (): void => {
      void window.api.claude.sessionLinks(sid).then((parsed) => {
        if (!active) return
        setRefs(parsed)
        if (parsed.length)
          void window.api.github.enrichLinks(parsed).then((e) => active && setRefs(e))
      })
    }
    loadTasks()
    loadPlan()
    loadLinks()
    loadAgents()
    // Tasks/plan are local-transcript reads (cheap). Links re-parse the
    // transcript (local) + enrichLinks (API, but cached ~10 min in main), so a
    // 60s poll surfaces a newly-created PR quickly without real extra API cost.
    const t0 = setInterval(loadAgents, 5000)
    const t1 = setInterval(loadTasks, 5000)
    const t2 = setInterval(loadLinks, 60000)
    const t3 = setInterval(loadPlan, 30000)
    return () => {
      active = false
      clearInterval(t0)
      clearInterval(t1)
      clearInterval(t2)
      clearInterval(t3)
    }
  }, [sid])

  const post = (repo: string, number: number): void => setPostRef({ repo, number })
  const done = tasks.filter((t) => t.status === 'completed').length
  const running = agents.filter((a) => a.status === 'running').length
  const prs = refs.filter((r) => r.kind === 'pr')
  const allIssues = refs.filter((r) => r.kind === 'issue')
  // The issue this session is about: the one anchored from the launch/first
  // message, else the first referenced. Other issues (sub-issues a plan surveyed)
  // are collapsed behind a "+N more" toggle so the section isn't noisy.
  const issue = allIssues.find((r) => r.primary) ?? allIssues[0]
  const otherIssues = allIssues.filter((r) => r !== issue)

  // Repos the session actually changed (cross-repo): the linked PR repos mapped
  // to local checkouts; fall back to issue repos, then the session cwd.
  const repoFor = (nwo: string): { name: string; path: string } | undefined => {
    const r = repos.find((x) => x.nameWithOwner === nwo)
    return r ? { name: r.name, path: r.path } : undefined
  }
  const candidateRefs = prs.length ? prs : allIssues
  const mapped = Array.from(
    new Map(
      candidateRefs
        .map((r) => repoFor(r.repo))
        .filter((r): r is { name: string; path: string } => !!r)
        .map((r) => [r.path, r])
    ).values()
  )
  const diffRepos =
    mapped.length > 0
      ? mapped
      : session?.cwd
        ? [{ name: session.cwd.split('/').filter(Boolean).pop() ?? 'repo', path: session.cwd }]
        : []

  // The repo this session is working in, for the issue picker's default scope.
  const sessionRepo =
    repos.find((r) => session?.cwd === r.path || session?.cwd?.startsWith(r.path + '/'))
      ?.nameWithOwner ?? refs[0]?.repo

  if (collapsed) {
    return (
      <div className="term-side is-collapsed">
        <div className="term-rail" key="rail">
          <Tooltip tip="Show session detail">
            <button className="term-rail-x" onClick={onToggle}>
              <Icon name="caret" size={11} />
            </button>
          </Tooltip>
          {tasks.length > 0 && (
            <button className="term-pill accent" onClick={onToggle} title="Plan">
              <em>
                {done}/{tasks.length}
              </em>
              plan
            </button>
          )}
          {agents.length > 0 && (
            <button
              className={`term-pill${running ? ' live' : ''}`}
              onClick={onToggle}
              title="Subagents"
            >
              <em>{running || agents.length}</em>
              agents
            </button>
          )}
          {refs.length > 0 && (
            <button className="term-pill" onClick={onToggle} title="Linked PRs and issues">
              <em>{refs.length}</em>
              gh
            </button>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="term-side">
      <div className="term-sidebar" key="full">
        <div className="term-sb-head">
          <Tooltip tip="Hide this pane's detail — the rail keeps the counts">
            <button className="term-sb-collapse" onClick={onToggle}>
              <Icon name="caret" size={11} />
            </button>
          </Tooltip>
          <div className="term-sb-acts">
            {sid && (
              <Tooltip tip="Find an issue and investigate it in this session">
                <IconButton
                  icon="issue"
                  size="sm"
                  active={issuesOpen}
                  onClick={() => setIssuesOpen(true)}
                />
              </Tooltip>
            )}
            {terminalId && (
              <Tooltip tip="Inject a prompt template into this session">
                <IconButton icon="notebook" size="sm" onClick={() => setTplOpen(true)} />
              </Tooltip>
            )}
            {diffRepos.length > 0 && (
              <Tooltip
                tip={`Review this session's changes in the Diff tab${
                  diffRepos.length > 1 ? ` — ${diffRepos[0]?.name}` : ''
                }`}
              >
                <IconButton
                  icon="diff"
                  size="sm"
                  onClick={() =>
                    diffBus.openTab(
                      diffRepos[0]?.path || session?.cwd || '',
                      undefined,
                      session?.sessionId ? { key: session.sessionId, turnId: '' } : undefined
                    )
                  }
                />
              </Tooltip>
            )}
          </div>
        </div>

        <div className="term-sb-section">
          <button className="term-sb-title" onClick={() => toggleSection('plan')}>
            <i className={`term-sb-car${shut.has('plan') ? '' : ' open'}`}>
              <Icon name="caret" size={9} />
            </i>
            Plan
            {tasks.length > 0 && (
              <span className="term-sb-count">
                {done}/{tasks.length}
              </span>
            )}
            {(tasks.length > 0 || hasPlan) && (
              <span
                className="term-sb-expand"
                title="Open plan"
                onClick={(e) => {
                  e.stopPropagation()
                  setModal(true)
                }}
              >
                <Icon name="expand" size={12} />
              </span>
            )}
          </button>
          {!shut.has('plan') &&
            (!sid ? (
              <div className="term-sb-empty">Not a resumed session — no linked plan.</div>
            ) : tasks.length === 0 ? (
              hasPlan ? (
                <button className="term-sb-viewplan" onClick={() => setModal(true)}>
                  No task list — view the full plan <Icon name="expand" size={13} />
                </button>
              ) : (
                <div className="term-sb-empty">No tasks or plan yet.</div>
              )
            ) : (
              <>
                {/* Progress you can read without counting. */}
                <div className="term-sb-bar">
                  <i style={{ width: `${Math.round((done / tasks.length) * 100)}%` }} />
                </div>
                <div className="term-sb-tasks">
                  {tasks.map((t) => (
                    <div key={t.id} className={`term-task ${t.status}`}>
                      <span className="term-task-dot" />
                      <span className="term-task-text">{t.subject}</span>
                    </div>
                  ))}
                </div>
              </>
            ))}
        </div>

        {agents.length > 0 && (
          <div className="term-sb-section">
            <button className="term-sb-title" onClick={() => toggleSection('agents')}>
              <i className={`term-sb-car${shut.has('agents') ? '' : ' open'}`}>
                <Icon name="caret" size={9} />
              </i>
              Agents
              <span className={`term-sb-count${running ? ' live' : ''}`}>
                {running || agents.length}
              </span>
            </button>
            {!shut.has('agents') && (
              <div className="sb-agents">
                {agents.map((a) => (
                  <div key={a.id} className="sb-agent">
                    <button
                      className="sb-agent-head"
                      onClick={() => setOpenAgent(openAgent === a.id ? null : a.id)}
                      title={a.result ? 'Show what this agent returned' : 'Still running'}
                    >
                      <span
                        className="agent-dot"
                        data-state={a.status === 'running' ? 'working' : 'done'}
                      />
                      <span className="sb-agent-desc">{a.description || a.type}</span>
                      <span className="sb-agent-type">{a.type}</span>
                    </button>
                    {openAgent === a.id && a.result && (
                      <pre className="sb-agent-out">{a.result}</pre>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        <div className="term-sb-section">
          <button className="term-sb-title" onClick={() => toggleSection('github')}>
            <i className={`term-sb-car${shut.has('github') ? '' : ' open'}`}>
              <Icon name="caret" size={9} />
            </i>
            GitHub
            {refs.length > 0 && <span className="term-sb-count">{refs.length}</span>}
          </button>
          {!shut.has('github') && (
            <>
              {refs.length === 0 ? (
                <div className="term-sb-empty">No linked PRs or issues found.</div>
              ) : (
                <div className="term-sb-reflist">
                  {prs.length > 0 && (
                    <>
                      <div className="term-sb-subhead">Pull requests</div>
                      {prs.map((r) => (
                        <PrRow key={r.url} link={r} terminalId={terminalId} onPostUpdate={post} />
                      ))}
                    </>
                  )}
                  {(issue || otherIssues.length > 0) && (
                    <>
                      <div className="term-sb-subhead">Issues</div>
                      {issue && (
                        <PrRow
                          key={issue.url}
                          link={issue}
                          terminalId={terminalId}
                          onPostUpdate={post}
                        />
                      )}
                      {otherIssues.length > 0 && (
                        <button
                          className="term-sb-more"
                          onClick={() => setShowMoreIssues((v) => !v)}
                        >
                          {showMoreIssues
                            ? 'Hide referenced issues'
                            : `+${otherIssues.length} more referenced`}
                        </button>
                      )}
                      {showMoreIssues &&
                        otherIssues.map((r) => (
                          <PrRow key={r.url} link={r} terminalId={terminalId} onPostUpdate={post} />
                        ))}
                    </>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        {modal && <PlanModal sessionId={sid} onClose={() => setModal(false)} />}
        {postRef && sid && (
          <PostIssueModal
            repo={postRef.repo}
            number={postRef.number}
            sessionId={sid}
            onClose={() => setPostRef(null)}
          />
        )}
        {issuesOpen && terminalId && (
          <IssuePicker
            terminalId={terminalId}
            defaultRepo={sessionRepo}
            onClose={() => setIssuesOpen(false)}
          />
        )}
        {tplOpen && terminalId && (
          <PromptTemplatesModal terminalId={terminalId} onClose={() => setTplOpen(false)} />
        )}
      </div>
    </div>
  )
}
